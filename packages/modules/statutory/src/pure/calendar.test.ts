import { describe, expect, it } from 'vitest';
import {
  financialYear,
  milestones,
  obligationsFor,
  reminderKey,
  reminderPlan,
  statusOf,
  type DueLookup,
} from './calendar';
import {
  addDaysIso,
  addMonths,
  dayLabel,
  inr,
  monthBounds,
  monthLabel,
  parseMoneyText,
  toDays,
  toRupees,
} from './money';

// A pretend rule book: the 15th of the next month for PF and ESI, the last day for PT, June and December for LWF.
const due: DueLookup = ({ pack, entry, periodFrom, stateCode }) => {
  const month = Number(periodFrom.slice(5, 7));
  const next = addMonths(periodFrom, 1);
  if (pack === 'statutory_calendar')
    return { date: `${next.slice(0, 8)}15`, versionId: 'v-central' };
  if (pack === 'professional_tax' && stateCode === 'MH')
    return { date: monthBounds(periodFrom).to, versionId: 'v-pt' };
  if (pack === 'lwf' && stateCode === 'MH')
    return [6, 12].includes(month) ? { date: `${next.slice(0, 8)}15`, versionId: 'v-lwf' } : null;
  if (pack === 'tds_calendar' && entry === 'deposit')
    return { date: `${next.slice(0, 8)}07`, versionId: 'v-tds' };
  return null;
};
const reg = (
  kind: string,
  stateCode: string | null = null,
  effectiveFrom = '2024-01-01',
  effectiveTo: string | null = null,
) => ({
  kind,
  stateCode,
  effectiveFrom,
  effectiveTo,
});

describe('which obligations an entity has', () => {
  it('comes from its registrations and the dates the packs give, in due order', () => {
    const items = obligationsFor({
      registrations: [reg('pf'), reg('esi'), reg('pt', 'MH'), reg('lwf', 'MH'), reg('tan')],
      due,
      fromMonth: '2026-04-01',
      months: 12,
    });
    const aug = items.filter((i) => i.periodFrom === '2026-08-01');
    expect(aug.map((i) => [i.kind, i.dueDate])).toEqual([
      ['pt', '2026-08-31'],
      ['tds_deposit', '2026-09-07'],
      ['esi', '2026-09-15'],
      ['pf', '2026-09-15'],
    ]);
    expect(items.filter((i) => i.kind === 'lwf').map((i) => i.periodFrom)).toEqual([
      '2026-06-01',
      '2026-12-01',
    ]);
    expect(items.filter((i) => i.kind === 'tds_quarterly')).toEqual([]);
  });

  it('has nothing for a registration that is not in force that month', () => {
    const items = obligationsFor({
      registrations: [reg('pf', null, '2026-06-01', '2026-08-31')],
      due,
      fromMonth: '2026-04-01',
      months: 8,
    });
    expect(items.map((i) => i.periodFrom)).toEqual(['2026-06-01', '2026-07-01', '2026-08-01']);
    expect(obligationsFor({ registrations: [], due, fromMonth: '2026-04-01', months: 12 })).toEqual(
      [],
    );
  });

  it('is empty for a state with no due-date rule, which the caller reports as a gap', () => {
    expect(
      obligationsFor({ registrations: [reg('pt', 'KA')], due, fromMonth: '2026-04-01', months: 3 }),
    ).toEqual([]);
  });
});

describe('status', () => {
  const base = { kind: 'pf' as const, dueDate: '2026-09-15', dueSoonDays: 7 };
  it('follows the organisation’s date', () => {
    const none = { filed: false, paid: false };
    expect(statusOf({ ...base, today: '2026-08-30', confirmed: none })).toBe('upcoming');
    expect(statusOf({ ...base, today: '2026-09-08', confirmed: none })).toBe('due_soon');
    expect(statusOf({ ...base, today: '2026-09-15', confirmed: none })).toBe('due_soon');
    expect(statusOf({ ...base, today: '2026-09-16', confirmed: none })).toBe('overdue');
  });
  it('is filed or paid only when a second person confirmed it', () => {
    expect(
      statusOf({ ...base, today: '2026-09-10', confirmed: { filed: true, paid: false } }),
    ).toBe('filed');
    expect(
      statusOf({ ...base, today: '2026-09-20', confirmed: { filed: true, paid: false } }),
    ).toBe('overdue');
    expect(statusOf({ ...base, today: '2026-09-20', confirmed: { filed: true, paid: true } })).toBe(
      'paid',
    );
    expect(
      statusOf({
        ...base,
        kind: 'tds_quarterly',
        today: '2026-09-20',
        confirmed: { filed: true, paid: false },
      }),
    ).toBe('filed');
    expect(
      statusOf({
        ...base,
        kind: 'pt',
        today: '2026-09-10',
        confirmed: { filed: false, paid: true },
      }),
    ).toBe('paid');
  });
  it('finds the financial year of a date, whatever the hour', () => {
    expect(financialYear('2027-03-31')).toEqual({ from: '2026-04-01', label: '2026-27' });
    expect(financialYear('2026-04-01')).toEqual({ from: '2026-04-01', label: '2026-27' });
  });
});

