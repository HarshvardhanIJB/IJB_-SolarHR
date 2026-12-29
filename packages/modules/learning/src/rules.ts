import { and, asc, eq, gte, isNull, or, sql } from '@solarhr/db/orm';
import {
  employments,
  learningAssignments,
  learningRules,
  learningTrainings,
  orgs,
  type Database,
} from '@solarhr/db';
import {
  NotFoundError,
  ValidationError,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, PATHS } from './constants';
import { audit, orgToday, seatedPeople, send, requireOrgWide } from './context';
import { findTraining, readSettings } from './catalogue';
import { closeAttempts, lockAssignments } from './assignments';
import { learningEvents } from './events';
import { learningPermissions as p } from './permissions';
import { now as clockNow } from './clock';
import { addDays, inForce, planAssignments, type Existing, type Rule } from './pure';

export interface RuleView extends Rule {
  name: string;
  trainingName: string;
  current: boolean;
}

export async function listRules(s: ScopedSession): Promise<RuleView[]> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const today = await orgToday(s);
  const rows = await s.tx
    .select({ rule: learningRules, trainingName: learningTrainings.name })
    .from(learningRules)
    .innerJoin(learningTrainings, eq(learningTrainings.id, learningRules.trainingId))
    .where(eq(learningRules.orgId, s.actor.orgId))
    .orderBy(asc(learningRules.name), asc(learningRules.effectiveFrom));
  return rows.map(({ rule, trainingName }) => ({
    ...rule,
    trainingName,
    current: inForce(rule, today),
  }));
}

export interface RuleInput {
  /** Set to change a rule: the old one ends the day before the new one starts. */
  replaces?: string | undefined;
  name: string;
  trainingId: string;
  gradeIds: string[];
  departmentIds: string[];
  positionIds: string[];
  locationIds: string[];
  legalEntityIds: string[];
  joinersOnly: boolean;
  dueDays: number;
  joinerDueDays: number | null;
  repeatMonths: number | null;
  effectiveFrom: string;
}

const whole = (n: number | null, min: number) => n === null || (Number.isInteger(n) && n >= min);

export async function saveRule(s: ScopedSession, input: RuleInput): Promise<{ id: string }> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const { replaces, ...values } = input;
  const name = values.name.trim();
  if (!name) throw new ValidationError('errors.learning.nameRequired');
  if (
    !whole(values.dueDays, 0) ||
    !whole(values.joinerDueDays, 0) ||
    !whole(values.repeatMonths, 1)
  ) {
    throw new ValidationError('errors.learning.badDays');
  }
  const training = await findTraining(s, values.trainingId);
  if (!training.active) throw new ValidationError('errors.learning.notInCatalogue');
  let joinersFrom = values.effectiveFrom;
  if (replaces) {
    const [old] = await s.tx
      .select()
      .from(learningRules)
      .where(and(eq(learningRules.orgId, s.actor.orgId), eq(learningRules.id, replaces)));
    if (!old) throw new NotFoundError();
    // Changing a joiners' rule does not turn its earlier joiners into old hands.
    if (old.joinersOnly && values.joinersOnly) joinersFrom = old.joinersFrom;
    await endRule(s, replaces, addDays(values.effectiveFrom, -1));
  }
  const [row] = await s.tx
    .insert(learningRules)
    .values({ orgId: s.actor.orgId, ...values, name, joinersFrom, createdBy: s.actor.userId })
    .returning({ id: learningRules.id });
  if (replaces) {
    // Held in id order first, the order everyone who holds assignments takes them in.
    await s.tx
      .select({ id: learningAssignments.id })
      .from(learningAssignments)
      .where(
        and(eq(learningAssignments.orgId, s.actor.orgId), eq(learningAssignments.ruleId, replaces)),
      )
      .orderBy(asc(learningAssignments.id))
      .for('update');
    // The open rows follow the change, those of people between two positions too: the job cannot
    // judge them again, and without this would take the old rule's end for the need's.
    await s.tx
      .update(learningAssignments)
      .set({ ruleId: row!.id })
      .where(
        and(
          eq(learningAssignments.orgId, s.actor.orgId),
          eq(learningAssignments.ruleId, replaces),
          eq(learningAssignments.trainingId, values.trainingId),
          isNull(learningAssignments.completedOn),
          isNull(learningAssignments.cancelledOn),
        ),
      );
  }
  await audit(s, 'create', AUDIT.rule, row!.id, {
    ...values,
    name,
    ...(replaces ? { replaces } : {}),
  });
  return row!;
}

