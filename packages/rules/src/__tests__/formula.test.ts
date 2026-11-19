import { describe, expect, it } from 'vitest';
import {
  FormulaError,
  FormulaEvalError,
  RuleBook,
  RulesError,
  checkComponents,
  checkFormula,
  compileComponents,
  compileFormula,
  evaluateComponents,
  evaluateFormula,
  formatExplain,
  formatValue,
  parseFormula,
  rational,
  ruleAccess,
  type CompileOptions,
  type ComponentDefinition,
  type FormulaDiagnostic,
  type InputValue,
} from '../index';
import { ALL_PACKS, ALL_VERSIONS, IN } from '../fixtures/invented';

const book = RuleBook.create({ packs: ALL_PACKS, versions: ALL_VERSIONS });
const VARS = {
  basic: 'money',
  days: 'number',
  grade: 'text',
  joined: 'date',
  flag: 'boolean',
  mode: 'text',
} as const;
const env = book.formulaEnv(VARS);
const INPUTS: Record<string, InputValue> = {
  basic: 5_000_000n, // ₹50,000
  days: 26,
  grade: 'G1',
  joined: '2026-02-10',
  flag: true,
  mode: 'up',
};

function run(
  source: string,
  inputs: Record<string, InputValue> = INPUTS,
  date = '2026-04-15',
  options: CompileOptions = {},
) {
  const compiled = compileFormula(source, env, options);
  return evaluateFormula(compiled, {
    date,
    variables: inputs,
    rules: ruleAccess(book, { date, scope: IN }),
  });
}
const show = (source: string, inputs?: Record<string, InputValue>) =>
  formatValue(run(source, inputs).value);

function diagnostics(source: string, options: CompileOptions = {}): FormulaDiagnostic[] {
  const result = checkFormula(source, env, options);
  return result.ok ? [] : result.diagnostics;
}
const first = (source: string, options?: CompileOptions) => {
  const d = diagnostics(source, options)[0];
  return d ? [d.code, d.line, d.column] : ['valid'];
};

function runtimeError(source: string, inputs: Record<string, InputValue> = INPUTS, date?: string) {
  try {
    run(source, inputs, date);
  } catch (error) {
    if (error instanceof FormulaEvalError) return [error.code, error.line, error.column];
    if (error instanceof RulesError) return [error.code];
    throw error;
  }
  return ['no error'];
}

