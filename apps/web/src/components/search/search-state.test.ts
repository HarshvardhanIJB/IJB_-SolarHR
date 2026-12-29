import { describe, expect, it } from 'vitest';
import { holds, matchWaiting, searchStatus, searchWords } from './search-state';

describe('the words searched for', () => {
  it('drops single letters, so that "a e" searches for nothing', () => {
    expect(searchWords('a e')).toEqual([]);
    expect(searchWords(' q ')).toEqual([]);
    expect(searchWords('Asha K')).toEqual(['asha']);
    expect(searchWords('one two three four five six')).toHaveLength(5);
  });
});

describe('results kept while the next answer is on its way', () => {
  const matched = 'sameer demo-patil sameer.patil@demo.solarhr.test eng';

  it('stay while what they were matched on still holds the words, shown or not', () => {
    expect(holds(matched, searchWords('sameer.patil@demo'))).toBe(true);
    expect(holds(matched, searchWords('sameer eng'))).toBe(true);
  });

  it('go once it does not', () => {
    expect(holds(matched, searchWords('sameerx'))).toBe(false);
  });
});

describe('approvals waiting', () => {
  const waiting = [
    { requestId: '1', title: 'Leave, 2026-11-10 to 2026-11-11' },
    { requestId: '1', title: 'Leave, 2026-11-10 to 2026-11-11' },
    { requestId: '2', title: 'Expense claim EXP-1' },
  ];

  it('are matched on their title, one per request', () => {
    expect(matchWaiting(waiting, ['leave']).map((item) => item.requestId)).toEqual(['1']);
    expect(matchWaiting(waiting, ['claim', 'exp-1']).map((item) => item.requestId)).toEqual(['2']);
    expect(matchWaiting(waiting, [])).toEqual([]);
  });
});

describe('what the palette says', () => {
  const asked = { wanted: true, behind: false, fetching: false, failed: false };

  it('says a failed search failed, and is busy while it asks', () => {
    expect(searchStatus({ ...asked, failed: true })).toBe('error');
    expect(searchStatus({ ...asked, failed: true, fetching: true })).toBe('loading');
    expect(searchStatus({ ...asked, behind: true })).toBe('loading');
    expect(searchStatus(asked)).toBe('idle');
    expect(searchStatus({ ...asked, wanted: false, failed: true })).toBe('idle');
  });
});
