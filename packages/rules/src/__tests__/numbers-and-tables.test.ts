import { describe, expect, it } from 'vitest';
import {
  MAX_PAISE,
  RuleBook,
  RulesError,
  addDays,
  daysInclusive,
  dueDate,
  evaluateLookup,
  evaluateSlabs,
  formatValue,
  fromEpochDay,
  money,
  parseDecimal,
  rational,
  roundMoney,
  roundToInteger,
  toDecimal,
  toEpochDay,
  type CalendarValue,
  type LookupValue,
  type Rational,
  type SlabsValue,
  type Value,
} from '../index';
import {
  ALL_PACKS,
  ALL_VERSIONS,
  IN,
  calendarV1,
  expenseV1,
  incentiveV1,
  profTaxV1,
} from '../fixtures/invented';

const r = (n: bigint | number, d: bigint | number = 1n) => rational(BigInt(n), BigInt(d));
const show = (v: Value) => formatValue(v);

describe('exact numbers', () => {
  it('normalises and keeps rationals exact', () => {
    expect(r(6, -4)).toEqual({ n: -3n, d: 2n });
    expect(parseDecimal('8.33')).toEqual(r(833, 100));
    expect(parseDecimal('-0.75')).toEqual(r(-3, 4));
    expect(() => parseDecimal('1e5')).toThrow(RulesError);
    expect(() => parseDecimal('0.1.2')).toThrow(RulesError);
    expect(() => parseDecimal('12.')).toThrow(RulesError);
  });

  it.each([
    // value, nearest, up, down
    [r(1049, 100), 10n, 11n, 10n],
    [r(1050, 100), 11n, 11n, 10n],
    [r(1051, 100), 11n, 11n, 10n],
    [r(10), 10n, 10n, 10n],
    [r(-1049, 100), -10n, -10n, -11n],
    [r(-1050, 100), -11n, -10n, -11n],
    [r(-1051, 100), -11n, -10n, -11n],
    [r(1, 3), 0n, 1n, 0n],
    [r(2, 3), 1n, 1n, 0n],
  ] as Array<[Rational, bigint, bigint, bigint]>)('rounds %o', (value, nearest, up, down) => {
    expect(roundToInteger(value, 'nearest')).toBe(nearest);
    expect(roundToInteger(value, 'up')).toBe(up);
    expect(roundToInteger(value, 'down')).toBe(down);
  });

  it('rounds money to steps and guards the range', () => {
    expect(roundMoney(r(123456), 100n, 'nearest')).toBe(123500n);
    expect(roundMoney(r(123449), 100n, 'nearest')).toBe(123400n);
    expect(roundMoney(r(123401), 1000n, 'up')).toBe(124000n);
    expect(() => roundMoney(r(1), 0n, 'up')).toThrow(RulesError);
    expect(() => money(MAX_PAISE + 1n)).toThrow(/range/);
    expect(money(MAX_PAISE)).toEqual({ t: 'money', v: MAX_PAISE });
  });

  it('caps number size instead of growing without bound', () => {
    let x = r(10n ** 30n);
    expect(() => {
      for (let i = 0; i < 20; i++) x = rational(x.n * x.n);
    }).toThrow(expect.objectContaining({ code: 'NUMBER_TOO_LARGE' }));
    expect(() => rational(1n, 0n)).toThrow(expect.objectContaining({ code: 'DIVISION_BY_ZERO' }));
  });

  it('formats rupees with Indian grouping and marks inexact decimals', () => {
    expect(show(money(12345678n))).toBe('₹1,23,456.78');
    expect(show(money(-5n))).toBe('-₹0.05');
    expect(show(money(0n))).toBe('₹0.00');
    expect(show({ t: 'amount', v: r(1000, 3) })).toBe('≈₹3.3333');
    expect(show({ t: 'number', v: r(23, 200), pct: true })).toBe('11.5%');
    expect(show({ t: 'number', v: r(1, 3) })).toBe('≈0.333333');
    expect(toDecimal(r(5, 2), 0)).toEqual({ text: '3', exact: false });
  });
});

describe('business dates', () => {
  it('counts days without time zones', () => {
    expect(toEpochDay('1970-01-01')).toBe(0);
    expect(fromEpochDay(toEpochDay('2028-02-29'))).toBe('2028-02-29');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysInclusive('2026-01-01', '2026-12-31')).toBe(365);
    for (let d = toEpochDay('1999-12-25'); d < toEpochDay('2001-03-05'); d++)
      expect(toEpochDay(fromEpochDay(d))).toBe(d);
    for (const bad of [
      '2026-02-29',
      '2100-02-29',
      '2026-13-01',
      '2026-00-10',
      '26-01-01',
      '2026-01-01T00:00',
      '',
    ]) {
      expect(() => toEpochDay(bad)).toThrow(RulesError);
    }
  });
});