describe('every formula construct', () => {
  it.each([
    // arithmetic and exactness
    ['1 + 2 * 3', '7'],
    ['(1 + 2) * 3', '9'],
    ['10 / 4', '2.5'],
    ['7 - 10', '-3'],
    ['-(2 + 3)', '-5'],
    ['--4', '4'],
    ['1 / 3 * 3', '1'],
    ['0.1 + 0.2 == 0.3', 'true'],
    ['12%', '12%'],
    ['8.33% * 3', '0.2499'],
    // money and amounts
    ['₹100.50 + ₹0.50', '₹101.00'],
    ['₹1000 - ₹2500', '-₹1,500.00'],
    ['basic * 12%', '₹6,000.00'],
    ['basic / 3', '≈₹16,666.6667'],
    ['basic / ₹1000', '50'],
    ['-basic', '-₹50,000.00'],
    ['rupees(1.5)', '₹1.50'],
    // comparisons
    ['basic > ₹49999.99', 'true'],
    ['basic >= ₹50000', 'true'],
    ['basic < ₹50000', 'false'],
    ['basic <= basic * 1', 'true'],
    ['basic == ₹50000', 'true'],
    ['basic != ₹50000', 'false'],
    ['days == 26', 'true'],
    ['grade == "G1"', 'true'],
    ['grade != "G2"', 'true'],
    ['joined < date("2026-03-01")', 'true'],
    ['flag == true', 'true'],
    // boolean logic, short-circuit
    ['true and false', 'false'],
    ['true or false', 'true'],
    ['not flag', 'false'],
    ['not (days > 30) and flag', 'true'],
    ['false and 1 / 0 > 0', 'false'],
    ['true or 1 / 0 > 0', 'true'],
    // conditionals (only the chosen branch is evaluated)
    ['if(days > 20, ₹100, ₹0)', '₹100.00'],
    ['if(days > 30, 1 / 0, 2)', '2'],
    ['if(flag, basic, basic * 50%)', '₹50,000.00'],
    // membership
    ['grade in ["G1", "G2"]', 'true'],
    ['days in [1, 2]', 'false'],
    ['basic in [₹50000]', 'true'],
    ['grade in []', 'false'],
    // min / max / clamp / abs
    ['min(₹5, ₹3, ₹4)', '₹3.00'],
    ['max(1, 2.5, 2)', '2.5'],
    ['min(basic, basic * 50%)', '₹25,000.00'],
    ['clamp(basic, ₹10000, ₹15000)', '₹15,000.00'],
    ['clamp(5, 1, 10)', '5'],
    ['clamp(-5, 1, 10)', '1'],
    ['abs(-3)', '3'],
    ['abs(-₹5)', '₹5.00'],
    // explicit rounding
    ['round_rupee(₹10.50 * 1)', '₹11.00'],
    ['round_rupee(₹10.49 * 1)', '₹10.00'],
    ['round_rupee(-₹10.50 * 1)', '-₹11.00'],
    ['round_up_rupee(₹10.01 * 1)', '₹11.00'],
    ['round_up_rupee(-₹10.50 * 1)', '-₹10.00'],
    ['round_down_rupee(₹10.99 * 1)', '₹10.00'],
    ['round_paise(₹1 / 3)', '₹0.33'],
    ['round_paise(₹2 / 3)', '₹0.67'],
    ['round_paise(₹1 * 0.5%)', '₹0.01'],
    ['round_to(₹1234 * 1, ₹10, "nearest")', '₹1,230.00'],
    ['round_to(₹1235 * 1, ₹10, "nearest")', '₹1,240.00'],
    ['round_to(₹1234 * 1, ₹10, "up")', '₹1,240.00'],
    ['round_to(₹1239 * 1, ₹10, "down")', '₹1,230.00'],
    ['round_to(basic + ₹0.01, ₹100, mode)', '₹50,100.00'],
    ['floor(-1.5)', '-2'],
    ['ceil(1.2)', '2'],
    ['round(2.345, 2)', '2.35'],
    ['round(-2.5, 0)', '-3'],
    ['floor(days / 7)', '3'],
    // dates
    ['year(joined)', '2026'],
    ['month(joined)', '2'],
    ['day(joined)', '10'],
    ['days_in_month(joined)', '28'],
    ['days_between(joined, date("2026-04-15"))', '64'],
    // rule lookups from inside a formula
    ['demo_fund.wage_ceiling', '₹16,500.00'],
    ['demo_fund.employee_rate', '11.5%'],
    ['demo_attendance.grace_minutes', '9'],
    ['slab(demo_prof_tax.monthly, basic)', '₹210.00'],
    ['slab(demo_incentive.tiers, basic * 100)', '₹1,07,250.00'],
    ['lookup(demo_expense.hotel_per_night, grade, "X")', '₹3,100.00'],
    ['lookup(demo_approval.limit, "manager")', '₹25,000.00'],
  ])('%s = %s', (source, expected) => {
    expect(show(source)).toBe(expected);
  });

  it('allows whitespace and newlines', () => {
    expect(show('round_rupee(\n  basic\t*  10%\n)')).toBe('₹5,000.00');
  });

  it('uses the evaluation date for month overrides', () => {
    const feb = run('slab(demo_prof_tax.monthly, basic)', INPUTS, '2026-02-15');
    expect(formatValue(feb.value)).toBe('₹310.00');
  });
});

