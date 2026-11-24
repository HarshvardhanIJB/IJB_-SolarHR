/*
 * How the command palette decides what matches. cmdk's own scorer matches a query as a loose
 * subsequence over the item's value and keywords, so letters scattered over a name or an id could
 * make an unrelated item match ("payroll" found a person whose id happened to contain the letters).
 * This one never matches letters scattered over a string: every word of the query must start a
 * word of the label, or sit inside the label, or start a word of the hint or a keyword.
 */

/** Lower case, accents removed, whitespace collapsed. */
export function normalise(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** What an item offers to be matched against. */
export interface CommandMatchFields {
  label: string;
  /** The hint (department, code, path) and the item's keywords: weaker than the label. */
  others?: readonly string[];
}

/** The tiers, best first; 0 is no match. */
export const COMMAND_TIERS = {
  exact: 100,
  labelStarts: 90,
  labelWordStarts: 70,
  labelContains: 50,
  otherStarts: 30,
} as const;

const startsAWord = (text: string, token: string): boolean =>
  text.startsWith(token) || text.includes(` ${token}`) || text.includes(`-${token}`);

/**
 * Scores one item for a query: 0 when it does not match, else one of `COMMAND_TIERS`. Exact label,
 * then label starts with the query, then (for each word of the query, the weakest word decides) a
 * word of the label starts with it, the label contains it, a word of the hint or a keyword starts
 * with it. Items of the same tier score the same: the caller keeps them in the order it was given.
 */
export function scoreCommand(query: string, fields: CommandMatchFields): number {
  const q = normalise(query);
  if (q === '') return COMMAND_TIERS.otherStarts;
  const label = normalise(fields.label);
  if (label === q) return COMMAND_TIERS.exact;
  if (label.startsWith(q)) return COMMAND_TIERS.labelStarts;
  const others = (fields.others ?? []).map(normalise).filter((o) => o !== '');
  let weakest: number = COMMAND_TIERS.labelWordStarts;
  for (const token of q.split(' ')) {
    let best = 0;
    if (startsAWord(label, token)) best = COMMAND_TIERS.labelWordStarts;
    else if (label.includes(token)) best = COMMAND_TIERS.labelContains;
    else if (others.some((o) => startsAWord(o, token))) best = COMMAND_TIERS.otherStarts;
    if (best === 0) return 0;
    weakest = Math.min(weakest, best);
  }
  return weakest;
}

/** Room left under one tier for the position of an item in the order it was given. */
const POSITION_SPACE = 100_000;

/**
 * The number cmdk sorts by: the tier, then the item's position (earlier is higher), so equal tiers
 * keep the given order whatever order the list was in before.
 */
export function rankCommand(tier: number, position: number): number {
  if (tier <= 0) return 0;
  return tier * POSITION_SPACE + (POSITION_SPACE - 1 - Math.min(position, POSITION_SPACE - 2));
}
