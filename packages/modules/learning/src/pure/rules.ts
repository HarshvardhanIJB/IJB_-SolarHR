import { addDays, addMonths } from './dates';

/** A person with a seat on the date, as the rules see them. */
export interface Member {
  personId: string;
  positionId: string;
  gradeId: string;
  departmentId: string;
  locationId: string | null;
  legalEntityId: string | null;
  /** First day of continuous service. */
  serviceStart: string;
}

export interface Rule {
  id: string;
  trainingId: string;
  gradeIds: readonly string[];
  departmentIds: readonly string[];
  positionIds: readonly string[];
  locationIds: readonly string[];
  legalEntityIds: readonly string[];
  joinersOnly: boolean;
  joinersFrom: string;
  dueDays: number;
  joinerDueDays: number | null;
  repeatMonths: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface Existing {
  id: string;
  personId: string;
  trainingId: string;
  ruleId: string | null;
  source: 'rule' | 'manual';
  cycle: number;
  dueOn: string;
  completedOn: string | null;
  cancelledOn: string | null;
}

export interface Plan {
  create: {
    personId: string;
    trainingId: string;
    ruleId: string;
    cycle: number;
    assignedOn: string;
    dueOn: string;
  }[];
  cancel: { id: string; why: 'left' | 'rule' }[];
  /** Open rule assignments whose rule was replaced by another that still asks for the training. */
  repoint: { id: string; ruleId: string }[];
}

export const inForce = (r: Pick<Rule, 'effectiveFrom' | 'effectiveTo'>, today: string): boolean =>
  r.effectiveFrom <= today && (r.effectiveTo === null || r.effectiveTo >= today);

const matches = (list: readonly string[], value: string | null) =>
  list.length === 0 || (value !== null && list.includes(value));

export function ruleApplies(rule: Rule, m: Member, today: string): boolean {
  return (
    inForce(rule, today) &&
    matches(rule.gradeIds, m.gradeId) &&
    matches(rule.departmentIds, m.departmentId) &&
    matches(rule.positionIds, m.positionId) &&
    matches(rule.locationIds, m.locationId) &&
    matches(rule.legalEntityIds, m.legalEntityId) &&
    (!rule.joinersOnly || m.serviceStart >= rule.joinersFrom)
  );
}

/**
 * How long ago a session may have been held and still count for an open row: the shortest repeat
 * among the row's own rule and the rules in force that ask it of this person (a rule for others
 * says nothing about them), else `fallback`.
 */
export function creditMonths(
  rules: readonly Rule[],
  row: { trainingId: string; ruleId: string | null },
  seat: Member | undefined,
  today: string,
  fallback: number,
): number {
  const repeats = rules.flatMap((rule) =>
    rule.trainingId === row.trainingId &&
    rule.repeatMonths !== null &&
    (rule.id === row.ruleId || (seat !== undefined && ruleApplies(rule, seat, today)))
      ? [rule.repeatMonths]
      : [],
  );
  return repeats.length > 0 ? Math.min(...repeats) : fallback;
}

/**
 * When a first assignment falls due: a joiner's date runs from the joining day, so it does not
 * depend on when the job ran; anyone else's runs from the day it was assigned.
 */
export function firstDue(rule: Rule, m: Member, assignedOn: string): string {
  return m.serviceStart >= rule.effectiveFrom
    ? addDays(m.serviceStart, rule.joinerDueDays ?? rule.dueDays)
    : addDays(assignedOn, rule.dueDays);
}

/**
 * When a training that was closed for this person is asked for again: fresh days, never the old
 * date. For someone who has joined again since, the joiner's days from the new joining day.
 */
export function dueAgain(rule: Rule, m: Member, closedOn: string | null, today: string): string {
  return closedOn !== null && m.serviceStart > closedOn
    ? firstDue(rule, m, today)
    : addDays(today, rule.dueDays);
}

const key = (personId: string, trainingId: string) => `${personId}:${trainingId}`;

/**
 * What the assignment job must change. Running it again on its own result asks for nothing.
 * One row per person, training and cycle however many rules ask; the earliest date wins.
 *
 * `members` hold a seat today; `employed` have not left (a seat or one still to come). Someone
 * between two positions keeps what they owe, with its date, while its rule runs. A row that
 * was closed (no rule asked, taken back by hand, the person left) stays closed: a new need is a
 * new row with dates of its own.
 */
export function planAssignments(input: {
  members: readonly Member[];
  rules: readonly Rule[];
  employed: ReadonlySet<string>;
  existing: readonly Existing[];
  today: string;
  renewalLeadDays: number;
}): Plan {
  const { members, employed, rules, existing, today, renewalLeadDays } = input;
  const plan: Plan = { create: [], cancel: [], repoint: [] };
  // The last row of each, for the numbering, and the one in hand: an open row before a done one.
  const latest = new Map<string, Existing>();
  const held = new Map<string, Existing>();
  for (const row of existing) {
    const k = key(row.personId, row.trainingId);
    if (row.cycle > (latest.get(k)?.cycle ?? 0)) latest.set(k, row);
    if (row.cancelledOn) continue;
    const have = held.get(k);
    const better =
      !have ||
      (!row.completedOn && Boolean(have.completedOn)) ||
      (Boolean(row.completedOn) === Boolean(have.completedOn) && row.cycle > have.cycle);
    if (better) held.set(k, row);
  }

  const wanted = new Set<string>();
  const present = new Map(members.map((m) => [m.personId, m]));
  // A rule saved to start later, holding a row that was moved to it, keeps the row open when it
  // will ask it of this person: someone who moved into its scope early is not dropped and asked anew.
  const comingFor = (row: Existing, m: Member) =>
    rules.some(
      (r) => r.id === row.ruleId && r.effectiveFrom > today && ruleApplies(r, m, r.effectiveFrom),
    );
  for (const m of members) {
    const byTraining = new Map<string, Rule[]>();
    for (const rule of rules) {
      if (!ruleApplies(rule, m, today)) continue;
      byTraining.set(rule.trainingId, [...(byTraining.get(rule.trainingId) ?? []), rule]);
    }
    for (const [trainingId, applying] of byTraining) {
      const k = key(m.personId, trainingId);
      wanted.add(k);
      const last = latest.get(k);
      const row = held.get(k);
      const first = applying
        .map((rule) => ({
          rule,
          dueOn:
            last && !row ? dueAgain(rule, m, last.cancelledOn, today) : firstDue(rule, m, today),
        }))
        .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.rule.id.localeCompare(b.rule.id))[0]!;
      const create = (ruleId: string, dueOn: string) =>
        plan.create.push({
          personId: m.personId,
          trainingId,
          ruleId,
          cycle: (last?.cycle ?? 0) + 1,
          assignedOn: today,
          dueOn,
        });
      if (!row) {
        create(first.rule.id, first.dueOn);
        continue;
      }
      if (row.completedOn) {
        const repeating = applying
          .filter((rule) => rule.repeatMonths !== null)
          .sort((a, b) => a.repeatMonths! - b.repeatMonths! || a.id.localeCompare(b.id))[0];
        if (!repeating) continue;
        const renewal = addMonths(row.completedOn, repeating.repeatMonths!);
        if (addDays(renewal, -renewalLeadDays) > today) continue;
        // A renewal nobody was asked for in time (back after a gap, a rule added again) starts fresh.
        create(repeating.id, renewal < today ? addDays(today, repeating.dueDays) : renewal);
        continue;
      }
      if (
        row.source === 'rule' &&
        !applying.some((rule) => rule.id === row.ruleId) &&
        !comingFor(row, m)
      ) {
        plan.repoint.push({ id: row.id, ruleId: first.rule.id });
      }
    }
  }

  for (const row of existing) {
    if (row.completedOn || row.cancelledOn) continue;
    if (!employed.has(row.personId)) {
      plan.cancel.push({ id: row.id, why: 'left' });
      continue;
    }
    if (row.source !== 'rule') continue;
    // With a seat: does any rule still ask. Between seats: has the row's own rule ended.
    const seat = present.get(row.personId);
    const asked = seat
      ? wanted.has(key(row.personId, row.trainingId)) || comingFor(row, seat)
      : rules.some(
          (r) => r.id === row.ruleId && (r.effectiveTo === null || r.effectiveTo >= today),
        );
    if (!asked) plan.cancel.push({ id: row.id, why: 'rule' });
  }
  return plan;
}
