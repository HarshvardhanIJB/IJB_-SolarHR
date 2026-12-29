import { and, asc, count, desc, eq, gt, inArray, max, notInArray, sql } from '@solarhr/db/orm';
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
  notify,
  NotFoundError,
  ScopedSession,
  SensitiveContentError,
  submitForApproval,
  systemActor,
  ValidationError,
  withdrawRequest,
  withdrawRequestAsSystem,
} from '@solarhr/core';
import { activateVersion } from './approvals';
import { findField, listFields, listTriggers } from './catalogue';
import { findOccurrences, NOT_RUNS, orgTimeZone, triggerOf } from './engine';
import { automationEvents } from './events';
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
import { createReach, managersCanSee, mayName, roleCanSee, variableNeeds } from './reach';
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

/** The approve permission for the whole company: a narrower grant decides nothing here. */
function approvesForTheCompany(s: ScopedSession): boolean {
  return grantsFor(s.actor, p['automation.rule.approve']).some((g) => g.scopeType === 'all');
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
  const recipient = async (
    to: { type: string; userId?: string; roleKey?: string },
    texts: readonly string[],
  ) => {
    if (to.type === 'manager' && trigger.subject !== 'person') throw invalid('noManager');
    if (to.type === 'person') await person(to.userId!);
    if (to.type === 'role') {
      const [role] = await s.tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, to.roleKey!)));
      if (!role) throw invalid('recipient');
    }
    await couldBeTold(to, [trigger.audience, ...variableNeeds(trigger, texts)]);
  };
  /* A pairing that can never work is refused here, not skipped at every run. */
  const couldBeTold = async (
    to: { type: string; userId?: string; roleKey?: string },
    /* One of each group is needed: the audience, then what each variable asks. */
    groups: readonly (readonly string[])[],
  ) => {
    // A schedule is about nobody: there is nothing a recipient must be able to see.
    if (trigger.audience.length === 0) return;
    if (to.type === 'manager') {
      if (trigger.lineManagerMayBeTold) return;
      for (const group of groups) {
        if (!(await managersCanSee(s.tx, s.actor.orgId, group))) throw invalid('managerNeverSees');
      }
    } else if (to.type === 'role') {
      for (const group of groups) {
        if (!(await roleCanSee(s.tx, s.actor.orgId, to.roleKey!, group))) {
          throw invalid('roleNeverSees');
        }
      }
    } else {
      const actor = await loadActor(s.tx, { orgId: s.actor.orgId, userId: to.userId! });
      const sees = (permission: string) =>
        grantsFor(actor, permission).some((grant) => grant.scopeType !== 'self');
      if (!groups.every((group) => group.some(sees))) throw invalid('personNeverSees');
    }
  };

  for (const action of definition.actions) {
    if (action.kind === 'notify') {
      await recipient(action.to, [action.title, action.message]);
      template(action.title);
      template(action.message);
    } else if (action.kind === 'task') {
      await recipient(action.to, [action.title, ...action.items]);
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

/** Takes the mark off a rule: it has been seen, and there may be no later message to clear it. */
export async function dismissTrouble(s: ScopedSession, ruleId: string): Promise<void> {
  must(s, 'automation.rule.manage');
  const rule = await lockRule(s, ruleId);
  if (!rule.troubleCode) return;
  await s.tx
    .update(automationRules)
    .set({ troubleCode: null, troubleAt: null, troubleCount: 0, updatedAt: rule.updatedAt })
    .where(eq(automationRules.id, rule.id));
  await s.audit({
    action: 'automation.rule.dismiss_trouble',
    entityType: AUDIT.rule,
    entityId: rule.id,
    before: { troubleCode: rule.troubleCode },
    after: { troubleCode: null },
  });
}

/**
 * A sent-back version is its author's to change or withdraw. When they cannot (they have left),
 * an approver closes it with a reason, so that the rule can be edited again.
 */
export async function closeSentBack(
  s: ScopedSession,
  input: { ruleId: string; reason: string },
): Promise<void> {
  if (!approvesForTheCompany(s)) throw new AccessDeniedError('errors.automation.notApprover');
  const me = userId(s);
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 300) throw invalid('reason');
  assertNoSensitiveText('reason', reason);
  const rule = await lockRule(s, input.ruleId);
  const version = await latestVersion(s, rule.id);
  const request = version ? await requestOf(s, version.id) : undefined;
  if (version?.status !== 'sent_back' || request?.status !== 'sent_back') {
    throw new ConflictError('errors.automation.notSentBack');
  }
  // Their own is theirs to withdraw, on the same screen.
  if (request.makerId === me) throw new ConflictError('errors.automation.notSentBack');
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher(), s.db);
  await withdrawRequestAsSystem(system, request.id, {
    comment: reason,
    causedBy: { entityType: AUDIT.rule, entityId: rule.id },
  });
  await s.audit({
    action: 'automation.rule.close_sent_back',
    entityType: AUDIT.rule,
    entityId: rule.id,
    after: { versionId: version.id, reason },
  });
  await tellOfClosing(s, {
    ruleId: rule.id,
    ruleName: rule.name,
    makerId: request.makerId,
    reason,
  });
}

/**
 * The author is always told, with the reason: a withdrawal by the system sends nothing. Where the
 * rule's name and the reason together read like a code, the name is left out.
 */