/** Ends a rule after `lastDay` (today when not given). Its open assignments close at the next run. */
export async function endRule(s: ScopedSession, id: string, lastDay?: string): Promise<void> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const [rule] = await s.tx
    .select()
    .from(learningRules)
    .where(and(eq(learningRules.orgId, s.actor.orgId), eq(learningRules.id, id)));
  if (!rule) throw new NotFoundError();
  const last = lastDay ?? addDays(await orgToday(s), -1);
  const effectiveTo =
    rule.effectiveTo !== null && rule.effectiveTo < last ? rule.effectiveTo : last;
  await s.tx
    .update(learningRules)
    .set({ effectiveTo, updatedBy: s.actor.userId })
    .where(eq(learningRules.id, id));
  await audit(s, 'end', AUDIT.rule, id, { effectiveTo });
}

export interface SyncResult {
  created: number;
  cancelled: number;
}

/**
 * Brings the assignments in line with the rules and today's seats. Safe to run any number of times
 * and from two workers at once (one runs after the other; the unique key holds a row to one per
 * person, training and cycle).
 */
export async function syncAssignments(s: ScopedSession, at?: Date): Promise<SyncResult> {
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('learning.assignments'), hashtext(${s.actor.orgId}))`,
  );
  const result: SyncResult = { created: 0, cancelled: 0 };
  const settings = await readSettings(s);
  if (!settings) return result;
  const today = await orgToday(s, at);
  const seats = await seatedPeople(s, today);
  const rules = await s.tx
    .select({ rule: learningRules, active: learningTrainings.active, name: learningTrainings.name })
    .from(learningRules)
    .innerJoin(learningTrainings, eq(learningTrainings.id, learningRules.trainingId))
    .where(eq(learningRules.orgId, s.actor.orgId));
  const existing = await s.tx
    .select()
    .from(learningAssignments)
    .where(eq(learningAssignments.orgId, s.actor.orgId));
  // Still with the company: a position held now or one still to come.
  const employed = await s.tx
    .select({ personId: employments.personId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        or(isNull(employments.endDate), gte(employments.endDate, today)),
      ),
    );
  const plan = planAssignments({
    employed: new Set(employed.map((e) => e.personId)),
    members: [...seats.values()],
    rules: rules.filter((r) => r.active).map((r) => r.rule),
    existing: existing as Existing[],
    today,
    renewalLeadDays: settings.renewalLeadDays,
  });
  const trainingName = new Map(rules.map((r) => [r.rule.trainingId, r.name]));

  for (const row of plan.create) {
    const inserted = await s.tx
      .insert(learningAssignments)
      .values({ orgId: s.actor.orgId, source: 'rule', ...row })
      .onConflictDoNothing()
      .returning({ id: learningAssignments.id });
    if (inserted.length === 0) continue;
    result.created += 1;
    await audit(s, 'create', AUDIT.assignment, inserted[0]!.id, {
      personId: row.personId,
      trainingId: row.trainingId,
      dueOn: row.dueOn,
    });
    const userId = seats.get(row.personId)?.userId;
    if (userId) {
      await send(s, {
        event: learningEvents.assigned,
        recipients: [userId],
        vars: { training: trainingName.get(row.trainingId) ?? '', due: row.dueOn },
        link: { path: PATHS.mine },
      });
    }
  }
  // Taken in the one order before any is changed (see lockAssignments).
  await lockAssignments(
    s,
    [...plan.cancel, ...plan.repoint].map((row) => row.id),
  );
  for (const row of plan.cancel) {
    // Only what is still open: a completion that happened while the job worked stays.
    const done = await s.tx
      .update(learningAssignments)
      .set({ cancelledOn: today, cancelledWhy: row.why })
      .where(
        and(
          eq(learningAssignments.id, row.id),
          isNull(learningAssignments.completedOn),
          isNull(learningAssignments.cancelledOn),
        ),
      )
      .returning({ id: learningAssignments.id });
    if (done.length === 0) continue;
    await closeAttempts(s, row.id);
    await audit(s, 'cancel', AUDIT.assignment, row.id, { on: today, why: row.why });
    result.cancelled += 1;
  }
  for (const row of plan.repoint) {
    await s.tx
      .update(learningAssignments)
      .set({ ruleId: row.ruleId })
      .where(eq(learningAssignments.id, row.id));
  }
  return result;
}

/** The worker's run: every organisation, each in one transaction. */
export async function runAssignmentSync(
  db: Database,
  options: { now?: Date } = {},
): Promise<SyncResult> {
  const total: SyncResult = { created: 0, cancelled: 0 };
  const at = options.now ?? clockNow();
  const all = await db.select({ id: orgs.id }).from(orgs);
  for (const org of all) {
    const result = await withScope(db, systemActor(org.id), (s) => syncAssignments(s, at));
    total.created += result.created;
    total.cancelled += result.cancelled;
  }
  return total;
}
