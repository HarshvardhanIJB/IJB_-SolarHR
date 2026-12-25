import { describe, expect, it } from 'vitest';
import { stillOpenNote } from './overtime-note';

describe('the note when open overtime keeps the switch off', () => {
  it('names each thing to finish, with its period and how many lines', () => {
    expect(
      stillOpenNote([
        { kind: 'undecided', from: '2026-11-26', to: '2026-12-25', count: 2 },
        { kind: 'unpaid', from: '2026-10-26', to: '2026-11-25', count: 1 },
      ]),
    ).toBe(
      'overtime stays on until this is finished: ' +
        'approve or reject 2 overtime lines of 2026-11-26 to 2026-12-25; ' +
        'close 2026-10-26 to 2026-11-25 and lock its pay run (1 overtime line approved, not paid)',
    );
  });
});