describe('slab tables', () => {
  const pt = profTaxV1.values['monthly'] as SlabsValue;
  const at = (paise: bigint, month = 4) => show(evaluateSlabs(pt, r(paise), month));

  it('matches (previous upTo, upTo] at each edge', () => {
    expect(at(-1n)).toBe('₹0.00');
    expect(at(0n)).toBe('₹0.00');
    expect(at(800000n)).toBe('₹0.00'); // exactly on the bound: still this row
    expect(at(800001n)).toBe('₹150.00'); // one paisa above
    expect(at(1100000n)).toBe('₹150.00');
    expect(at(1100001n)).toBe('₹210.00');
    expect(at(10n ** 15n)).toBe('₹210.00'); // open-ended last row
  });

  it('applies month overrides only in that month', () => {
    expect(at(2000000n, 1)).toBe('₹210.00');
    expect(at(2000000n, 2)).toBe('₹310.00');
    expect(at(2000000n, 3)).toBe('₹210.00');
    expect(at(1000000n, 2)).toBe('₹150.00'); // other rows unaffected
  });

  it('computes progressive tiers exactly', () => {
    const tiers = incentiveV1.values['tiers'] as SlabsValue;
    const inc = (rupees: number, month = 4) =>
      evaluateSlabs(tiers, r(BigInt(rupees) * 100n), month);
    expect(show(inc(100000))).toBe('₹0.00');
    expect(show(inc(100001))).toBe('₹0.015'); // 1 rupee at 1.5 % = 1.5 paise, unrounded
    expect(inc(500000)).toEqual({ t: 'amount', v: r(600000) }); // 4,00,000 × 1.5 % = ₹6,000
    expect(inc(600000)).toEqual({ t: 'amount', v: r(825000) }); // + 1,00,000 × 2.25 %
    expect(inc(600000, 3)).toEqual({ t: 'amount', v: r(900000) }); // March override 3 %
    expect(inc(0)).toEqual({ t: 'amount', v: r(0) });
  });

  it('rejects malformed tables', () => {
    const b = (rows: SlabsValue['rows'] | unknown[], extra: object = {}) =>
      RuleBook.create({
        packs: ALL_PACKS,
        versions: [{ ...profTaxV1, values: { monthly: { ...pt, rows, ...extra } as SlabsValue } }],
      });
    expect(() =>
      b([
        { upTo: '100', value: '0' },
        { upTo: '100', value: '1' },
      ]),
    ).toThrow(/increase/);
    expect(() =>
      b([
        { upTo: null, value: '0' },
        { upTo: '100', value: '1' },
      ]),
    ).toThrow(/open-ended/);
    expect(() => b([{ upTo: '1.5', value: '0' }])).toThrow(/paise/);
    expect(() =>
      b([{ upTo: null, value: '0', monthOverrides: [{ month: 13, value: '1' }] }]),
    ).toThrow(RulesError);
    expect(() => b([{ upTo: null, value: '0' }], { mode: 'progressive' })).toThrow(RulesError);
  });
});

describe('lookup tables', () => {
  const hotel = expenseV1.values['hotel_per_night'] as LookupValue;
  it('finds exact keys and uses the default', () => {
    expect(show(evaluateLookup(hotel, ['G1', 'X']))).toBe('₹3,100.00');
    expect(show(evaluateLookup(hotel, ['G2', 'X']))).toBe('₹5,200.00');
    expect(show(evaluateLookup(hotel, ['G2', 'Y']))).toBe('₹1,700.00');
    expect(() => evaluateLookup({ ...hotel, default: undefined } as never, ['G9', 'Z'])).toThrow(
      expect.objectContaining({ code: 'NO_LOOKUP_MATCH' }),
    );
    expect(() => evaluateLookup(hotel, ['G1'])).toThrow(
      expect.objectContaining({ code: 'INVALID_ARGUMENT' }),
    );
  });

  it('rejects duplicate keys and wrong key counts', () => {
    const b = (rows: unknown[]) =>
      RuleBook.create({
        packs: ALL_PACKS,
        versions: [
          { ...expenseV1, values: { hotel_per_night: { ...hotel, rows } as LookupValue } },
        ],
      });
    expect(() =>
      b([
        { keys: ['G1', 'X'], value: '1' },
        { keys: ['G1', 'X'], value: '2' },
      ]),
    ).toThrow(/Duplicate key/);
    expect(() => b([{ keys: ['G1'], value: '1' }])).toThrow(/Key count/);
  });

  it('serves approval limits by role through resolution', () => {
    const b = RuleBook.create({ packs: ALL_PACKS, versions: ALL_VERSIONS });
    const limits = b.resolve('demo_approval', { date: '2026-01-01', scope: IN }).lookup('limit');
    expect(evaluateLookup(limits, ['manager'])).toEqual({ t: 'money', v: 2500000n });
  });
});

describe('calendars of due dates', () => {
  const cal = calendarV1.values['due'] as CalendarValue;
  it('computes due dates with offsets, overrides, clamping and month filters', () => {
    expect(dueDate(cal, 'fund_payment', '2026-01-31')).toBe('2026-02-17');
    expect(dueDate(cal, 'fund_payment', '2026-12-01')).toBe('2027-01-17'); // crosses the year
    expect(dueDate(cal, 'tax_deposit', '2026-02-10')).toBe('2026-03-09');
    expect(dueDate(cal, 'tax_deposit', '2026-03-10')).toBe('2026-04-30'); // March override: last day
    expect(dueDate(cal, 'quarterly_return', '2026-06-30')).toBe('2026-07-31');
    expect(dueDate(cal, 'quarterly_return', '2026-07-31')).toBeNull();
    expect(dueDate(cal, 'quarterly_return', '2026-09-30')).toBe('2026-10-31');
    expect(dueDate(cal, 'quarterly_return', '2026-12-31')).toBe('2027-01-31');
    expect(dueDate(cal, 'quarterly_return', '2027-01-31')).toBeNull();
    expect(() => dueDate(cal, 'nope', '2026-01-01')).toThrow(RulesError);
  });
});
