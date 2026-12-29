import { and, asc, count, eq, gt, inArray, isNotNull, notInArray, sql } from '@solarhr/db/orm';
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
import { codeOf, isPassing } from './errors';
import { loadPeople, type PeopleIndex } from './people-index';
import { AUDIT, automationPermissions as p } from './permissions';
import { planActions, type PlanContext } from './plan';
import {
  conditionsHold,
  localStamp,
  missedDays,
  missedSlots,
  type Definition,
  type ScheduleParams,
} from './pure';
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

type RunStatus = 'done' | 'partial' | 'failed' | 'nothing';

/**
 * Claims the firing and does it. 'duplicate' when this rule has already run for it. A firing the
 * cap once recorded as dropped is taken over if there is room after all.
 */
async function runOne(
  db: Database,
  actor: Actor,
  rule: RuleRow,
  versionId: string,
  context: PlanContext,
  occurrence: Occurrence,
  warn: (line: string) => void,
): Promise<RunStatus | 'duplicate'> {
  return withScope(db, actor, async (s) => {
    const claim = {
      orgId: rule.orgId,
      ruleId: rule.id,
      versionId,
      occurrenceKey: occurrence.key,
      triggerKey: context.trigger.key,
      personId: occurrence.person?.personId ?? null,
      recordType: occurrence.record?.type ?? null,
      recordId: occurrence.record?.id ?? null,
      detail: needsOf(occurrence),
      ranAt: context.now,
    };
    let [run] = await s.tx
      .insert(automationRuns)
      .values(claim)
      .onConflictDoNothing()
      .returning({ id: automationRuns.id });
    if (!run) {
      [run] = await s.tx
        .update(automationRuns)
        .set({ status: 'done', versionId, ranAt: context.now })
        .where(
          and(
            eq(automationRuns.ruleId, rule.id),
            eq(automationRuns.occurrenceKey, occurrence.key),
            eq(automationRuns.status, 'dropped'),
          ),
        )
        .returning({ id: automationRuns.id });
    }
    if (!run) return 'duplicate';
    const runId = run.id;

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
            action.run!(new ScopedSession(inner, s.actor, getFieldCipher()), runId),
          );
          outcome = reason ? 'skipped' : 'done';
        } catch (error) {
          // A passing fault undoes the whole firing, so that the next check does it again.
          if (isPassing(error)) throw error;
          outcome = 'failed';
          reason = codeOf(error);
          warn(logLine(rule, `action code=${reason}`, error));
        }
      }
      if (outcome === 'done') done += 1;
      if (outcome === 'failed') failed += 1;
      await s.tx.insert(automationRunActions).values({
        orgId: rule.orgId,
        runId,
        position: action.position,
        kind: action.kind,
        outcome,
        reasonCode: reason,
        recipientUserId: action.recipientUserId,
        deliveryId: outcome === 'done' ? (action.deliveryId ?? null) : null,
      });
    }
    // "Done" is said only when something was.
    const status: RunStatus =
      done > 0 ? (failed > 0 ? 'partial' : 'done') : failed > 0 ? 'failed' : 'nothing';
    await s.tx.update(automationRuns).set({ status }).where(eq(automationRuns.id, runId));
    await s.audit({
      action: 'automation.rule.run',
      entityType: AUDIT.rule,
      entityId: rule.id,
      metadata: { runId, versionId, status, done, failed },
    });
    return status;
  });
}

/** What more a viewer needs, to be shown who a firing was about (a sensitive document). */
const needsOf = (occurrence: Occurrence) =>
  occurrence.alsoNeeds?.length ? { needs: [...occurrence.alsoNeeds] } : null;

/** A log line: ids, a code and the kind of error. Never its text. */
function logLine(rule: RuleRow, what: string, error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  return `[worker] automation org=${rule.orgId} rule=${rule.id} ${what} name=${name}`;
}

/** One line in the history for what passed while the rule was not checked. */
async function recordMissed(
  s: ScopedSession,
  rule: RuleRow,
  versionId: string,
  definition: Definition,
  input: { now: Date; timeZone: string },
): Promise<void> {
  const enabled = rule.enabledAt;
  if (!enabled) return;
  const seen = rule.lastCheckedAt && rule.lastCheckedAt > enabled ? rule.lastCheckedAt : enabled;
  const { trigger, params } = triggerOf(definition);
  let missed;
  if (trigger.key === 'schedule') {
    missed = missedSlots(
      params as ScheduleParams,
      localStamp(seen, input.timeZone),
      localStamp(input.now, input.timeZone),
    );
  } else {
    const keeps = trigger.keepsForDays(params);
    if (keeps === null) return;
    missed = missedDays(
      keeps,
      localStamp(seen, input.timeZone).slice(0, 10),
      businessDate(input.timeZone, input.now),
    );
  }
  if (!missed) return;
  await s.tx
    .insert(automationRuns)
    .values({
      orgId: rule.orgId,
      ruleId: rule.id,
      versionId,
      occurrenceKey: `missed:${missed.from}:${missed.to}`,
      triggerKey: trigger.key,
      status: 'missed',
      detail: missed,
      ranAt: input.now,
    })
    .onConflictDoNothing();
}

