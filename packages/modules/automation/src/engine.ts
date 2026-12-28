import { and, asc, count, eq, gt, inArray, isNotNull } from '@solarhr/db/orm';
import {
  automationRules,
  automationRuleVersions,
  automationRunActions,
  automationRuns,
  orgs,
  type Database,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  getFieldCipher,
  hasPermission,
  loadActor,
  ScopedSession,
  ValidationError,
  withScope,
  type Actor,
} from '@solarhr/core';
import { findTrigger, paramsOf, type Occurrence, type TriggerDef } from './catalogue';
import { codeOf } from './errors';
import { loadPeople, type PeopleIndex } from './people-index';
import { AUDIT, automationPermissions as p } from './permissions';
import { planActions, type PlanContext } from './plan';
import { conditionsHold, localStamp, type Definition } from './pure';
import { createReach } from './reach';

/*
 * The sweep. For each switched-on rule: find what has happened (under the author's session), drop
 * what the run log already has, and run each new firing in a transaction of its own, where the row
 * that claims it (unique per rule and occurrence) and everything it does commit together. One rule
 * or one company failing never stops the rest.
 */

export interface SweepResult {
  rules: number;
  runs: number;
  held: number;
  errors: number;
}

export interface SweepOptions {
  now?: Date;
  warn?: (line: string) => void;
}

type RuleRow = typeof automationRules.$inferSelect;

const HOUR_MS = 3_600_000;

export function triggerOf(definition: Definition): {
  trigger: TriggerDef<unknown>;
  params: unknown;
} {
  const trigger = findTrigger(definition.trigger.key);
  if (!trigger) throw new ValidationError('errors.automation.unknownTrigger');
  const params = trigger.params.safeParse(paramsOf(definition.trigger));
  if (!params.success) throw new ValidationError('errors.automation.invalidTrigger');
  return { trigger, params: params.data };
}

/** What a definition matches now, for the session asking (the author in a run, the caller in a dry run). */
export async function findOccurrences(
  s: ScopedSession,
  definition: Definition,
  input: { now: Date; timeZone: string; sinceAt: Date },
): Promise<{
  occurrences: Occurrence[];
  people: PeopleIndex;
  context: Omit<PlanContext, 'ruleId'>;
}> {
  const { trigger, params } = triggerOf(definition);
  const today = businessDate(input.timeZone, input.now);
  const people = await loadPeople(s, today);
  const found = await trigger.find(s, params, {
    today,
    now: input.now,
    timeZone: input.timeZone,
    since: localStamp(input.sinceAt, input.timeZone).slice(0, 10),
    sinceAt: input.sinceAt,
    people,
  });
  const occurrences = found.filter(
    (o) => !o.person || conditionsHold(definition.conditions, o.person),
  );
  return {
    occurrences,
    people,
    context: { definition, trigger, people, today, now: input.now },
  };
}

export async function orgTimeZone(ex: Executor, orgId: string): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return org?.timezone ?? 'Asia/Kolkata';
}

/** Claims the firing and does it. 'duplicate' when this rule has already run for it. */
async function runOne(
  db: Database,
  actor: Actor,
  rule: RuleRow,
  versionId: string,
  context: PlanContext,
  occurrence: Occurrence,
  warn: (line: string) => void,
): Promise<'ran' | 'duplicate'> {
  return withScope(db, actor, async (s) => {
    const [run] = await s.tx
      .insert(automationRuns)
      .values({
        orgId: rule.orgId,
        ruleId: rule.id,
        versionId,
        occurrenceKey: occurrence.key,
        triggerKey: context.trigger.key,
        personId: occurrence.person?.personId ?? null,
        recordType: occurrence.record?.type ?? null,
        recordId: occurrence.record?.id ?? null,
        ranAt: context.now,
      })
      .onConflictDoNothing()
      .returning({ id: automationRuns.id });
    if (!run) return 'duplicate';

    const planned = await planActions(s, context, occurrence, createReach(s));
    let done = 0;
    let failed = 0;
    for (const action of planned) {
      let outcome: 'done' | 'skipped' | 'failed' = 'skipped';
      let reason = action.skip;
      if (!reason && action.run) {
        try {
          // A savepoint: one action that fails leaves the others and the log standing.
          reason = await s.tx.transaction((inner) =>
            action.run!(new ScopedSession(inner, s.actor, getFieldCipher()), run.id),
          );
          outcome = reason ? 'skipped' : 'done';
        } catch (error) {
          outcome = 'failed';
          reason = codeOf(error);
          warn(`[worker] automation org=${rule.orgId} rule=${rule.id} action code=${reason}`);
        }
      }
      if (outcome === 'done') done += 1;
      if (outcome === 'failed') failed += 1;
      await s.tx.insert(automationRunActions).values({
        orgId: rule.orgId,
        runId: run.id,
        position: action.position,
        kind: action.kind,
        outcome,
        reasonCode: reason,
        recipientUserId: action.recipientUserId,
      });
    }
    const status = failed === 0 ? 'done' : done > 0 ? 'partial' : 'failed';
    if (status !== 'done') {
      await s.tx.update(automationRuns).set({ status }).where(eq(automationRuns.id, run.id));
    }
    await s.audit({
      action: 'automation.rule.run',
      entityType: AUDIT.rule,
      entityId: rule.id,
      metadata: { runId: run.id, versionId, status, done, failed },
    });
    return 'ran';
  });
}