describe('explain output', () => {
  it('shows every step with the rule version used', () => {
    const result = run('round_rupee(basic * demo_fund.employee_rate)');
    expect(formatExplain(result.steps)).toEqual([
      'round_rupee(basic * demo_fund.employee_rate) = ₹5,750.00',
      '  basic * demo_fund.employee_rate = ₹5,750.00',
      '    basic = ₹50,000.00',
      '    demo_fund.employee_rate = 11.5%  [demo_fund.employee_rate @ demo_fund.2026]',
    ]);
    expect(result.versionIds).toEqual(['demo_fund.2026']);
  });

  it('records the branch taken and skips the other', () => {
    const result = run('if(days > 20, ₹100, 1 / 0 * ₹1)');
    expect(formatExplain(result.steps)).toEqual([
      'if(days > 20, ₹100, 1 / 0 * ₹1) = ₹100.00  (then)',
      '  days > 20 = true',
      '    days = 26',
    ]);
  });

  it('can be switched off', () => {
    const compiled = compileFormula('basic * 2', env);
    expect(
      evaluateFormula(compiled, { date: '2026-04-15', variables: INPUTS, explain: false }).steps,
    ).toEqual([]);
  });
});

describe('static validation with positions', () => {
  it.each([
    ['1 +', 'SYNTAX', 1, 4],
    ['', 'SYNTAX', 1, 1],
    ['and', 'SYNTAX', 1, 1],
    ['foo + 1', 'UNKNOWN_REFERENCE', 1, 1],
    ['1 + foo', 'UNKNOWN_REFERENCE', 1, 5],
    ['1 +\n  foo', 'UNKNOWN_REFERENCE', 2, 3],
    ['Basic', 'UNKNOWN_REFERENCE', 1, 1],
    ['nope.x', 'UNKNOWN_PACK', 1, 1],
    ['demo_fund.nope', 'UNKNOWN_FIELD', 1, 1],
    ['demo_fund.wage_ceiling.x', 'SYNTAX', 1, 23],
    ['demo_calendar.due', 'TYPE_MISMATCH', 1, 1],
    ['demo_leave.monthly_accrual', 'TYPE_MISMATCH', 1, 1],
    ['demo_prof_tax.monthly', 'TYPE_MISMATCH', 1, 1],
    ['nofn(1)', 'UNKNOWN_FUNCTION', 1, 1],
    ['round', 'SYNTAX', 1, 1],
    ['₹1 + 1', 'TYPE_MISMATCH', 1, 1],
    ['basic * basic', 'TYPE_MISMATCH', 1, 1],
    ['1 / basic', 'TYPE_MISMATCH', 1, 1],
    ['"a" < "b"', 'TYPE_MISMATCH', 1, 1],
    ['flag + 1', 'TYPE_MISMATCH', 1, 1],
    ['not 1', 'TYPE_MISMATCH', 1, 5],
    ['if(1, 2, 3)', 'TYPE_MISMATCH', 1, 4],
    ['if(flag, 1, ₹1)', 'TYPE_MISMATCH', 1, 13],
    ['if(true, 1)', 'ARGUMENT_COUNT', 1, 1],
    ['min(1)', 'ARGUMENT_COUNT', 1, 1],
    ['round(₹1, 2)', 'TYPE_MISMATCH', 1, 7],
    ['floor(basic)', 'TYPE_MISMATCH', 1, 7],
    ['round_rupee(5)', 'TYPE_MISMATCH', 1, 13],
    ['grade in [1]', 'TYPE_MISMATCH', 1, 11],
    ['flag in [true]', 'TYPE_MISMATCH', 1, 1],
    ['basic = 1', 'SYNTAX', 1, 7],
    ['basic && flag', 'SYNTAX', 1, 7],
    ['1 < 2 < 3', 'SYNTAX', 1, 7],
    ['"abc', 'UNTERMINATED_STRING', 1, 1],
    ["'abc'", 'SYNTAX', 1, 1],
    ['1.2.3', 'INVALID_NUMBER', 1, 1],
    ['12abc', 'INVALID_NUMBER', 1, 1],
    ['₹1.234', 'INVALID_NUMBER', 1, 1],
    ['₹', 'INVALID_NUMBER', 1, 1],
    ['5 %', 'SYNTAX', 1, 3],
    ['slab(basic, 1)', 'TYPE_MISMATCH', 1, 6],
    ['slab(demo_prof_tax.monthly, 5)', 'TYPE_MISMATCH', 1, 29],
    ['slab(demo_expense.hotel_per_night, basic)', 'TYPE_MISMATCH', 1, 6],
    ['lookup(demo_expense.hotel_per_night, "G1")', 'ARGUMENT_COUNT', 1, 1],
    ['lookup(demo_expense.hotel_per_night, grade, 1)', 'TYPE_MISMATCH', 1, 45],
    ['round_to(basic * 1, ₹10, "sideways")', 'INVALID_ARGUMENT', 1, 26],
    ['round_to(basic * 1, 10, "up")', 'TYPE_MISMATCH', 1, 21],
    ['date("2026-02-30")', 'INVALID_ARGUMENT', 1, 6],
    ['(1 + 2', 'SYNTAX', 1, 7],
    ['min(1, 2', 'SYNTAX', 1, 9],
    ['1 2', 'SYNTAX', 1, 3],
  ])('%j → %s at %i:%i', (source, code, line, column) => {
    expect(first(source)).toEqual([code, line, column]);
  });

  it('reports every independent problem', () => {
    expect(diagnostics('foo + bar * baz').map((d) => [d.code, d.params.name])).toEqual([
      ['UNKNOWN_REFERENCE', 'foo'],
      ['UNKNOWN_REFERENCE', 'bar'],
      ['UNKNOWN_REFERENCE', 'baz'],
    ]);
  });

  it('requires explicit rounding to produce money', () => {
    expect(first('basic * 12%', { result: 'money' })).toEqual(['RESULT_TYPE', 1, 1]);
    expect(diagnostics('basic * 12%', { result: 'money' })[0]?.message).toMatch(/round_rupee/);
    expect(first('basic / 2', { result: 'money' })).toEqual(['RESULT_TYPE', 1, 1]);
    expect(first('round_rupee(basic * 12%)', { result: 'money' })).toEqual(['valid']);
    expect(first('basic * 12%', { result: 'amount' })).toEqual(['valid']);
    expect(first('days', { result: 'money' })).toEqual(['RESULT_TYPE', 1, 1]);
    expect(first('basic', { result: 'boolean' })).toEqual(['RESULT_TYPE', 1, 1]);
  });

  it('lists references for dependency tracking', () => {
    const c = compileFormula(
      'round_rupee(basic * demo_fund.employee_rate) + slab(demo_prof_tax.monthly, basic)',
      env,
    );
    expect([...c.references.variables]).toEqual(['basic']);
    expect([...c.references.rules].sort()).toEqual([
      'demo_fund.employee_rate',
      'demo_prof_tax.monthly',
    ]);
  });

  it('throws FormulaError with all diagnostics from compileFormula', () => {
    expect(() => compileFormula('foo +', env)).toThrow(FormulaError);
    try {
      compileFormula('foo + bar', env);
    } catch (error) {
      expect((error as FormulaError).diagnostics).toHaveLength(2);
      expect((error as FormulaError).code).toBe('FORMULA_INVALID');
    }
  });
});

