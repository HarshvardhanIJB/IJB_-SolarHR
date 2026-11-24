import { describe, expect, it } from 'vitest';
import { COMMAND_TIERS, normalise, rankCommand, scoreCommand } from './command-score';

const score = (query: string, label: string, others: string[] = []) =>
  scoreCommand(query, { label, others });

describe('command palette matching', () => {
  it('normalises case, accents and spaces', () => {
    expect(normalise('  Ṕayroll   Ĝroups ')).toBe('payroll groups');
    expect(score('PAYROLL', 'Payroll')).toBe(COMMAND_TIERS.exact);
    expect(score('jose', 'José Rao')).toBe(COMMAND_TIERS.labelStarts);
  });

  it('never matches letters scattered over a name: "payroll" does not find a person called Chetan Iyer', () => {
    // The old scorer matched a loose subsequence over "People:person-<id>" and the name.
    for (const id of ['xpayrollx-0000', 'p-a-y-r-o-l-l', 'person-9f3a1c2e-pa7y-4r0l-8l11']) {
      expect(score('payroll', 'Chetan Iyer Demo-Close', [`WPQ006`, id])).toBe(0);
    }
    expect(score('payroll', 'Payal Rao')).toBe(0);
    expect(score('pyrl', 'Payroll')).toBe(0);
  });

  it('ranks exact > label starts > a word of the label starts > label contains > hint or keyword starts', () => {
    const order = [
      score('pay', 'Pay'),
      score('pay', 'Payroll'),
      score('pay', 'Run payroll'),
      score('ayr', 'Payroll'),
      score('pay', 'Money', ['payments']),
    ];
    expect(order).toEqual([
      COMMAND_TIERS.exact,
      COMMAND_TIERS.labelStarts,
      COMMAND_TIERS.labelWordStarts,
      COMMAND_TIERS.labelContains,
      COMMAND_TIERS.otherStarts,
    ]);
    expect([...order].sort((a, b) => b - a)).toEqual(order);
  });

  it('"pay" puts the page Payroll level with a person Payal Rao, and the given order decides', () => {
    expect(score('pay', 'Payroll')).toBe(score('pay', 'Payal Rao'));
    const page = rankCommand(score('pay', 'Payroll'), 0);
    const person = rankCommand(score('pay', 'Payal Rao'), 1);
    expect(page).toBeGreaterThan(person);
    expect(person).toBeGreaterThan(0);
    // A better tier beats an earlier position.
    expect(rankCommand(COMMAND_TIERS.exact, 50)).toBeGreaterThan(
      rankCommand(COMMAND_TIERS.labelStarts, 0),
    );
    expect(rankCommand(0, 0)).toBe(0);
  });

  it('finds a person by the start of an employee code kept in the hint or keywords', () => {
    expect(score('pos-00', 'Sameer Khan', ['Operations', 'POS-0005'])).toBe(
      COMMAND_TIERS.otherStarts,
    );
    expect(score('pos-0005', 'Sameer Khan', ['POS-0005'])).toBe(COMMAND_TIERS.otherStarts);
    expect(score('0005', 'Sameer Khan', ['POS-0005'])).toBe(COMMAND_TIERS.otherStarts);
    expect(score('pos-9', 'Sameer Khan', ['POS-0005'])).toBe(0);
  });

  it('needs every word of the query: "pay groups" finds "Pay groups" and not "Pay slips"', () => {
    expect(score('pay groups', 'Pay groups')).toBe(COMMAND_TIERS.exact);
    expect(score('pay gro', 'Pay groups')).toBe(COMMAND_TIERS.labelStarts);
    expect(score('groups pay', 'Pay groups')).toBe(COMMAND_TIERS.labelWordStarts);
    expect(score('pay groups', 'Pay slips')).toBe(0);
    expect(score('pay groups', 'Payroll', ['pay groups of the company'])).toBe(
      COMMAND_TIERS.otherStarts, // the weakest word decides
    );
  });

  it('an empty query matches everything at the same score', () => {
    expect(score('', 'Anything')).toBe(score('  ', 'Else'));
    expect(score('', 'Anything')).toBeGreaterThan(0);
  });
});