describe('reminders', () => {
  const plan = (today: string, decided: string[] = [], owners = ['u1', 'u2'], fallbacks = ['f1']) =>
    reminderPlan({
      today,
      dueDate: '2026-10-15',
      leadDays: [7, 3, 1],
      owners,
      fallbacks,
      decided: new Set(decided),
    });
  const keys = (list: { lead: number; tier: 'owner' | 'fallback'; userId: string }[]) =>
    list.map(reminderKey);

  it('has the lead days and the due date as milestones', () => {
    expect(milestones([1, 7, 3, 3, 0, -2])).toEqual([7, 3, 1, 0]);
  });
  it('sends nothing before the first lead day', () => {
    expect(plan('2026-10-07')).toEqual({ send: [], skip: [] });
  });
  it('sends each owner once on each lead day', () => {
    expect(keys(plan('2026-10-08').send)).toEqual(['7:owner:u1', '7:owner:u2']);
    expect(plan('2026-10-08', ['7:owner:u1', '7:owner:u2'])).toEqual({ send: [], skip: [] });
    expect(keys(plan('2026-10-12', ['7:owner:u1', '7:owner:u2']).send)).toEqual([
      '3:owner:u1',
      '3:owner:u2',
    ]);
  });
  it('after a long sleep sends the closest lead day and skips the missed ones', () => {
    const p = plan('2026-10-14');
    expect(keys(p.send)).toEqual(['1:owner:u1', '1:owner:u2']);
    expect(keys(p.skip)).toEqual(['7:owner:u1', '7:owner:u2', '3:owner:u1', '3:owner:u2']);
  });
  it('tells the fallback once the due date is reached, and never twice', () => {
    expect(keys(plan('2026-10-15', ['7:owner:u1']).send)).toContain('0:fallback:f1');
    expect(keys(plan('2026-10-20').send)).toEqual(['0:owner:u1', '0:owner:u2', '0:fallback:f1']);
    expect(
      plan('2026-10-20', [
        '0:owner:u1',
        '0:owner:u2',
        '0:fallback:f1',
        '7:owner:u1',
        '7:owner:u2',
        '3:owner:u1',
        '3:owner:u2',
        '1:owner:u1',
        '1:owner:u2',
      ]).send,
    ).toEqual([]);
  });
});

describe('dates and money text', () => {
  it('never takes a date from an instant', () => {
    expect(addDaysIso('2026-09-30', 1)).toBe('2026-10-01');
    expect(addMonths('2026-12-01', 1)).toBe('2027-01-01');
    expect(dayLabel('2026-09-05')).toBe('5 Sept 2026');
    expect(monthLabel('2026-09-01')).toBe('September 2026');
    expect(monthBounds('2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
  it('formats and reads rupees with Indian grouping', () => {
    expect(inr(12345678n)).toBe('1,23,456.78');
    expect(inr(-5n)).toBe('-0.05');
    expect(parseMoneyText('₹43,766.00')).toBe(4376600n);
    expect(parseMoneyText('-₹14,676.50')).toBe(-1467650n);
    expect(parseMoneyText('50%')).toBeNull();
  });
  it('rounds only by the rule it is given', () => {
    expect(toRupees(1050n, 'refuse')).toBeNull();
    expect(toRupees(1050n, 'nearest')).toBe(11n);
    expect(toRupees(1049n, 'nearest')).toBe(10n);
    expect(toRupees(1001n, 'up')).toBe(11n);
    expect(toRupees(1099n, 'down')).toBe(10n);
    expect(toDays('25.5', 'refuse')).toBeNull();
    expect(toDays('25.5', 'nearest')).toBe(26);
    expect(toDays('25.4', 'nearest')).toBe(25);
    expect(toDays('30', 'refuse')).toBe(30);
  });
});