describe('runtime errors are positioned', () => {
  it.each([
    ['basic + basic / (days - 26)', 'DIVISION_BY_ZERO', 1, 9],
    ['clamp(days, 10, 1)', 'INVALID_ARGUMENT', 1, 1],
    ['round(1, 13)', 'INVALID_ARGUMENT', 1, 1],
    ['round(1, 0.5)', 'INVALID_ARGUMENT', 1, 1],
    ['round_to(basic * 1, ₹0, "up")', 'INVALID_ARGUMENT', 1, 1],
    ['lookup(demo_approval.limit, grade)', 'NO_LOOKUP_MATCH', 1, 1],
  ])('%s → %s', (source, code, line, column) => {
    expect(runtimeError(source)).toEqual([code, line, column]);
  });

  it('validates a rounding mode that comes from data', () => {
    expect(runtimeError('round_to(basic * 1, ₹10, mode)', { ...INPUTS, mode: 'sideways' })).toEqual(
      ['INVALID_ARGUMENT', 1, 1],
    );
  });

  it('reports a missing rule at the reference', () => {
    expect(runtimeError('days + demo_attendance.grace_minutes', INPUTS, '2026-06-15')).toEqual([
      'NO_RULE',
      1,
      8,
    ]);
    const compiled = compileFormula('demo_fund.wage_ceiling', env);
    expect(() => evaluateFormula(compiled, { date: '2026-04-15' })).toThrow(
      expect.objectContaining({ code: 'NO_RULE' }),
    );
  });

  it('checks inputs: no floats, money is bigint paise, values must be present', () => {
    expect(runtimeError('days * 2', { ...INPUTS, days: 1.5 })).toEqual(['VARIABLE_TYPE']);
    expect(runtimeError('basic * 2', { ...INPUTS, basic: 5000 })).toEqual(['VARIABLE_TYPE']);
    expect(runtimeError('year(joined)', { ...INPUTS, joined: '2026-02-30' })).toEqual([
      'VARIABLE_TYPE',
    ]);
    expect(runtimeError('flag', { ...INPUTS, flag: 'yes' })).toEqual(['VARIABLE_TYPE']);
    const missing = { ...INPUTS };
    delete missing.days;
    expect(runtimeError('days * 2', missing)).toEqual(['VARIABLE_MISSING']);
    expect(show('days * 2', { ...INPUTS, days: '1.5' })).toBe('3');
    expect(show('days * 2', { ...INPUTS, days: rational(1n, 3n) })).toBe('≈0.666667');
    expect(show('days * 2', { ...INPUTS, days: 7n })).toBe('14');
    expect(show('basic', new Map(Object.entries(INPUTS)) as never)).toBe('₹50,000.00');
  });
});

