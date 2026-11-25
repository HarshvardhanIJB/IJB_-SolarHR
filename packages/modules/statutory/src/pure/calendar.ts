import { addDaysIso, addMonths, daysBetween, monthBounds } from './money';

/*
 * The compliance calendar. Which obligations an entity has comes from its registrations (core's
 * `legal_entity_registrations`); when they are due comes from the rule packs by effective date (the
 * caller passes a lookup; no date or amount is written here). Status and reminders are derived from
 * the organisation's own "today", which the server computes and passes in.
 */

export type ObligationKind = 'pf' | 'esi' | 'pt' | 'lwf' | 'tds_deposit' | 'tds_quarterly';
export const OBLIGATION_KINDS: readonly ObligationKind[] = [
  'pf',
  'esi',
  'pt',
  'lwf',
  'tds_deposit',
  'tds_quarterly',
];

/** Obligations that have a prepared filing (a file made from payroll); the others take proof only. */
export const HAS_FILING: Record<ObligationKind, boolean> = {
  pf: true,
  esi: true,
  pt: true,
  lwf: true,
  tds_deposit: false,
  tds_quarterly: false,
};

/** What has to be confirmed before an obligation is done. */
export const REQUIRES: Record<ObligationKind, readonly ('filed' | 'paid')[]> = {
  pf: ['filed', 'paid'],
  esi: ['filed', 'paid'],
  pt: ['paid'],
  lwf: ['paid'],
  tds_deposit: ['paid'],
  tds_quarterly: ['filed'],
};

export interface RegistrationLike {
  kind: string;
  stateCode: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface DueAnswer {
  date: string;
  /** The rule version that gave the date. */
  versionId: string;
}

/** Reads one entry of a pack's calendar for the month containing `periodFrom` (null: nothing due that month). */
export type DueLookup = (query: {
  pack: string;
  entry: string;
  periodFrom: string;
  stateCode: string | null;
}) => DueAnswer | null;

export interface CalendarItem {
  kind: ObligationKind;
  stateCode: string | null;
  periodFrom: string;
  periodTo: string;
  dueDate: string;
  /** PF: the return's own date when it differs from the payment's. */
  returnDueDate: string | null;
  versionIds: string[];
}

const registered = (
  regs: readonly RegistrationLike[],
  kind: string,
  state: string | null,
  from: string,
  to: string,
) =>
  regs.some(
    (r) =>
      r.kind === kind &&
      (state === null || r.stateCode === state) &&
      r.effectiveFrom <= to &&
      (r.effectiveTo === null || r.effectiveTo >= from),
  );

/** The obligations of one entity for `months` months starting at `fromMonth` (first day), in due order. */
export function obligationsFor(input: {
  registrations: readonly RegistrationLike[];
  due: DueLookup;
  fromMonth: string;
  months: number;
}): CalendarItem[] {
  const out: CalendarItem[] = [];
  const states = (kind: string) => [
    ...new Set(
      input.registrations
        .filter((r) => r.kind === kind && r.stateCode)
        .map((r) => r.stateCode as string),
    ),
  ];
  for (let i = 0; i < input.months; i++) {
    const periodFrom = addMonths(input.fromMonth, i);
    const { to: periodTo } = monthBounds(periodFrom);
    const push = (
      kind: ObligationKind,
      stateCode: string | null,
      main: DueAnswer | null,
      ret: DueAnswer | null = null,
    ) => {
      if (!main) return;
      out.push({
        kind,
        stateCode,
        periodFrom,
        periodTo,
        dueDate: main.date,
        returnDueDate: ret && ret.date !== main.date ? ret.date : null,
        versionIds: [...new Set([main.versionId, ...(ret ? [ret.versionId] : [])])],
      });
    };
    if (registered(input.registrations, 'pf', null, periodFrom, periodTo))
      push(
        'pf',
        null,
        input.due({ pack: 'statutory_calendar', entry: 'pf_payment', periodFrom, stateCode: null }),
        input.due({ pack: 'statutory_calendar', entry: 'pf_return', periodFrom, stateCode: null }),
      );
    if (registered(input.registrations, 'esi', null, periodFrom, periodTo))
      push(
        'esi',
        null,
        input.due({
          pack: 'statutory_calendar',
          entry: 'esi_payment',
          periodFrom,
          stateCode: null,
        }),
      );
    for (const state of states('pt'))
      if (registered(input.registrations, 'pt', state, periodFrom, periodTo))
        push(
          'pt',
          state,
          input.due({ pack: 'professional_tax', entry: 'payment', periodFrom, stateCode: state }),
        );
    for (const state of states('lwf'))
      if (registered(input.registrations, 'lwf', state, periodFrom, periodTo))
        push(
          'lwf',
          state,
          input.due({ pack: 'lwf', entry: 'payment', periodFrom, stateCode: state }),
        );
    if (registered(input.registrations, 'tan', null, periodFrom, periodTo)) {
      push(
        'tds_deposit',
        null,
        input.due({ pack: 'tds_calendar', entry: 'deposit', periodFrom, stateCode: null }),
      );
      push(
        'tds_quarterly',
        null,
        input.due({
          pack: 'tds_calendar',
          entry: 'quarterly_statement',
          periodFrom,
          stateCode: null,
        }),
      );
    }
  }
  return out.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) ||
      a.kind.localeCompare(b.kind) ||
      (a.stateCode ?? '').localeCompare(b.stateCode ?? ''),
  );
}

