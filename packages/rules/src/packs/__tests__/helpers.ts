/** Test helpers: evaluate seeded formula / components fields through the engine. */
import type { RuleBook } from '../../book';
import { compileComponents, evaluateComponents } from '../../formula/components';
import { compileFormula, evaluateFormula, type InputValue } from '../../formula/formula';
import type { Scope } from '../../model';
import { formatValue, type Value } from '../../values';

export const IN: Scope = { country: 'IN' };
export const st = (state: string): Scope => ({ country: 'IN', state });

function spec(book: RuleBook, pack: string, field: string) {
  const s = book.pack(pack).fields.find((f) => f.name === field);
  if (!s) throw new Error(`${pack}.${field} missing`);
  return s;
}

/** Evaluate a components field; returns component name → display value (₹ / number / bool). */
export function runComponents(
  book: RuleBook,
  pack: string,
  field: string,
  date: string,
  scope: Scope,
  variables: Record<string, InputValue>,
): Record<string, string> {
  const s = spec(book, pack, field);
  if (s.kind !== 'components') throw new Error('not components');
  const session = book.session();
  const defs = session.resolve(pack, { date, scope }).components(field).components;
  const compiled = compileComponents(defs, book.formulaEnv(s.variables));
  const result = evaluateComponents(compiled, {
    date,
    variables,
    rules: session.rules({ date, scope }),
  });
  return Object.fromEntries([...result.values].map(([k, v]) => [k, show(v)]));
}

/** Evaluate a formula field; returns the display value. */
export function runFormula(
  book: RuleBook,
  pack: string,
  field: string,
  date: string,
  scope: Scope,
  variables: Record<string, InputValue>,
): string {
  const s = spec(book, pack, field);
  if (s.kind !== 'formula') throw new Error('not formula');
  const session = book.session();
  const source = session.resolve(pack, { date, scope }).formula(field).source;
  const compiled = compileFormula(source, book.formulaEnv(s.variables), { result: s.result });
  return show(
    evaluateFormula(compiled, { date, variables, rules: session.rules({ date, scope }) }).value,
  );
}

const show = (v: Value) => formatValue(v);

/** Rupees → paise bigint for inputs. */
export const rs = (rupees: number): bigint => BigInt(rupees) * 100n;
