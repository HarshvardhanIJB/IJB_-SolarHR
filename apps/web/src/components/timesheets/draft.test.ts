import { describe, expect, it } from 'vitest';
import type { WeekView } from './hooks';
import { toDraft, toInput } from './draft';

describe('the week as the grid holds it', () => {
  it('shows sent hours and hours never sent of one line in one cell, and sends them whole', () => {
    const line = { date: '2026-08-27', projectCode: 'SITE-ALPHA', taskId: null, note: 'Survey' };
    const week = {
      entries: [
        { ...line, minutes: 60, leftOut: false },
        { ...line, minutes: 30, note: null, leftOut: true },
      ],
      breaks: [],
    } as unknown as WeekView;
    expect(toInput(toDraft(week))?.entries).toEqual([{ ...line, minutes: 90 }]);
  });

  it('shows both notes where the two say different things, so saving it back keeps both', () => {
    const line = { date: '2026-08-27', projectCode: 'SITE-ALPHA', taskId: null };
    const week = {
      entries: [
        { ...line, minutes: 60, note: 'Survey', leftOut: false },
        { ...line, minutes: 30, note: 'Extra hour on the roof', leftOut: true },
      ],
      breaks: [],
    } as unknown as WeekView;
    expect(toInput(toDraft(week))?.entries).toEqual([
      { ...line, minutes: 90, note: 'Survey; Extra hour on the roof' },
    ]);
  });
});
