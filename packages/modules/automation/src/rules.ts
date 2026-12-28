import { and, asc, count, desc, eq, gt, inArray, max } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  automationRules,
  automationRuleVersions,
  automationRuns,
  automationWebhookEndpoints,
  roles,
  users,
} from '@solarhr/db';
import {
  AccessDeniedError,
  assertNoSensitiveText,
  businessDate,
  ConflictError,
  getFieldCipher,
  getRequestDetail,
  grantsFor,
  hasPermission,
  loadActor,
  NotFoundError,
  ScopedSession,
  submitForApproval,
  ValidationError,
  withdrawRequest,
} from '@solarhr/core';
import { activateVersion } from './approvals';
import { findField, listFields, listTriggers } from './catalogue';
import { findOccurrences, orgTimeZone, triggerOf } from './engine';
import { loadPeople } from './people-index';
import { APPROVAL_ENTITY, AUDIT, automationPermissions as p } from './permissions';
import { planActions } from './plan';
import {
  definitionSchema,
  EMPLOYMENT_TYPES,
  LIMITS,
  needsApproval,
  placeholdersIn,
  type Definition,
} from './pure';
import { managersCanSee, roleCanSee } from './reach';
import { assertSendable } from './wording';

/*
 * Rules: checked, saved as versions that never change, switched on and off. A version that sets a
 * field or calls a webhook goes to the approval engine; the approved one keeps running meanwhile.
 */

type RuleRow = typeof automationRules.$inferSelect;
type VersionRow = typeof automationRuleVersions.$inferSelect;

function must(s: ScopedSession, permission: keyof typeof p): void {
  if (!hasPermission(s.actor, p[permission])) throw new AccessDeniedError();
}

function userId(s: ScopedSession): string {
  if (!s.actor.userId || s.actor.userType !== 'staff') throw new AccessDeniedError();
  return s.actor.userId;
}

const invalid = (code: string) => new ValidationError(`errors.automation.${code}`);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Checks everything a saved rule must satisfy, as the person who will be its author. */
export async function validateDefinition(s: ScopedSession, raw: unknown): Promise<Definition> {
  const parsed = definitionSchema.safeParse(raw);
  if (!parsed.success) throw invalid('invalidRule');
  const { trigger, params } = triggerOf(parsed.data);
  // What is stored is what was checked, nothing else the caller sent.
  const definition: Definition = {
    ...parsed.data,
    trigger: { key: trigger.key, ...(params as Omit<Definition['trigger'], 'key'>) },
  };

  for (const condition of definition.conditions) {
    if (!trigger.conditionFields.includes(condition.field)) throw invalid('conditionNotHere');
    const allowed =
      condition.field === 'employmentType'
        ? (value: string) => (EMPLOYMENT_TYPES as readonly string[]).includes(value)
        : (value: string) => UUID.test(value);
    if (!condition.values.every(allowed)) throw invalid('conditionValue');
  }

  const template = (text: string) => {
    for (const name of placeholdersIn(text)) {
      if (!(trigger.variables as readonly string[]).includes(name)) throw invalid('variable');
    }
  };
  const person = async (id: string) => {
    const [found] = await s.tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.orgId, s.actor.orgId),
          eq(users.id, id),
          eq(users.userType, 'staff'),
          eq(users.status, 'active'),
        ),
      );
    if (!found) throw invalid('recipient');
  };
  const recipient = async (to: { type: string; userId?: string; roleKey?: string }) => {
    if (to.type === 'manager' && trigger.subject !== 'person') throw invalid('noManager');
    if (to.type === 'person') await person(to.userId!);
    if (to.type === 'role') {
      const [role] = await s.tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, to.roleKey!)));
      if (!role) throw invalid('recipient');
    }
    await couldBeTold(to);
  };
  /* A pairing that can never work is refused here, not skipped at every run. */
  const couldBeTold = async (to: { type: string; userId?: string; roleKey?: string }) => {
    // A schedule is about nobody: there is nothing a recipient must be able to see.
    if (trigger.audience.length === 0) return;
    if (to.type === 'manager') {
      if (trigger.lineManagerMayBeTold) return;
      if (!(await managersCanSee(s.tx, s.actor.orgId, trigger.audience))) {
        throw invalid('managerNeverSees');
      }
    } else if (to.type === 'role') {
      if (!(await roleCanSee(s.tx, s.actor.orgId, to.roleKey!, trigger.audience))) {
        throw invalid('roleNeverSees');
      }
    } else {
      const actor = await loadActor(s.tx, { orgId: s.actor.orgId, userId: to.userId! });
      const sees = trigger.audience.some((permission) =>
        grantsFor(actor, permission).some((grant) => grant.scopeType !== 'self'),
      );
      if (!sees) throw invalid('personNeverSees');
    }
  };

  for (const action of definition.actions) {
    if (action.kind === 'notify') {
      await recipient(action.to);
      template(action.title);
      template(action.message);
    } else if (action.kind === 'task') {
      await recipient(action.to);
      for (const text of [action.title, ...action.items]) template(text);
    } else if (action.kind === 'set_field') {
      const field = findField(action.field);
      if (!field) throw invalid('field');
      if (field.record !== trigger.record) throw invalid('fieldNotHere');
      // A rule that sets what it watches could set itself off again.
      if (trigger.reads.includes(field.key)) throw invalid('fieldLoops');
      if (!field.input.safeParse(action.value).success) throw invalid('fieldValue');
      if (!hasPermission(s.actor, field.permission)) throw invalid('fieldNotYours');
    } else {
      must(s, 'automation.webhook.manage');
      const [endpoint] = await s.tx
        .select({ active: automationWebhookEndpoints.active })
        .from(automationWebhookEndpoints)
        .where(
          and(
            eq(automationWebhookEndpoints.orgId, s.actor.orgId),
            eq(automationWebhookEndpoints.id, action.endpointId),
          ),
        );
      if (!endpoint) throw new NotFoundError('errors.automation.endpointNotFound');
      if (!endpoint.active) throw invalid('endpointOff');
      if (trigger.subject !== 'person' && action.include.length > 0)
        throw invalid('noPersonFields');
    }
  }
  assertSendable(definition);
  return definition;
}

