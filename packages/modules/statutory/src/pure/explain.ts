import { parseMoneyText } from './money';

/*
 * The wage a contribution was worked out on is stored with the person's calculation sheet as an
 * explanation (formula steps with their values). The statutory files need those wages; the run's
 * read functions do not expose them as figures, so they are read back from the steps by the name of
 * the engine's own variable (`pf_wage`, `contribution_wage`, `eps_wage`, `esi_wage`: names fixed by the
 * engine's wiring, not by the rule packs). A wage that cannot be found is a problem for the
 * preparer, never a zero.
 */

export interface ExplainBlockLike {
  title: string;
  steps: { depth: number; text: string; value: string }[];
}

/** The value of the first step whose text is exactly `name`, in paise; null when absent or not money. */
export function stepMoney(blocks: readonly ExplainBlockLike[], name: string): bigint | null {
  for (const block of blocks)
    for (const step of block.steps)
      if (step.text === name) {
        const value = parseMoneyText(step.value);
        if (value !== null) return value;
      }
  return null;
}
