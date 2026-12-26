/**
 * docs/compliance/SIGNOFF.md is generated from the seeded data. This test writes it on first run
 * and fails when the data and the document drift apart (update with `vitest run -u`).
 */
import { describe, expect, it } from 'vitest';
import {
  ENGINE_GAPS,
  STATUTORY_PACKS,
  STATUTORY_SEEDS,
  payrollBlockers,
  renderSignoff,
  statutoryBook,
} from '../index';

/** Research date of the seeded data; also the "as of" date of the blocker table. */
const AS_OF = '2026-12-25';

describe('sign-off list', () => {
  const book = statutoryBook();
  const doc = renderSignoff({ packs: STATUTORY_PACKS, seeds: STATUTORY_SEEDS, book, asOf: AS_OF });

  it('matches docs/compliance/SIGNOFF.md', async () => {
    await expect(doc).toMatchFileSnapshot('../../../../../docs/compliance/SIGNOFF.md');
  });

  it('lists every pack, every assumed value and every engine gap', () => {
    for (const p of STATUTORY_PACKS) expect(doc).toContain(`### \`${p.key}\``);
    for (const s of STATUTORY_SEEDS)
      for (const [field, p] of Object.entries(s.provenance))
        if (p.confidence === 'assumed' && !s.version.packKey.endsWith(':regime'))
          expect(doc).toContain(`\`${s.version.packKey}.${field}\``);
    for (const g of ENGINE_GAPS) expect(doc).toContain(g.gap);
  });

  it('blocker table: minimum_wage blocks every seeded state; nothing is verified', () => {
    const blockers = payrollBlockers(book, STATUTORY_PACKS, AS_OF);
    expect(Object.values(blockers['minimum_wage'] ?? {})).toEqual(Array(6).fill('no_rule'));
    for (const row of Object.values(blockers)) expect(Object.values(row)).not.toContain('verified');
  });
});
