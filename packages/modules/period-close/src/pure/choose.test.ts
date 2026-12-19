import { describe, expect, it } from 'vitest';
import {
  chooseDefaultPeriod,
  daysWithoutShift,
  emptyOvertimeReason,
  namesCompany,
  type ChoosablePeriod,
} from './index';

const p = (
  id: string,
  entity: string,
  from: string,
  over: Partial<ChoosablePeriod> = {},
): ChoosablePeriod => ({
  id,
  legalEntityId: entity,
  from,
  to: from,
  status: 'open',
  ended: true,
  ...over,
});

describe('the period a screen opens on', () => {
  const periods = [
    p('a-new', 'A', '2026-10-26'),
    p('b-new', 'B', '2026-10-26'),
    p('a-old', 'A', '2026-09-26'),
  ];

  it('is the newest period that ended and is not closed', () => {
    expect(chooseDefaultPeriod(periods, ['A'])!.id).toBe('a-new');
    expect(
      chooseDefaultPeriod([
        p('x', 'A', '2026-10-26', { status: 'closed' }),
        p('y', 'A', '2026-09-26', { status: 'verification' }),
      ])!.id,
    ).toBe('y');
  });

  it('is not a period nobody started that is older than one already closed', () => {
    const closed = p('closed', 'A', '2026-09-26', { status: 'closed' });
    const older = p('older', 'A', '2026-07-26');
    expect(chooseDefaultPeriod([closed, older], ['A'])!.id).toBe('closed');
    // Work somebody started, or reopened, still waits however old it is.
    for (const status of ['verification', 'ready', 'reopened'])
      expect(chooseDefaultPeriod([closed, { ...older, status }], ['A'])!.id).toBe('older');
    // Another company's close says nothing about this one.
    expect(chooseDefaultPeriod([{ ...closed, legalEntityId: 'B' }, older], ['A'])!.id).toBe(
      'older',
    );
  });

  it('prefers the legal entity the viewer works in when two have a period of the same dates', () => {
    expect(chooseDefaultPeriod(periods, ['B', 'A'])!.id).toBe('b-new');
    expect(chooseDefaultPeriod(periods, ['A', 'B'])!.id).toBe('a-new');
    // The order of the list, or of the ids, never decides.
    expect(chooseDefaultPeriod([...periods].reverse(), ['B'])!.id).toBe('b-new');
  });

  it('falls back to other entities only when the viewer’s own have nothing to offer', () => {
    const only = [p('a', 'A', '2026-10-26', { ended: false }), p('b', 'B', '2026-09-26')];
    // Their own company has a period that has not ended: nothing to offer yet, so the other's ended one.
    expect(chooseDefaultPeriod(only, ['A'])!.id).toBe('b');
    // With an ended period of their own, that one wins even though the other company's is newer.
    expect(
      chooseDefaultPeriod([p('a', 'A', '2026-08-26'), p('b', 'B', '2026-09-26')], ['A'])!.id,
    ).toBe('a');
    expect(chooseDefaultPeriod([p('b', 'B', '2026-09-26')], ['A'])!.id).toBe('b');
    expect(chooseDefaultPeriod([], ['A'])).toBeUndefined();
  });
});

describe('saying whose period is shown', () => {
  const own = p('a', 'A', '2026-09-26');
  const other = p('b', 'B', '2026-09-26');

  it('names the company when more than one is listed, or when it is not the viewer’s own', () => {
    expect(namesCompany([own, other], own, ['A'])).toBe(true);
    expect(namesCompany([other], other, ['A'])).toBe(true);
    expect(namesCompany([own], own, ['A'])).toBe(false);
    expect(namesCompany([own], own)).toBe(false);
  });
});

describe('why a period shows no overtime', () => {
  const of = (computed: boolean, closed: boolean, canCompute: boolean) =>
    emptyOvertimeReason({ computed, closed, canCompute });

  it('never tells the reader of a closed period to work it out', () => {
    expect(of(false, true, true)).toBe('closedNotComputed');
    expect(of(false, true, false)).toBe('closedNotComputed');
    expect(of(false, false, true)).toBe('notComputed');
    expect(of(false, false, false)).toBe('notComputedOthers');
    expect(of(true, true, true)).toBe('computedNothing');
  });
});

describe('days without a shift', () => {
  it('lists working days that have none, in date order, and not weekly offs or days with a shift', () => {
    expect(
      daysWithoutShift([
        { date: '2026-10-03', dayType: 'working', noShift: true },
        { date: '2026-10-01', dayType: 'working', noShift: true },
        { date: '2026-10-02', dayType: 'working', noShift: false },
        { date: '2026-10-04', dayType: 'weekly_off', noShift: true },
        { date: '2026-10-05', dayType: 'holiday', noShift: true },
      ]),
    ).toEqual(['2026-10-01', '2026-10-03']);
  });
});