async function lockRule(s: ScopedSession, ruleId: string): Promise<RuleRow> {
  const [rule] = await s.tx
    .select()
    .from(automationRules)
    .where(and(eq(automationRules.orgId, s.actor.orgId), eq(automationRules.id, ruleId)))
    .for('update');
  if (!rule) throw new NotFoundError('errors.automation.ruleNotFound');
  return rule;
}

async function latestVersion(s: ScopedSession, ruleId: string): Promise<VersionRow | undefined> {
  const [version] = await s.tx
    .select()
    .from(automationRuleVersions)
    .where(eq(automationRuleVersions.ruleId, ruleId))
    .orderBy(desc(automationRuleVersions.version))
    .limit(1);
  return version;
}

async function requestOf(s: ScopedSession, versionId: string) {
  const [request] = await s.tx
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, APPROVAL_ENTITY),
        eq(approvalRequests.entityId, versionId),
      ),
    )
    .orderBy(desc(approvalRequests.submittedAt))
    .limit(1);
  return request;
}

export interface SaveRuleInput {
  ruleId?: string | undefined;
  name: string;
  definition: unknown;
  /** Switch it on as well, when it needs nobody's approval. */
  enable?: boolean | undefined;
}

export async function saveRule(
  s: ScopedSession,
  input: SaveRuleInput,
  now: Date = new Date(),
): Promise<{ ruleId: string; versionId: string; waiting: boolean }> {
  must(s, 'automation.rule.manage');
  const me = userId(s);
  const name = input.name.trim();
  if (!name || name.length > LIMITS.name) throw invalid('name');
  assertNoSensitiveText('name', name);
  const definition = await validateDefinition(s, input.definition);
  const approval = needsApproval(definition);

  let rule: RuleRow;
  let previous: VersionRow | undefined;
  if (input.ruleId) {
    rule = await lockRule(s, input.ruleId);
    previous = await latestVersion(s, rule.id);
    if (previous?.status === 'pending') {
      throw new ConflictError('errors.automation.alreadyWaiting');
    }
    if (previous?.status === 'sent_back') {
      const request = await requestOf(s, previous.id);
      if (request?.status === 'sent_back') {
        if (request.makerId !== me) throw new ConflictError('errors.automation.alreadyWaiting');
        await withdrawRequest(s, request.id);
      }
    }
    if (rule.name !== name) {
      await s.tx
        .update(automationRules)
        .set({ name, updatedBy: me })
        .where(eq(automationRules.id, rule.id));
    }
  } else {
    const [made] = await s.tx
      .insert(automationRules)
      .values({ orgId: s.actor.orgId, name, ownerUserId: me, createdBy: me, updatedBy: me })
      .returning();
    rule = made!;
  }

  const [version] = await s.tx
    .insert(automationRuleVersions)
    .values({
      orgId: s.actor.orgId,
      ruleId: rule.id,
      version: (previous?.version ?? 0) + 1,
      definition: definition as unknown as Record<string, unknown>,
      needsApproval: approval,
      status: approval ? 'pending' : 'approved',
      createdBy: me,
    })
    .returning();
  await s.audit({
    action: input.ruleId ? 'automation.rule.change' : 'automation.rule.create',
    entityType: AUDIT.rule,
    entityId: rule.id,
    after: { name, versionId: version!.id, needsApproval: approval, definition },
  });

  if (approval) {
    await submitForApproval(
      s,
      {
        entityType: APPROVAL_ENTITY,
        entityId: version!.id,
        makerId: me,
        title: `Automation rule: ${name} (version ${version!.version})`,
        facts: {},
      },
      { now },
    );
  } else {
    await activateVersion(s, version!, now);
    if (input.enable && !rule.enabled) await setRuleEnabled(s, { ruleId: rule.id, on: true }, now);
  }
  return { ruleId: rule.id, versionId: version!.id, waiting: approval };
}