describe('hostile inputs', () => {
  it.each([
    'constructor',
    '__proto__',
    'toString',
    'valueOf()',
    'hasOwnProperty("basic")',
    'globalThis',
    'this',
    'process.exit(1)',
    'require("fs")',
    'eval("1")',
    'Function("return process")()',
    'constructor.constructor("return process")()',
    'demo_fund.__proto__',
    'demo_fund.constructor',
    '__proto__.polluted',
    '1; process.exit()',
    '`basic`',
    '${basic}',
    'basic\u0000',
    '‮basic',
    'ｂasic',
    'basic​',
    'import("fs")',
    'new Date()',
    '[1, 2]',
    'basic.toString()',
  ])('%j is rejected statically and never executed', (source) => {
    const result = checkFormula(source, env);
    expect(result.ok).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('ignores inherited and __proto__ keys in variables and environments', () => {
    const polluted = JSON.parse('{"__proto__": {"polluted": 1}, "days": 3}') as Record<
      string,
      InputValue
    >;
    const c = compileFormula('days', { variables: { days: 'number' } });
    expect(formatValue(evaluateFormula(c, { date: '2026-01-01', variables: polluted }).value)).toBe(
      '3',
    );
    expect(checkFormula('constructor', { variables: {} }).ok).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(() => parseFormula(42 as unknown as string)).not.toThrow();
    expect(parseFormula(42 as unknown as string).ok).toBe(false);
  });

  it('rejects huge literals and overflowing results', () => {
    expect(first(`${'9'.repeat(31)}`)).toEqual(['INVALID_NUMBER', 1, 1]);
    expect(first(`0.${'1'.repeat(13)}`)).toEqual(['INVALID_NUMBER', 1, 1]);
    expect(first(`₹${'9'.repeat(18)}`)).toEqual(['INVALID_NUMBER', 1, 1]);
    expect(first('₹99999999999999999')).toEqual(['INVALID_NUMBER', 1, 1]); // > signed 64-bit paise
    const big = '9'.repeat(30);
    expect(runtimeError(`${big} * ${big} * ${big}`)).toEqual(['NUMBER_TOO_LARGE', 1, 1]);
    expect(runtimeError('₹90000000000000000 + ₹90000000000000000')).toEqual([
      'MONEY_OUT_OF_RANGE',
      1,
      1,
    ]);
    expect(runtimeError('round_paise(₹90000000000000000 * 2)')).toEqual([
      'MONEY_OUT_OF_RANGE',
      1,
      1,
    ]);
  });

  it('limits depth without overflowing the stack', () => {
    const nest = (open: string, close: string, n: number) => `${open.repeat(n)}1${close.repeat(n)}`;
    expect(first(nest('(', ')', 65))[0]).toBe('TOO_DEEP');
    expect(first(nest('(', ')', 60))).toEqual(['valid']);
    expect(first(nest('abs(', ')', 65))[0]).toBe('TOO_DEEP');
    expect(first(`${'-'.repeat(65)}1`)[0]).toBe('TOO_DEEP');
    expect(first(`${'not '.repeat(65)}true`)[0]).toBe('TOO_DEEP');
    expect(first(Array(66).fill('1').join(' + '))[0]).toBe('TOO_DEEP');
    expect(first(Array(60).fill('1').join(' + '))).toEqual(['valid']);
    // Far deeper than the JS stack could take recursively, with the length limit lifted.
    const huge = { limits: { maxLength: 1_000_000 } };
    expect(first(nest('(', ')', 200_000), huge)[0]).toBe('TOO_DEEP');
    expect(first(`${'-'.repeat(200_000)}1`, huge)[0]).toBe('TOO_DEEP');
  });

  it('limits length, list size and work', () => {
    expect(first(`1${' + 1'.repeat(1500)}`)[0]).toBe('TOO_LONG');
    expect(first(`days in [${Array(101).fill('1').join(', ')}]`)[0]).toBe('TOO_MANY_ITEMS');
    expect(first(`max(${Array(101).fill('1').join(', ')})`)[0]).toBe('TOO_MANY_ITEMS');
    const c = compileFormula(Array(12).fill('1').join(' + '), env, { limits: { maxSteps: 10 } });
    expect(() => evaluateFormula(c, { date: '2026-01-01' })).toThrow(
      expect.objectContaining({ code: 'STEP_LIMIT' }),
    );
  });
});

describe('components: dependency order and cycles', () => {
  const vars = { variables: { ctc: 'money' as const }, packs: book.packs() };
  const comps = (defs: Array<[string, string, string?]>): ComponentDefinition[] =>
    defs.map(([name, formula, eligibility]) => ({
      name,
      formula,
      ...(eligibility ? { eligibility } : {}),
    }));

  it('orders dependencies first, otherwise by definition order', () => {
    // Each step takes the first not-yet-placed component (in definition order) whose
    // dependencies are all placed.
    const compiled = compileComponents(
      comps([
        ['gross', 'a + b'],
        ['a', 'round_rupee(ctc * 40%)'],
        ['z', '₹1'],
        ['b', 'round_rupee(a * 50%)'],
      ]),
      vars,
    );
    expect(compiled.order).toEqual(['a', 'z', 'b', 'gross']);
    const result = evaluateComponents(compiled, {
      date: '2026-01-01',
      variables: { ctc: 10_000_000n },
    });
    expect(formatValue(result.values.get('gross') as never)).toBe('₹60,000.00');
  });

  it.each([
    [
      [
        ['a', 'b + ₹1'],
        ['b', 'a + ₹1'],
      ],
      'a → b → a',
    ],
    [[['a', 'a + ₹1']], 'a → a'],
    [
      [
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'a'],
        ['d', '₹1'],
      ],
      'a → b → c → a',
    ],
    [
      [
        ['a', '₹1', 'b > ₹0'],
        ['b', 'a'],
      ],
      'a → b → a',
    ],
  ] as Array<[Array<[string, string, string?]>, string]>)('detects cycle %#', (defs, cycle) => {
    const result = checkComponents(comps(defs), vars);
    expect(result.ok).toBe(false);
    const d = result.ok ? undefined : result.diagnostics[0];
    expect(d?.code).toBe('CYCLE');
    expect(d?.params.cycle).toBe(cycle);
    // Reported on the component whose reference closes the loop.
    expect(d?.component).toBe(cycle.split(' → ').at(-2));
  });

  it('positions the cycle on the offending reference', () => {
    const result = checkComponents(
      comps([
        ['a', 'b'],
        ['b', '₹1 +\n a'],
      ]),
      vars,
    );
    expect(
      result.ok
        ? []
        : result.diagnostics.map((d) => [d.code, d.component, d.part, d.line, d.column]),
    ).toEqual([['CYCLE', 'b', 'formula', 2, 2]]);
  });

  it('rejects duplicates, clashes with variables, bad formulas and too many components', () => {
    const codes = (defs: Array<[string, string, string?]>, limits = {}) => {
      const r = checkComponents(comps(defs), vars, { limits });
      return r.ok ? [] : r.diagnostics.map((d) => [d.code, d.component, d.part]);
    };
    expect(
      codes([
        ['a', '₹1'],
        ['a', '₹2'],
      ]),
    ).toEqual([['DUPLICATE_NAME', 'a', 'formula']]);
    expect(codes([['ctc', '₹1']])).toEqual([['NAME_CONFLICT', 'ctc', 'formula']]);
    expect(codes([['a', 'ctc * 10%']])).toEqual([['RESULT_TYPE', 'a', 'formula']]);
    expect(codes([['a', '₹1', 'ctc']])).toEqual([['RESULT_TYPE', 'a', 'eligibility']]);
    expect(
      codes(
        [
          ['a', '₹1'],
          ['b', '₹1'],
          ['c', '₹1'],
        ],
        { maxComponents: 2 },
      )[0]?.[0],
    ).toBe('TOO_MANY_COMPONENTS');
  });

  it('zeroes ineligible components and explains why', () => {
    const compiled = compileComponents(
      [
        { name: 'bonus', formula: 'round_rupee(ctc * 10%)', eligibility: 'ctc > ₹50000' },
        { name: 'eligible_flag', formula: 'bonus > ₹0', result: 'boolean' },
        { name: 'ratio', formula: 'bonus / ctc', result: 'number' },
      ],
      vars,
    );
    const low = evaluateComponents(compiled, {
      date: '2026-01-01',
      variables: { ctc: 4_000_000n },
    });
    expect(low.explain.map((e) => [e.name, e.eligible, formatValue(e.value)])).toEqual([
      ['bonus', false, '₹0.00'],
      ['eligible_flag', true, 'false'],
      ['ratio', true, '0'],
    ]);
    expect(formatExplain(low.explain[0]?.eligibilitySteps ?? [])).toEqual([
      'ctc > ₹50000 = false',
      '  ctc = ₹40,000.00',
    ]);
    const high = evaluateComponents(compiled, {
      date: '2026-01-01',
      variables: { ctc: 6_000_000n },
    });
    expect(formatValue(high.values.get('bonus') as never)).toBe('₹6,000.00');
    expect(formatValue(high.values.get('ratio') as never)).toBe('0.1');
  });
});

describe('determinism (seeded property test)', () => {
  function prng(seed: number) {
    let a = seed >>> 0;
    return (n: number) => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
  }
  const NUMVARS = ['x', 'y', 'z'];
  const MONEYVARS = ['m1', 'm2'];
  function genNum(r: (n: number) => number, depth: number): string {
    if (depth === 0 || r(4) === 0) {
      return r(3) === 0
        ? (NUMVARS[r(3)] as string)
        : r(2)
          ? String(r(1000))
          : `${r(100)}.${r(100)}`;
    }
    const a = () => genNum(r, depth - 1);
    switch (r(9)) {
      case 0:
        return `(${a()} + ${a()})`;
      case 1:
        return `(${a()} - ${a()})`;
      case 2:
        return `(${a()} * ${a()})`;
      case 3:
        return `(${a()} / (abs(${a()}) + 1))`;
      case 4:
        return `min(${a()}, ${a()})`;
      case 5:
        return `max(${a()}, ${a()}, ${a()})`;
      case 6:
        return `if(${a()} > ${a()}, ${a()}, ${a()})`;
      case 7:
        return `round(${a()}, ${r(4)})`;
      default:
        return `floor(${a()})`;
    }
  }
  function genMoney(r: (n: number) => number, depth: number): string {
    if (depth === 0 || r(4) === 0)
      return r(2)
        ? (MONEYVARS[r(2)] as string)
        : `₹${r(100000)}.${String(r(100)).padStart(2, '0')}`;
    const m = () => genMoney(r, depth - 1);
    const n = () => genNum(r, depth - 1);
    switch (r(6)) {
      case 0:
        return `round_rupee(${m()} * ${n()})`;
      case 1:
        return `round_paise(${m()} / (abs(${n()}) + 1))`;
      case 2:
        return `(${m()} + ${m()})`;
      case 3:
        return `max(${m()}, ${m()})`;
      case 4:
        return `if(${n()} >= ${n()}, ${m()}, ${m()})`;
      default:
        return `round_down_rupee(clamp(${m()}, ₹0, ${m()} + ₹100000))`;
    }
  }
  const penv = {
    variables: { x: 'number', y: 'number', z: 'number', m1: 'money', m2: 'money' } as const,
  };

  const outcome = (
    source: string,
    variables: Record<string, InputValue> | Map<string, InputValue>,
  ) => {
    try {
      const r = evaluateFormula(compileFormula(source, penv, { result: 'money' }), {
        date: '2026-04-15',
        variables: variables as never,
      });
      return { value: r.value, explain: formatExplain(r.steps) };
    } catch (error) {
      if (error instanceof RulesError) return { error: error.code, message: error.message };
      throw error;
    }
  };

  it('gives identical results and explain for identical inputs (300 random formulas)', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const r = prng(seed);
      const source = genMoney(r, 4);
      const vars: Record<string, InputValue> = {
        x: String(r(10000) - 5000),
        y: `${r(100)}.${r(1000)}`,
        z: BigInt(r(50)),
        m1: BigInt(r(10_000_000)),
        m2: BigInt(r(10_000_000) - 2_000_000),
      };
      const reversed = new Map(Object.entries(vars).reverse());
      const a = outcome(source, vars);
      const b = outcome(source, reversed);
      const c = outcome(source, { ...vars });
      expect(b, source).toEqual(a);
      expect(c, source).toEqual(a);
      if ('value' in a) expect(a.value.t, source).toBe('money');
    }
  });

  it('is exact: (a + b) - b == a for random number expressions', () => {
    const vars = { x: '17.25', y: '-3', z: 11n, m1: 0n, m2: 0n };
    for (let seed = 1000; seed < 1150; seed++) {
      const r = prng(seed);
      const a = genNum(r, 3);
      const b = genNum(r, 3);
      const c = compileFormula(`((${a}) + (${b})) - (${b}) == (${a})`, penv);
      expect(
        formatValue(evaluateFormula(c, { date: '2026-01-01', variables: vars }).value),
        `${a} | ${b}`,
      ).toBe('true');
    }
  });
});
