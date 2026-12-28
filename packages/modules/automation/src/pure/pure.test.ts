import { describe, expect, it } from 'vitest';
import {
  conditionsHold,
  definitionSchema,
  fillTemplate,
  latestSlot,
  localStamp,
  missedDays,
  missedSlots,
  needsApproval,
  placeholdersIn,
  spokenDate,
  type Definition,
} from './index';

const facts = {
  legalEntityId: 'e1',
  departmentId: 'd1',
  locationId: null,
  gradeId: 'g1',
  employmentType: 'permanent',
};

const notify = {
  kind: 'notify' as const,
  to: { type: 'manager' as const },
  title: 't',
  message: 'm',
};

describe('schedule slots', () => {
  it('takes today’s slot once its time has passed, and yesterday’s before', () => {
    const daily = { every: 'day' as const, time: '09:00' };
    expect(latestSlot(daily, '2027-01-04T09:00')).toBe('2027-01-04T09:00');
    expect(latestSlot(daily, '2027-01-04T08:59')).toBe('2027-01-03T09:00');
  });

  it('takes the latest weekday, a week back before its time on the day', () => {
    // 4 January 2027 is a Monday.
    const monday = { every: 'week' as const, time: '09:00', weekday: 1 };
    expect(latestSlot(monday, '2027-01-07T12:00')).toBe('2027-01-04T09:00');
    expect(latestSlot(monday, '2027-01-04T08:00')).toBe('2026-12-28T09:00');
  });

  it('takes this month’s day, or last month’s, across a year end', () => {
    const fifth = { every: 'month' as const, time: '09:00', dayOfMonth: 5 };
    expect(latestSlot(fifth, '2027-01-20T12:00')).toBe('2027-01-05T09:00');
    expect(latestSlot(fifth, '2027-01-04T12:00')).toBe('2026-12-05T09:00');
  });

  it('reads the time in the organisation’s zone, just after local midnight too', () => {
    expect(localStamp(new Date('2027-01-03T18:45:00Z'), 'Asia/Kolkata')).toBe('2027-01-04T00:15');
  });
});

describe('rules', () => {
  it('holds only when every condition does; a missing fact is in no list', () => {
    const inD1 = { field: 'departmentId' as const, op: 'in' as const, values: ['d1'] };
    const atSite = { field: 'locationId' as const, op: 'in' as const, values: ['l1'] };
    expect(conditionsHold([], facts)).toBe(true);
    expect(conditionsHold([inD1], facts)).toBe(true);
    expect(conditionsHold([inD1, atSite], facts)).toBe(false);
    expect(conditionsHold([{ ...atSite, op: 'not_in' }], facts)).toBe(true);
  });

  it('needs a second person exactly when it sets a field or calls a webhook', () => {
    const rule = (actions: Definition['actions']): Definition => ({
      trigger: { key: 'person.joined' },
      conditions: [],
      actions,
      hourlyCap: 10,
    });
    expect(needsApproval(rule([notify]))).toBe(false);
    expect(
      needsApproval(
        rule([notify, { kind: 'set_field', field: 'help.case.priority', value: 'high' }]),
      ),
    ).toBe(true);
    expect(
      needsApproval(
        rule([
          { kind: 'webhook', endpointId: '00000000-0000-4000-8000-000000000001', include: [] },
        ]),
      ),
    ).toBe(true);
  });

  it('has no expressions: a condition on an unknown fact or a free action is refused', () => {
    const base = { trigger: { key: 'person.joined' }, actions: [notify], hourlyCap: 10 };
    expect(
      definitionSchema.safeParse({
        ...base,
        conditions: [{ field: 'salary', op: 'in', values: ['1'] }],
      }).success,
    ).toBe(false);
    expect(
      definitionSchema.safeParse({ ...base, conditions: [], actions: [{ kind: 'script' }] })
        .success,
    ).toBe(false);
  });

  it('fills only the named variables', () => {
    expect(placeholdersIn('{{personName}} on {{ date }}')).toEqual(['personName', 'date']);
    expect(fillTemplate('{{personName}} on {{date}}', { personName: 'Asha' })).toBe('Asha on ');
  });
});

describe('what passed while a rule was not checked', () => {
  const monday = { every: 'week' as const, time: '09:00', weekday: 1 };

  it('counts the slots before the latest one', () => {
    expect(missedSlots(monday, '2027-01-04T23:00', '2027-01-27T10:00')).toEqual({
      from: '2027-01-11',
      to: '2027-01-18',
      count: 2,
    });
    expect(missedSlots(monday, '2027-01-04T23:00', '2027-01-11T10:00')).toBeNull();
  });

  it('names the days whose firings can no longer be found', () => {
    expect(missedDays(0, '2027-01-04', '2027-01-05')).toBeNull();
    expect(missedDays(0, '2027-01-04', '2027-01-07')).toEqual({
      from: '2027-01-05',
      to: '2027-01-06',
    });
    expect(missedDays(7, '2027-01-04', '2027-01-12')).toBeNull();
  });
});

describe('a date in a notification', () => {
  it('has no run of four digits, which the guard would read as a code', () => {
    expect(spokenDate('2027-09-30')).toBe('30 Sep ’27');
    expect(spokenDate('2027-01-05')).not.toMatch(/\d{4}/);
    expect(spokenDate('')).toBe('');
  });
});