export async function setRuleEnabled(
  s: ScopedSession,
  input: { ruleId: string; on: boolean },
  now: Date = new Date(),
): Promise<void> {
  must(s, 'automation.rule.manage');
  const rule = await lockRule(s, input.ruleId);
  if (rule.enabled === input.on) return;
  if (input.on && !rule.activeVersionId) {
    throw new ConflictError('errors.automation.notApproved');
  }
  await s.tx
    .update(automationRules)
    .set({
      enabled: input.on,
      enabledAt: input.on ? now : rule.enabledAt,
      lastErrorCode: null,
      lastErrorAt: null,
      troubleCode: null,
      troubleAt: null,
      cappedAt: null,
      heldCount: 0,
      updatedBy: s.actor.userId,
    })
    .where(eq(automationRules.id, rule.id));
  await s.audit({
    action: input.on ? 'automation.rule.enable' : 'automation.rule.disable',
    entityType: AUDIT.rule,
    entityId: rule.id,
    before: { enabled: rule.enabled },
    after: { enabled: input.on },
  });
}

async function names(s: ScopedSession, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export interface RuleSummary {
  id: string;
  name: string;
  enabled: boolean;
  ownerName: string;
  trigger: string | null;
  actionKinds: string[];
  /** The latest version is waiting for, or was refused by, a second person. */
  latestStatus: string;
  hasActive: boolean;
  /** The newest version: an approval names it, and the list opens its rule. */
  latestVersionId: string | null;
  runsLast30Days: number;
  lastRunAt: string | null;
  lastErrorCode: string | null;
  troubleCode: string | null;
}

export async function listRules(s: ScopedSession, now: Date = new Date()): Promise<RuleSummary[]> {
  must(s, 'automation.rule.read');
  const rules = await s.tx
    .select()
    .from(automationRules)
    .where(eq(automationRules.orgId, s.actor.orgId))
    .orderBy(asc(automationRules.name));
  if (rules.length === 0) return [];
  const ids = rules.map((r) => r.id);
  const versions = await s.tx
    .select()
    .from(automationRuleVersions)
    .where(inArray(automationRuleVersions.ruleId, ids))
    .orderBy(asc(automationRuleVersions.version));
  const counts = new Map(
    (
      await s.tx
        .select({ ruleId: automationRuns.ruleId, value: count(), last: max(automationRuns.ranAt) })
        .from(automationRuns)
        .where(
          and(
            inArray(automationRuns.ruleId, ids),
            gt(automationRuns.ranAt, new Date(now.getTime() - 30 * 86_400_000)),
          ),
        )
        .groupBy(automationRuns.ruleId)
    ).map((r) => [r.ruleId, r]),
  );
  const owners = await names(
    s,
    rules.map((r) => r.ownerUserId),
  );
  return rules.map((rule) => {
    const mine = versions.filter((v) => v.ruleId === rule.id);
    const latest = mine[mine.length - 1];
    const shown = mine.find((v) => v.id === rule.activeVersionId) ?? latest;
    const definition = shown?.definition as unknown as Definition | undefined;
    return {
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      ownerName: owners.get(rule.ownerUserId) ?? '',
      trigger: definition?.trigger.key ?? null,
      actionKinds: [...new Set(definition?.actions.map((a) => a.kind) ?? [])],
      latestStatus: latest?.status ?? 'approved',
      hasActive: rule.activeVersionId !== null,
      latestVersionId: latest?.id ?? null,
      runsLast30Days: counts.get(rule.id)?.value ?? 0,
      lastRunAt: counts.get(rule.id)?.last?.toISOString() ?? null,
      lastErrorCode: rule.lastErrorCode,
      troubleCode: rule.troubleCode,
    };
  });
}

export interface VersionView {
  id: string;
  version: number;
  status: string;
  needsApproval: boolean;
  definition: Definition;
  authorName: string;
  createdOn: string;
}

export interface RuleDetail {
  id: string;
  name: string;
  enabled: boolean;
  ownerName: string;
  ownerIsMe: boolean;
  lastCheckedAt: string | null;
  lastErrorCode: string | null;
  troubleCode: string | null;
  troubleAt: string | null;
  cappedAt: string | null;
  heldCount: number;
  active: VersionView | null;
  /** The newest version when it is not the running one. */
  proposed: VersionView | null;
  approval: {
    requestId: string;
    status: string;
    canDecide: boolean;
    canWithdraw: boolean;
    /** Who is asked to decide: empty means it must be withdrawn and sent again, or reassigned. */
    approverNames: string[];
  } | null;
  can: { manage: boolean; webhooks: boolean };
}

export async function getRule(
  s: ScopedSession,
  ruleId: string,
  now: Date = new Date(),
): Promise<RuleDetail> {
  must(s, 'automation.rule.read');
  const [rule] = await s.tx
    .select()
    .from(automationRules)
    .where(and(eq(automationRules.orgId, s.actor.orgId), eq(automationRules.id, ruleId)));
  if (!rule) throw new NotFoundError('errors.automation.ruleNotFound');
  const versions = await s.tx
    .select()
    .from(automationRuleVersions)
    .where(eq(automationRuleVersions.ruleId, rule.id))
    .orderBy(asc(automationRuleVersions.version));
  const latest = versions[versions.length - 1];
  const active = versions.find((v) => v.id === rule.activeVersionId);
  const proposed =
    latest && latest.id !== rule.activeVersionId && latest.status !== 'superseded'
      ? latest
      : undefined;
  const authors = await names(s, [...versions.map((v) => v.createdBy), rule.ownerUserId]);
  const timeZone = await orgTimeZone(s.tx, s.actor.orgId);
  const view = (v: VersionRow): VersionView => ({
    id: v.id,
    version: v.version,
    status: v.status,
    needsApproval: v.needsApproval,
    definition: v.definition as unknown as Definition,
    authorName: authors.get(v.createdBy) ?? '',
    createdOn: businessDate(timeZone, v.createdAt),
  });

  let approval: RuleDetail['approval'] = null;
  if (proposed && ['pending', 'sent_back'].includes(proposed.status)) {
    const request = await requestOf(s, proposed.id);
    if (request) {
      // Who is actually asked: a permission given after it was sent assigns nobody.
      const assigned = await s.tx
        .select({ approverId: approvalAssignments.approverId })
        .from(approvalAssignments)
        .where(
          and(
            eq(approvalAssignments.requestId, request.id),
            eq(approvalAssignments.status, 'pending'),
          ),
        );
      const approverNames = await names(
        s,
        assigned.map((a) => a.approverId),
      );
      // Whether the viewer may act comes from the engine; one who may not see it may not act.
      const detail = await getRequestDetail(s, request.id, now).catch((error: unknown) => {
        if (error instanceof NotFoundError || error instanceof AccessDeniedError) return null;
        throw error;
      });
      approval = {
        requestId: request.id,
        status: request.status,
        canDecide: detail?.can.decide ?? false,
        canWithdraw: detail?.can.withdraw ?? false,
        approverNames: [...approverNames.values()].sort(),
      };
    }
  }

  return {
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    ownerName: authors.get(rule.ownerUserId) ?? '',
    ownerIsMe: rule.ownerUserId === s.actor.userId,
    lastCheckedAt: rule.lastCheckedAt?.toISOString() ?? null,
    lastErrorCode: rule.lastErrorCode,
    troubleCode: rule.troubleCode,
    troubleAt: rule.troubleAt?.toISOString() ?? null,
    cappedAt: rule.cappedAt?.toISOString() ?? null,
    heldCount: rule.heldCount,
    active: active ? view(active) : null,
    proposed: proposed ? view(proposed) : null,
    approval,
    can: {
      manage: hasPermission(s.actor, p['automation.rule.manage']),
      webhooks: hasPermission(s.actor, p['automation.webhook.manage']),
    },
  };
}

export interface DryRunMatch {
  personName: string | null;
  date: string | null;
  actions: { kind: string; recipientName: string | null; skip: string | null }[];
}

export const DRY_RUN_SHOWN = 25;

class Undo extends Error {
  constructor(readonly value: { total: number; matches: DryRunMatch[] }) {
    super('dry run');
  }
}

/**
 * Who a rule would reach now, as the caller would run it. For events, those of the last thirty days
 * are shown as examples (switching on never replays them). Everything runs inside a savepoint that is
 * always rolled back, so nothing a read may tidy up is kept.
 */
export async function dryRun(
  s: ScopedSession,
  raw: unknown,
  now: Date = new Date(),
): Promise<{ total: number; matches: DryRunMatch[] }> {
  must(s, 'automation.rule.manage');
  userId(s);
  const definition = await validateDefinition(s, raw);
  const timeZone = await orgTimeZone(s.tx, s.actor.orgId);
  try {
    await s.tx.transaction(async (inner) => {
      const session = new ScopedSession(inner, s.actor, getFieldCipher(), s.db);
      const found = await findOccurrences(session, definition, {
        now,
        timeZone,
        sinceAt: new Date(now.getTime() - 30 * 86_400_000),
      });
      const matches: DryRunMatch[] = [];
      for (const occurrence of found.occurrences.slice(0, DRY_RUN_SHOWN)) {
        const planned = await planActions(session, { ...found.context, ruleId: '' }, occurrence);
        const recipients = await names(
          session,
          planned.flatMap((a) => (a.recipientUserId ? [a.recipientUserId] : [])),
        );
        matches.push({
          personName: occurrence.person?.name ?? null,
          date: occurrence.vars.date ?? null,
          actions: planned.map((a) => ({
            kind: a.kind,
            recipientName: a.recipientUserId ? (recipients.get(a.recipientUserId) ?? '') : null,
            skip: a.skip,
          })),
        });
      }
      throw new Undo({ total: found.occurrences.length, matches });
    });
  } catch (error) {
    if (error instanceof Undo) return error.value;
    throw error;
  }
  throw new Error('a dry run is always rolled back');
}

/** What the editor offers: only what the caller could save. */
export async function editorOptions(s: ScopedSession, now: Date = new Date()) {
  must(s, 'automation.rule.manage');
  const timeZone = await orgTimeZone(s.tx, s.actor.orgId);
  const people = await loadPeople(s, businessDate(timeZone, now));
  const distinct = (pick: (x: (typeof people.all)[number]) => [string | null, string | null]) =>
    [
      ...new Map(
        people.all.flatMap((person) => {
          const [id, name] = pick(person);
          return id && name ? [[id, name] as const] : [];
        }),
      ),
    ]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  const staff = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(eq(users.orgId, s.actor.orgId), eq(users.userType, 'staff'), eq(users.status, 'active')),
    )
    .orderBy(asc(users.name));
  const roleRows = await s.tx
    .select({ key: roles.key, name: roles.name })
    .from(roles)
    .where(eq(roles.orgId, s.actor.orgId))
    .orderBy(asc(roles.name));
  const endpoints = hasPermission(s.actor, p['automation.webhook.manage'])
    ? await s.tx
        .select({ id: automationWebhookEndpoints.id, name: automationWebhookEndpoints.name })
        .from(automationWebhookEndpoints)
        .where(
          and(
            eq(automationWebhookEndpoints.orgId, s.actor.orgId),
            eq(automationWebhookEndpoints.active, true),
          ),
        )
    : [];
  return {
    triggers: listTriggers().map((t) => ({
      key: t.key,
      subject: t.subject,
      conditionFields: [...t.conditionFields],
      variables: [...t.variables],
      record: t.record ?? null,
    })),
    fields: listFields()
      .filter((f) => hasPermission(s.actor, f.permission))
      .map((f) => ({
        key: f.key,
        record: f.record,
        options: f.options ? [...f.options] : null,
        format: f.format ?? null,
      })),
    staff: staff.filter((u) => people.wholeCompany || people.byUserId.has(u.id)),
    roles: roleRows,
    endpoints,
    conditionValues: {
      legalEntityId: distinct((x) => [x.legalEntityId, x.entity]),
      departmentId: distinct((x) => [x.departmentId, x.department]),
      locationId: distinct((x) => [x.locationId, x.location]),
      gradeId: distinct((x) => [x.gradeId, x.grade]),
    },
  };
}
