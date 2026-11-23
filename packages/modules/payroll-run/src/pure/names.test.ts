import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LAW_WORDS, NEUTRAL_LINE_WORDS, lawWords, taxLineWords } from './names';

/*
 * Every line of a tax sheet has words. The keys come from the tax calculator's own source (the lines it
 * adds), so a line added there fails here until it has words in names.ts; an unknown key is never
 * shown humanised.
 */
const here = import.meta.dirname;
const taxDir = join(here, '../../../../payroll/src/tax');
const read = (file: string) => readFileSync(join(taxDir, file), 'utf8');

function emittedKeys(): string[] {
  const keys = new Set<string>();
  for (const m of read('annual.ts').matchAll(/lines\.add\(\s*'([^']+)'/g)) keys.add(m[1]!);
  for (const m of read('calculator.ts').matchAll(/\bline\(\s*'([^']+)'/g)) keys.add(m[1]!);
  return [...keys].sort();
}

function deductionHeads(): string[] {
  const source = readFileSync(
    join(here, '../../../../rules/src/packs/income-tax-salary.ts'),
    'utf8',
  );
  const block = /DEDUCTION_HEADS = \[([^\]]+)\]/.exec(source)?.[1] ?? '';
  return [...block.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]!);
}

describe('words for a tax sheet', () => {
  it('finds the keys the calculator emits (so this test cannot pass by finding none)', () => {
    const keys = emittedKeys();
    expect(keys.length).toBeGreaterThan(25);
    expect(keys).toEqual(
      expect.arrayContaining([
        'salary.gross',
        'tax.total',
        'tds.this_period',
        'deduction.standard',
      ]),
    );
    expect(deductionHeads().length).toBeGreaterThan(5);
  });

  it('every key the calculator can emit has words, and none reads as a machine label', () => {
    const without = emittedKeys().filter(
      (key) => taxLineWords(key, `tax.sheet.${key}`) === NEUTRAL_LINE_WORDS,
    );
    expect(without).toEqual([]);
    for (const key of emittedKeys()) {
      const words = taxLineWords(key, `tax.sheet.${key}`);
      expect(words, key).not.toMatch(/[._]/);
      expect(words, key).toMatch(/^[A-Z]/);
    }
  });

  it('has words for the lines whose label key differs from their key', () => {
    expect(taxLineWords('exempt.hra.2', 'tax.sheet.exempt.hra')).toBe(
      'House rent allowance exempt from tax',
    );
    expect(taxLineWords('perquisite.club', 'tax.sheet.perquisite')).toBe('Perquisite');
    for (const head of deductionHeads()) {
      const words = taxLineWords(`deduction.${head}`, `tax.sheet.deduction.${head}`);
      expect(words, head).not.toBe(NEUTRAL_LINE_WORDS);
    }
  });

  it('shows an unknown key as neutral words, never as a humanised key', () => {
    const words = taxLineWords(
      'salary.current.mystery_item',
      'tax.sheet.salary.current.mystery_item',
    );
    expect(words).toBe(NEUTRAL_LINE_WORDS);
    expect(words).not.toMatch(/mystery/i);
  });

  it('names the law in words', () => {
    expect(lawWords('it_act_2025')).toBe('Income-tax Act, 2025');
    expect(lawWords('it_act_1961')).toBe('Income-tax Act, 1961');
    expect(lawWords('it_act_2099')).not.toMatch(/it_act/);
    expect(Object.keys(LAW_WORDS)).toEqual(['it_act_1961', 'it_act_2025']);
  });
});