/** One rule: everything new since it was switched on, up to its hourly cap. */
export async function runRule(
  db: Database,
  rule: RuleRow,
  options: SweepOptions = {},
): Promise<{ runs: number; held: number; error: string | null }> {
  const now = options.now ?? new Date();
  const warn = options.warn ?? ((line: string) => console.warn(line));
  if (!rule.enabled || !rule.activeVersionId) return { runs: 0, held: 0, error: null };

  const [version] = await db
    .select()
    .from(automationRuleVersions)
    .where(eq(automationRuleVersions.id, rule.activeVersionId));
  if (!version) throw new ValidationError('errors.automation.noVersion');
  const definition = version.definition as unknown as Definition;

  const actor = await loadActor(db, { orgId: rule.orgId, userId: rule.ownerUserId });
  if (!actor.active || !hasPermission(actor, p['automation.rule.manage'])) {
    throw new AccessDeniedError('errors.automation.ownerLostAccess');
  }
  const timeZone = await orgTimeZone(db, rule.orgId);

  const { fresh, context } = await withScope(db, actor, async (s) => {
    const found = await findOccurrences(s, definition, {
      now,
      timeZone,
      sinceAt: rule.enabledAt ?? now,
    });
    const keys = found.occurrences.map((o) => o.key);
    const seen = new Set(
      keys.length === 0
        ? []
        : (
            await s.tx
              .select({ key: automationRuns.occurrenceKey })
              .from(automationRuns)
              .where(
                and(
                  eq(automationRuns.ruleId, rule.id),
                  inArray(automationRuns.occurrenceKey, keys),
                ),
              )
          ).map((r) => r.key),
    );
    return {
      fresh: found.occurrences.filter((o) => !seen.has(o.key)),
      context: { ...found.context, ruleId: rule.id },
    };
  });

  const [recent] = await db
    .select({ value: count() })
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.ruleId, rule.id),
        gt(automationRuns.ranAt, new Date(now.getTime() - HOUR_MS)),
      ),
    );
  let room = Math.max(0, definition.hourlyCap - (recent?.value ?? 0));
  let runs = 0;
  let held = 0;
  let error: string | null = null;
  for (const occurrence of fresh) {
    if (room === 0) {
      // Not claimed, so it runs in a later hour.
      held += 1;
      continue;
    }
    try {
      if ((await runOne(db, actor, rule, version.id, context, occurrence, warn)) === 'ran') {
        runs += 1;
        room -= 1;
      }
    } catch (caught) {
      error = codeOf(caught);
      warn(`[worker] automation org=${rule.orgId} rule=${rule.id} code=${error}`);
    }
  }
  return { runs, held, error };
}

export async function runAutomationSweep(
  db: Database,
  options: SweepOptions = {},
): Promise<SweepResult> {
  const now = options.now ?? new Date();
  const warn = options.warn ?? ((line: string) => console.warn(line));
  const rules = await db
    .select()
    .from(automationRules)
    .where(and(eq(automationRules.enabled, true), isNotNull(automationRules.activeVersionId)))
    .orderBy(asc(automationRules.orgId), asc(automationRules.createdAt));
  const result: SweepResult = { rules: rules.length, runs: 0, held: 0, errors: 0 };
  for (const rule of rules) {
    let error: string | null;
    let held = 0;
    try {
      const outcome = await runRule(db, rule, { now, warn });
      result.runs += outcome.runs;
      held = outcome.held;
      error = outcome.error;
    } catch (caught) {
      error = codeOf(caught);
      warn(`[worker] automation org=${rule.orgId} rule=${rule.id} code=${error}`);
    }
    result.held += held;
    if (error) result.errors += 1;
    await db
      .update(automationRules)
      .set({
        lastCheckedAt: now,
        lastErrorCode: error,
        lastErrorAt: error ? now : null,
        ...(held > 0 ? { cappedAt: now } : {}),
        // A background note about the rule, not a change to it.
        updatedAt: rule.updatedAt,
      })
      .where(eq(automationRules.id, rule.id));
  }
  return result;
}