export type CalendarStatus = 'upcoming' | 'due_soon' | 'overdue' | 'filed' | 'paid';

export interface Confirmed {
  filed: boolean;
  paid: boolean;
}

export function statusOf(input: {
  kind: ObligationKind;
  dueDate: string;
  today: string;
  dueSoonDays: number;
  confirmed: Confirmed;
}): CalendarStatus {
  const need = REQUIRES[input.kind];
  const done = (x: 'filed' | 'paid') => input.confirmed[x];
  if (need.every(done)) return need.includes('paid') ? 'paid' : 'filed';
  const late = input.today > input.dueDate;
  if (done('filed') && !need.includes('paid')) return 'filed';
  if (done('filed') && !late) return 'filed';
  if (late) return 'overdue';
  return daysBetween(input.today, input.dueDate) <= input.dueSoonDays ? 'due_soon' : 'upcoming';
}

/** The April-to-March year containing a date: its first month and the year's label ("2026-27"). */
export function financialYear(iso: string): { from: string; label: string } {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  const start = m >= 4 ? y : y - 1;
  return {
    from: `${start}-04-01`,
    label: `${start}-${String((start + 1) % 100).padStart(2, '0')}`,
  };
}

// ---------------------------------------------------------------------------------------------
// Reminders

export interface ReminderKey {
  lead: number;
  tier: 'owner' | 'fallback';
  userId: string;
}
export const reminderKey = (k: ReminderKey) => `${k.lead}:${k.tier}:${k.userId}`;

/** The days before the due date that count, with 0 (the due date itself), largest first. */
export function milestones(leadDays: readonly number[]): number[] {
  return [...new Set([...leadDays.filter((n) => Number.isInteger(n) && n > 0), 0])].sort(
    (a, b) => b - a,
  );
}

/**
 * What the job does for one open obligation today. The owner gets one reminder per lead day: when the
 * worker was asleep and several lead days have passed, only the closest one is sent and the earlier
 * ones are recorded as skipped (never sent late). On the due date and after, the fallback people are
 * told once as well. Each (lead day, tier, person) is decided once, so repeating the job changes nothing.
 */
export function reminderPlan(input: {
  today: string;
  dueDate: string;
  leadDays: readonly number[];
  owners: readonly string[];
  fallbacks: readonly string[];
  decided: ReadonlySet<string>;
}): { send: ReminderKey[]; skip: ReminderKey[] } {
  const send: ReminderKey[] = [];
  const skip: ReminderKey[] = [];
  const reached = milestones(input.leadDays).filter(
    (lead) => input.today >= addDaysIso(input.dueDate, -lead),
  );
  if (reached.length === 0) return { send, skip };
  const closest = Math.min(...reached);
  for (const lead of reached) {
    for (const userId of input.owners) {
      const key: ReminderKey = { lead, tier: 'owner', userId };
      if (input.decided.has(reminderKey(key))) continue;
      (lead === closest ? send : skip).push(key);
    }
  }
  if (closest === 0)
    for (const userId of input.fallbacks) {
      const key: ReminderKey = { lead: 0, tier: 'fallback', userId };
      if (!input.decided.has(reminderKey(key))) send.push(key);
    }
  return { send, skip };
}