/** Lines of the log that are not firings: they use no room under the cap and are not counted. */
export const NOT_RUNS = ['dropped', 'missed'];

/**
 * One rule: everything new since it was switched on, up to its hourly cap, and a note on the rule
 * of what the check found: when, what waits for room, and whether something went wrong.
 */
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
    await recordMissed(s, rule, version.id, definition, { now, timeZone });
    const keys = found.occurrences.map((o) => o.key);
    const seen = new Set(
      keys.length === 0
        ? []
        : (
            await s.tx
              .select({ key: automationRuns.occurrenceKey, status: automationRuns.status })
              .from(automationRuns)
              .where(
                and(
                  eq(automationRuns.ruleId, rule.id),
                  inArray(automationRuns.occurrenceKey, keys),
                ),
              )
          )
            .filter((r) => r.status !== 'dropped')
            .map((r) => r.key),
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
        notInArray(automationRuns.status, NOT_RUNS),
      ),
    );
  let room = Math.max(0, definition.hourlyCap - (recent?.value ?? 0));
  let runs = 0;
  let error: string | null = null;
  const held: Occurrence[] = [];
  const statuses: RunStatus[] = [];
  for (const occurrence of fresh) {
    if (room === 0) {
      // Not claimed, so it runs in a later hour.
      held.push(occurrence);
      continue;
    }
    try {
      const status = await runOne(db, actor, rule, version.id, context, occurrence, warn);
      if (status !== 'duplicate') {
        statuses.push(status);
        runs += 1;
        room -= 1;
      }
    } catch (caught) {
      error = codeOf(caught);
      warn(logLine(rule, `code=${error}`, caught));
    }
  }

  // Whatever the trigger will not find tomorrow is written down today, so it is not lost unseen.
  const last = held.filter((o) => o.lastDay !== null && o.lastDay <= context.today);
  if (last.length > 0) {
    await db
      .insert(automationRuns)
      .values(
        last.map((o) => ({
          orgId: rule.orgId,
          ruleId: rule.id,
          versionId: version.id,
          occurrenceKey: o.key,
          triggerKey: context.trigger.key,
          personId: o.person?.personId ?? null,
          recordType: o.record?.type ?? null,
          recordId: o.record?.id ?? null,
          status: 'dropped',
          detail: needsOf(o),
          ranAt: now,
        })),
      )
      .onConflictDoNothing();
  }

  const failed = statuses.some((x) => x === 'failed' || x === 'partial');
  const found = failed ? 'failed_actions' : statuses.includes('nothing') ? 'did_nothing' : null;
  /*
   * Decided in the database, against the mark as it is now: a webhook's mark may have been made
   * while this sweep ran, and it stays until a message gets through or somebody dismisses it.
   */
  const keep = sql`${automationRules.troubleCode} = 'webhook_failed'`;
  const mark =
    found || runs > 0
      ? {
          troubleCode: sql`case when ${keep} then ${automationRules.troubleCode} else ${found} end`,
          troubleAt: sql`case when ${keep} then ${automationRules.troubleAt} else ${found ? now.toISOString() : null}::timestamptz end`,
          troubleCount: sql`case when ${keep} then ${automationRules.troubleCount} else 0 end`,
        }
      : {};
  await db
    .update(automationRules)
    .set({
      lastCheckedAt: now,
      lastErrorCode: error,
      lastErrorAt: error ? now : null,
      heldCount: held.length,
      cappedAt: held.length > 0 ? (rule.cappedAt ?? now) : null,
      ...mark,
      // A note about the rule, not a change to it.
      updatedAt: rule.updatedAt,
    })
    .where(eq(automationRules.id, rule.id));
  return { runs, held: held.length, error };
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
    try {
      const outcome = await runRule(db, rule, { now, warn });
      result.runs += outcome.runs;
      result.held += outcome.held;
      if (outcome.error) result.errors += 1;
    } catch (caught) {
      const code = codeOf(caught);
      result.errors += 1;
      warn(logLine(rule, `code=${code}`, caught));
      // The check did not finish, so "last checked" stays where it was. Noting that on the rule
      // must not stop the rules and companies after this one.
      try {
        await db
          .update(automationRules)
          .set({ lastErrorCode: code, lastErrorAt: now, updatedAt: rule.updatedAt })
          .where(eq(automationRules.id, rule.id));
      } catch (second) {
        warn(logLine(rule, `not noted code=${codeOf(second)}`, second));
      }
    }
  }
  return result;
}
