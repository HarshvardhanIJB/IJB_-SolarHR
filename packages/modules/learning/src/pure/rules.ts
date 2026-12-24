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
  cancelledWhy: string | null;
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
  /** Back in force with the dates they had. */
  restore: { id: string; ruleId: string | null }[];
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
 * When a first assignment falls due: a joiner's date runs from the joining day, so it does not
 * depend on when the job ran; anyone else's runs from the day it was assigned.
 */
export function firstDue(rule: Rule, m: Member, assignedOn: string): string {
  return m.serviceStart >= rule.effectiveFrom
    ? addDays(m.serviceStart, rule.joinerDueDays ?? rule.dueDays)
    : addDays(assignedOn, rule.dueDays);
}

const key = (personId: string, trainingId: string) => `${personId}:${trainingId}`;

/**
 * What the assignment job must change. Running it again on its own result asks for nothing.
 * One row per person, training and cycle however many rules ask; the earliest date wins.
 *
 * `members` hold a seat today; `employed` have not left (a seat or one still to come). Someone
 * between two positions is left exactly as they are. A row that comes back keeps its due date, so
 * a move out of a rule and back again does not wipe out that it was late.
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
  const plan: Plan = { create: [], cancel: [], restore: [], repoint: [] };
  const latest = new Map<string, Existing>();
  for (const row of existing) {
    const k = key(row.personId, row.trainingId);
    const seen = latest.get(k);
    if (!seen || row.cycle > seen.cycle) latest.set(k, row);
  }

  const wanted = new Set<string>();
  const present = new Set(members.map((m) => m.personId));
  for (const m of members) {
    const byTraining = new Map<string, Rule[]>();
    for (const rule of rules) {
      if (!ruleApplies(rule, m, today)) continue;
      byTraining.set(rule.trainingId, [...(byTraining.get(rule.trainingId) ?? []), rule]);
    }
    for (const [trainingId, applying] of byTraining) {
      wanted.add(key(m.personId, trainingId));
      const first = applying
        .map((rule) => ({ rule, dueOn: firstDue(rule, m, today) }))
        .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.rule.id.localeCompare(b.rule.id))[0]!;
      const row = latest.get(key(m.personId, trainingId));
      const create = (cycle: number, ruleId: string, dueOn: string) =>
        plan.create.push({
          personId: m.personId,
          trainingId,
          ruleId,
          cycle,
          assignedOn: today,
          dueOn,
        });
      if (!row) {
        create(1, first.rule.id, first.dueOn);
        continue;
      }
      if (row.completedOn) {
        const repeating = applying
          .filter((rule) => rule.repeatMonths !== null)
          .sort((a, b) => a.repeatMonths! - b.repeatMonths! || a.id.localeCompare(b.id))[0];
        if (!repeating) continue;
        const dueOn = addMonths(row.completedOn, repeating.repeatMonths!);
        if (addDays(dueOn, -renewalLeadDays) <= today) create(row.cycle + 1, repeating.id, dueOn);
        continue;
      }
      if (row.cancelledOn) {
        plan.restore.push({ id: row.id, ruleId: first.rule.id });
      } else if (row.source === 'rule' && !applying.some((rule) => rule.id === row.ruleId)) {
        plan.repoint.push({ id: row.id, ruleId: first.rule.id });
      }
    }
  }

  for (const row of latest.values()) {
    // Somebody back after leaving gets their hand-made assignments back too.
    const back = present.has(row.personId) && row.cancelledWhy === 'left' && !row.completedOn;
    if (back && row.source === 'manual' && !wanted.has(key(row.personId, row.trainingId))) {
      plan.restore.push({ id: row.id, ruleId: null });
    }
  }
  for (const row of existing) {
    if (row.completedOn || row.cancelledOn) continue;
    if (!employed.has(row.personId)) {
      plan.cancel.push({ id: row.id, why: 'left' });
    } else if (
      present.has(row.personId) &&
      row.source === 'rule' &&
      !wanted.has(key(row.personId, row.trainingId))
    ) {
      plan.cancel.push({ id: row.id, why: 'rule' });
    }
  }
  return plan;
}
