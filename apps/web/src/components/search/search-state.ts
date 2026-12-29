/*
 * The rules of the palette search that the screen and the server share, with no React and no server
 * code in them.
 */

/** A word shorter than this is not searched: single letters would match nearly everything. */
export const MIN_WORD = 2;
/** Matches per group. */
export const SEARCH_LIMIT = 5;

/** The words of the typed text that are searched for: lower case, two characters or more, five at most. */
export function searchWords(typed: string): string[] {
  return typed
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length >= MIN_WORD)
    .slice(0, 5);
}

/** Whether every word is in the text a result was matched on (lower case). */
export function holds(matched: string, words: readonly string[]): boolean {
  return words.every((word) => matched.includes(word));
}

/** The approvals waiting whose title holds the words, one per request. */
export function matchWaiting<T extends { requestId: string; title: string }>(
  waiting: readonly T[],
  words: readonly string[],
): T[] {
  if (words.length === 0) return [];
  const found = new Map(
    waiting
      .filter((item) => holds(item.title.toLowerCase(), words))
      .map((item) => [item.requestId, item]),
  );
  return [...found.values()].slice(0, SEARCH_LIMIT);
}

export type SearchStatus = 'idle' | 'loading' | 'error';

/**
 * What the palette says beside its results. `behind`: the typing has moved on from the text asked
 * for. A failure is never shown as an answer with nothing in it.
 */
export function searchStatus(input: {
  wanted: boolean;
  behind: boolean;
  fetching: boolean;
  failed: boolean;
}): SearchStatus {
  if (!input.wanted) return 'idle';
  if (input.behind || input.fetching) return 'loading';
  return input.failed ? 'error' : 'idle';
}