async function tellOfClosing(
  s: ScopedSession,
  input: { ruleId: string; ruleName: string; makerId: string; reason: string },
): Promise<void> {
  const tell = (plain: boolean) =>
    s.tx.transaction((inner) =>
      notify(new ScopedSession(inner, s.actor, getFieldCipher()), {
        event: plain ? automationEvents.ruleClosedPlain : automationEvents.ruleClosed,
        recipients: [input.makerId],
        vars: plain ? { reason: input.reason } : { ruleName: input.ruleName, reason: input.reason },
        link: { path: `/staff/settings/automation/${input.ruleId}` },
      }),
    );
  try {
    await tell(false);
  } catch (error) {
    if (!(error instanceof SensitiveContentError)) throw error;
    await tell(true);
  }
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
      troubleCount: 0,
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
            // A line saying something did not happen is not a run.
            notInArray(automationRuns.status, NOT_RUNS),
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

/**
 * Names for everything the shown versions refer to, so that whoever approves a version reads
 * exactly what it does, whether or not they could have written it. An address is its host only.
 */
export interface RuleNames {
  people: { id: string; name: string }[];
  roles: { key: string; name: string }[];
  endpoints: { id: string; name: string; host: string }[];
  /** Companies, departments, locations and grades named by conditions. */
  values: { id: string; name: string }[];
}

async function namesUsed(s: ScopedSession, definitions: readonly Definition[]): Promise<RuleNames> {
  const userIds: string[] = [];
  const roleKeys: string[] = [];
  const endpointIds: string[] = [];
  const valueIds: string[] = [];
  for (const definition of definitions) {
    for (const action of definition.actions) {
      if (action.kind === 'notify' || action.kind === 'task') {
        if (action.to.type === 'person') userIds.push(action.to.userId);
        if (action.to.type === 'role') roleKeys.push(action.to.roleKey);
      }
      if (action.kind === 'webhook') endpointIds.push(action.endpointId);
    }
    for (const condition of definition.conditions) {
      if (condition.field !== 'employmentType') valueIds.push(...condition.values);
    }
  }
  const orgId = s.actor.orgId;
  const people = [...(await names(s, userIds))].map(([id, name]) => ({ id, name }));
  const roleRows = roleKeys.length
    ? await s.tx
        .select({ key: roles.key, name: roles.name })
        .from(roles)
        .where(and(eq(roles.orgId, orgId), inArray(roles.key, roleKeys)))
    : [];
  const endpoints = endpointIds.length
    ? await s.tx
        .select({
          id: automationWebhookEndpoints.id,
          name: automationWebhookEndpoints.name,
          url: automationWebhookEndpoints.url,
        })
        .from(automationWebhookEndpoints)
        .where(
          and(
            eq(automationWebhookEndpoints.orgId, orgId),
            inArray(automationWebhookEndpoints.id, endpointIds),
          ),
        )
    : [];
  let values: RuleNames['values'] = [];
  if (valueIds.length > 0) {
    const ids = sql.join(
      [...new Set(valueIds)].map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const found = await s.tx.execute<{ id: string; name: string }>(sql`
      select id, name from departments where org_id = ${orgId}::uuid and id in (${ids})
      union all
      select id, name from locations where org_id = ${orgId}::uuid and id in (${ids})
      union all
      select id, code as name from grades where org_id = ${orgId}::uuid and id in (${ids})
      union all
      select id, code as name from legal_entities where org_id = ${orgId}::uuid and id in (${ids})`);
    values = found.rows;
  }
  return {
    people,
    roles: roleRows,
    endpoints: endpoints.map((e) => ({ id: e.id, name: e.name, host: new URL(e.url).host })),
    values,
  };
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
  troubleCount: number;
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
    /** An approver may close a sent-back version whose author cannot (they have left, say). */
    canClose: boolean;
    /** Who is asked to decide: empty means it must be withdrawn and sent again, or reassigned. */
    approverNames: string[];
  } | null;
  can: { manage: boolean; webhooks: boolean };
  names: RuleNames;
}

export async function getRule(
  s: ScopedSession,
  ruleId: string,
  now: Date = new Date(),
): Promise<RuleDetail> {
  if (!hasPermission(s.actor, p['automation.rule.approve'])) must(s, 'automation.rule.read');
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
        canClose:
          request.status === 'sent_back' &&
          request.makerId !== s.actor.userId &&
          approvesForTheCompany(s),
        approverNames: [...approverNames.values()].sort(),
      };
    }
  }

  const shown = [active, proposed].flatMap((v) => (v ? [view(v).definition] : []));
  return {
    names: await namesUsed(s, shown),
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    ownerName: authors.get(rule.ownerUserId) ?? '',
    ownerIsMe: rule.ownerUserId === s.actor.userId,
    lastCheckedAt: rule.lastCheckedAt?.toISOString() ?? null,
    lastErrorCode: rule.lastErrorCode,
    troubleCode: rule.troubleCode,
    troubleAt: rule.troubleAt?.toISOString() ?? null,
    troubleCount: rule.troubleCount,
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
  /** Null for a schedule, or for a person the caller may not be told about (`hasPerson`). */
  personName: string | null;
  hasPerson: boolean;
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
      const reach = createReach(session);
      for (const occurrence of found.occurrences.slice(0, DRY_RUN_SHOWN)) {
        const planned = await planActions(session, { ...found.context, ruleId: '' }, occurrence);
        const recipients = await names(
          session,
          planned.flatMap((a) => (a.recipientUserId ? [a.recipientUserId] : [])),
        );
        const named =
          occurrence.person !== null &&
          (await mayName(reach, s.actor.userId!, found.context.trigger, {
            person: occurrence.person,
            people: found.people,
            alsoNeeds: occurrence.alsoNeeds,
          }));
        matches.push({
          personName: named ? occurrence.person!.name : null,
          hasPerson: occurrence.person !== null,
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
