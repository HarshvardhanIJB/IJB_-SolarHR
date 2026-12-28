import { describe, expect, it } from 'vitest';
import { toDraft } from './draft';

describe('the cell of sent hours and hours never sent', () => {
  it('shows both notes, so saving it back keeps both', () => {
    const entry = { date: '2026-08-27', projectCode: 'A', taskId: null };
    const draft = toDraft({
      entries: [
        { ...entry, minutes: 60, note: 'Survey' },
        { ...entry, minutes: 30, note: 'Extra hour on the roof' },
      ],
      breaks: [],
    } as unknown as Parameters<typeof toDraft>[0]);
    expect(draft.lines[0]!.cells['2026-08-27']).toEqual({
      text: expect.any(String),
      note: 'Survey; Extra hour on the roof',
    });
  });
});
