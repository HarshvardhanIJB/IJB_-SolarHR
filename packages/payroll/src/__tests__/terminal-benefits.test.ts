/**
 * WP-37: a gratuity line in the `terminal_benefits` category is paid (gross rises) but adds nothing
 * to any wage base: PF, ESI, bonus, gratuity, overtime bases, Code wages and the remuneration
 * total are the same as without it, so PF, ESI and every statutory amount do not change. Frozen
 * invented book.
 */
import { describe, expect, it } from 'vitest';
import { computeEmployee } from '../index';
import { employee, rs } from './fixtures/employees';
import { frozenBook } from './fixtures/frozen-book';

const book = frozenBook();

describe('terminal_benefits in the engine', () => {
  it('pays the line and leaves every base, PF and ESI unchanged', () => {
    const input = employee('2026-08');
    const plain = computeEmployee(book, input);
    const withGratuity = computeEmployee(book, {
      ...input,
      oneOffEarnings: [
        { code: 'gratuity', amount: rs(115385), category: 'terminal_benefits', taxable: false },
      ],
    });
    expect(withGratuity.status).toBe('ok');
    expect(withGratuity.facts.wageBases).toEqual(plain.facts.wageBases);
    expect(withGratuity.totals.gross - plain.totals.gross).toBe(rs(115385));
    const line = withGratuity.lines.find((l) => l.code === 'oneoff.gratuity');
    expect(line?.wageBases).toEqual([]);
    const statutory = (r: typeof plain) =>
      r.lines
        .filter((l) => l.section === 'statutory' || l.section === 'employer')
        .map((l) => [l.code, l.amount]);
    expect(statutory(withGratuity)).toEqual(statutory(plain));
    // Professional tax is levied on the month's gross by the engine (not a wage base), so its basis
    // includes the line; here the slab is the top one either way (consultant question, SIGNOFF.md).
  });
});
