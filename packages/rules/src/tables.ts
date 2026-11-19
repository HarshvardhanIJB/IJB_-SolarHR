import { monthDate, parseDate, shiftMonth, type BusinessDate } from './dates';
import { RulesError } from './errors';
import type { CalendarValue, LookupValue, SlabsValue } from './model';
import { ZERO, add, cmp, mul, parseDecimal, rational, sub, type Rational } from './rational';
import { amount, num, percentToRational, scalarFromText, type Value } from './values';

/** The basis of a slab lookup in its own unit: paise for money slabs, plain number for counts. */
function boundOf(table: SlabsValue, text: string): Rational {
  return table.basis === 'money' ? rational(BigInt(text)) : parseDecimal(text, 18, 8);
}

function rowValue(row: SlabsValue['rows'][number], month: number): string {
  return row.monthOverrides?.find((o) => o.month === month)?.value ?? row.value;
}

/**
 * Evaluate a slab table.
 * - flat: rows cover (previous upTo, upTo]; the first row starts at minus infinity. Returns the
 *   matching row's value (money, or rate as a number), using a month override when present.
 * - progressive: each row's rate applies to the part of the basis inside (previous upTo, upTo],
 *   starting at 0; the sum is an exact amount (money basis) or number (count basis).
 * `month` (1–12) selects month overrides.
 */
export function evaluateSlabs(table: SlabsValue, basis: Rational, month: number): Value {
  if (table.mode === 'flat') {
    const row = table.rows.find((r) => r.upTo === null || cmp(basis, boundOf(table, r.upTo)) <= 0);
    if (!row) throw new RulesError('NO_SLAB', 'No slab covers this value.');
    return scalarFromText(table.result, rowValue(row, month));
  }
  let total = ZERO;
  let lower = ZERO;
  for (const row of table.rows) {
    if (cmp(basis, lower) <= 0) break;
    const upper = row.upTo === null ? basis : boundOf(table, row.upTo);
    const top = cmp(basis, upper) < 0 ? basis : upper;
    if (cmp(top, lower) > 0)
      total = add(total, mul(sub(top, lower), percentToRational(rowValue(row, month))));
    lower = upper;
  }
  return table.basis === 'money' ? amount(total) : num(total);
}

/** Exact-key lookup; falls back to the table default, otherwise throws NO_LOOKUP_MATCH. */
export function evaluateLookup(table: LookupValue, keys: readonly string[]): Value {
  if (keys.length !== table.dimensions.length) {
    throw new RulesError('INVALID_ARGUMENT', `Lookup needs ${table.dimensions.length} keys.`);
  }
  const row = table.rows.find((r) => r.keys.every((k, i) => k === keys[i]));
  const text = row?.value ?? table.default;
  if (text === undefined) {
    throw new RulesError('NO_LOOKUP_MATCH', 'No lookup row matches.', { keys: [...keys] });
  }
  return scalarFromText(table.result, text);
}

/**
 * Due date of a calendar entry for the period containing `periodDate`, or null when the entry
 * does not apply to that period month. The day is clamped to the target month's length.
 */
export function dueDate(
  calendar: CalendarValue,
  entryId: string,
  periodDate: BusinessDate,
): BusinessDate | null {
  const entry = calendar.entries.find((e) => e.id === entryId);
  if (!entry) throw new RulesError('UNKNOWN_FIELD', `Unknown calendar entry "${entryId}".`);
  const { year, month } = parseDate(periodDate);
  if (entry.months && !entry.months.includes(month)) return null;
  const override = entry.overrides?.find((o) => o.month === month);
  const target = shiftMonth(year, month, override?.monthOffset ?? entry.monthOffset);
  return monthDate(target.year, target.month, override?.day ?? entry.day);
}
