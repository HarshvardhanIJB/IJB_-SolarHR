import type { LookupValue } from '@solarhr/rules';
import { addDays } from './dates';
import { PolicyShapeError } from './policy';

/*
 * The rules of a case of absence without notice, pure: when a run of absences is long enough, which
 * notice comes next and from what day, and when the case can be ended. Every number comes from the
 * `absence_policy` pack; nothing statutory is decided here.
 */

export type NoticeTemplate = 'first' | 'reminder' | 'final';
const TEMPLATES: readonly string[] = ['first', 'reminder', 'final'];

export interface NoticeStep {
  step: number;
  template: NoticeTemplate;
  replyDays: number;
}

/** The pack's notices table, keyed by notice number then `template` and `reply_days`. */
export function parseNoticePlan(table: LookupValue): NoticeStep[] {
  const byStep = new Map<string, Map<string, string>>();
  for (const row of table.rows) {
    const [key, attribute] = row.keys;
    if (!key || !attribute) continue;
    const entry = byStep.get(key) ?? new Map<string, string>();
    entry.set(attribute, row.value.trim());
    byStep.set(key, entry);
  }
  const steps: NoticeStep[] = [];
  for (let step = 1; step <= byStep.size; step += 1) {
    const entry = byStep.get(String(step));
    const template = entry?.get('template') ?? '';
    const days = entry?.get('reply_days') ?? '';
    if (!TEMPLATES.includes(template) || !/^\d{1,2}$/.test(days) || Number(days) < 1)
      throw new PolicyShapeError(String(step));
    steps.push({ step, template: template as NoticeTemplate, replyDays: Number(days) });
  }
  // The last notice, and only it, is the final one.
  if (
    steps.length === 0 ||
    steps.some((x, i) => (x.template === 'final') !== (i === steps.length - 1))
  )
    throw new PolicyShapeError('notices');
  return steps;
}

/** The product's own e-mail only queues a message: it never counts, and starts no reply clock. */
export const countsAsNotice = (channel: string): boolean =>
  channel === 'registered_post' || channel === 'by_hand';

/** The last letter is "final" only where the policy sends more than one. */
export const noticeHeading = (planned: number): 'Notice' | 'Final notice' =>
  planned > 1 ? 'Final notice' : 'Notice';

export const replyDueOn = (sentOn: string, replyDays: number): string => addDays(sentOn, replyDays);

export interface SentStep {
  step: number;
  /** Null until a dispatch that counts. */
  replyDueOn: string | null;
}

export interface NoticeProgress {
  /** The first step no counting dispatch has served; null when all are served. */
  next: NoticeStep | null;
  /** The next step's letter may be prepared now (not already, and the time to reply has passed). */
  canPrepare: boolean;
  /** The day after which the next step, or the decision, may follow. */
  waitUntil: string | null;
  /** Every notice was served and the last time to reply has passed. */
  complete: boolean;
  served: number;
}

export function noticeProgress(
  plan: readonly NoticeStep[],
  notices: readonly SentStep[],
  today: string,
): NoticeProgress {
  const due = new Map(notices.map((n) => [n.step, n.replyDueOn]));
  const next = plan.find((x) => !due.get(x.step)) ?? null;
  const served = plan.filter((x) => due.get(x.step)).length;
  const before = next ? next.step - 1 : plan.length;
  const waitUntil = before > 0 ? (due.get(before) ?? null) : null;
  const waited = waitUntil === null || today > waitUntil;
  return {
    next,
    canPrepare: !!next && !due.has(next.step) && waited,
    waitUntil: waited ? null : waitUntil,
    complete: !next && waited,
    served,
  };
}

export interface SpellDay {
  date: string;
  /**
   * `off`: a weekly off or holiday, which neither counts nor breaks a run. `unknown`: a working day
   * with no record, which a run of absences is never carried across.
   */
  mark: 'absent' | 'off' | 'other' | 'unknown';
  attended: boolean;
}

export interface CurrentSpell {
  absentFrom: string;
  /** The latest day before the run on which the person attended; null when none is on record. */
  lastAttendedOn: string | null;
  workingDays: number;
  /** The latest working day with a record: what the run of absences is said as of. */
  asOf: string;
  /** A day with no record that the run could not be carried back across. */
  unknownOn: string | null;
}

/** The run of absences the person is in now (`days` in date order, one per date), or null. */
export function currentSpell(days: readonly SpellDay[]): CurrentSpell | null {
  let absentFrom: string | null = null;
  let workingDays = 0;
  let unknownOn: string | null = null;
  let index = days.length - 1;
  // Days nothing is on record for yet do not end the run: it is read as of the last record.
  while (index >= 0 && (days[index]!.mark === 'unknown' || days[index]!.mark === 'off')) index -= 1;
  const asOf = days[index]?.date;
  for (; index >= 0; index -= 1) {
    const day = days[index]!;
    if (day.mark === 'off') continue;
    if (day.mark === 'unknown') unknownOn = day.date;
    if (day.mark === 'other' || day.mark === 'unknown') break;
    absentFrom = day.date;
    workingDays += 1;
  }
  if (!absentFrom || !asOf) return null;
  let lastAttendedOn: string | null = null;
  for (; index >= 0; index -= 1) {
    if (days[index]!.attended) {
      lastAttendedOn = days[index]!.date;
      break;
    }
  }
  return { absentFrom, lastAttendedOn, workingDays, asOf, unknownOn };
}

/** First day of the month a date falls in: a pay month. */
export const monthOf = (date: string): string => `${date.slice(0, 7)}-01`;
