import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { legalEntities, openingPayRecords } from '@solarhr/db';
import { ConflictError } from '@solarhr/core';
import type {
  CellValue,
  ImportContext,
  ImportSpec,
  ParsedRow,
  RowIssue,
} from '@solarhr/core/excel';
import { entitySpans, type OpeningMonth } from '@solarhr/module-payroll-run';
import { personCondition } from '@solarhr/module-people';
import { SPEC_KEY } from './constants';
import { currentYear } from './context';
import { openingPayPermissions as p } from './permissions';
import { PROBLEM_TEXT, entitiesIn, firstLockedMonths, monthName, monthProblem } from './rules';

/*
 * The Excel template of the months paid before this product: one row per person and pay month. The
 * spec is deliberately not registered with the kit's generic import screens (`defineImportSpec`):
 * its rows go in only through this module, on a second person's approval. Messages never carry an
 * amount.
 */

/** One accepted row, with whom and which legal entity it belongs to. */
export interface MonthRow {
  rowNumber: number;
  personId: string;
  legalEntityId: string;
  month: OpeningMonth;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

async function personKeys(ctx: ImportContext, by: 'code' | 'email') {
  const condition = await personCondition(ctx.s, p['opening_pay.prepare']);
  const result =
    by === 'email'
      ? await ctx.s.tx.execute<{ key: string; id: string }>(sql`
          select lower(people.work_email) as key, people.id from people
           where ${condition} and people.work_email is not null`)
      : await ctx.s.tx.execute<{ key: string; id: string }>(sql`
          select upper(ed.employee_code) as key, people.id
            from people
            join employments e on e.person_id = people.id
            join employment_details ed on ed.employment_id = e.id
           where ${condition} and ed.employee_code is not null`);
  return new Map(result.rows.map((row) => [row.key, row.id]));
}

async function entityCodes(ctx: ImportContext): Promise<ReadonlyMap<string, string>> {
  const rows = await ctx.s.tx
    .select({ id: legalEntities.id, code: legalEntities.code })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, ctx.s.actor.orgId));
  return new Map(rows.map((r) => [r.code.toUpperCase(), r.id]));
}

const money = (key: string, header: string, note: string, example: number) => ({
  key,
  header,
  type: 'money' as const,
  required: true,
  note: `${note} In rupees; 0 where there was none.`,
  example,
  validate: (value: CellValue) =>
    typeof value === 'bigint' && value < 0n ? 'An amount cannot be negative.' : undefined,
});

/**
 * The rows of a file that names real people and real months. Errors are added to `issues`; what is
 * returned is only complete when there are none.
 */
export async function monthRows(
  rows: readonly ParsedRow[],
  ctx: ImportContext,
): Promise<{ accepted: MonthRow[]; issues: RowIssue[] }> {
  const { s } = ctx;
  const issues: RowIssue[] = [];
  const add = (severity: RowIssue['severity'], row: number, column: string, message: string) =>
    issues.push({ severity, row, column, code: 'excel.row.custom', message });
  const year = await currentYear(s);
  if (!year.taxYear) {
    add('error', 0, 'month', 'No income-tax rules cover today, so no tax year can be named.');
    return { accepted: [], issues };
  }

  const named: { row: ParsedRow; personId: string }[] = [];
  for (const row of rows) {
    const gaveCode = text(row.values['employeeCode']) !== '';
    const gaveEmail = text(row.values['workEmail']) !== '';
    const code = row.refs['employeeCode'];
    const email = row.refs['workEmail'];
    if (!gaveCode && !gaveEmail)
      add(
        'error',
        row.rowNumber,
        'employeeCode',
        'Give the employee code or the work email of the person.',
      );
    else if (gaveCode && !code)
      add(
        'error',
        row.rowNumber,
        'employeeCode',
        'No person with this employee code in your scope.',
      );
    else if (gaveEmail && !email)
      add('error', row.rowNumber, 'workEmail', 'No person with this work email in your scope.');
    else if (code && email && code !== email)
      add(
        'error',
        row.rowNumber,
        'workEmail',
        'The employee code and the work email belong to different people.',
      );
    else named.push({ row, personId: (code ?? email)! });
  }
  const personIds = [...new Set(named.map((n) => n.personId))];
  const spans = await entitySpans(s, personIds);
  const locked = await firstLockedMonths(s, personIds, year.taxYear);

  const accepted: MonthRow[] = [];
  const seen = new Map<string, number>();
  for (const { row, personId } of named) {
    const v = row.values;
    const date = text(v['month']);
    if (!date) continue;
    const month = date.slice(0, 7);
    const mine = spans.get(personId) ?? [];
    const here = entitiesIn(mine, month);
    let entity = row.refs['legalEntity'];
    if (!entity) {
      if (text(v['legalEntity']) !== '') continue;
      if (here.length > 1) {
        add(
          'error',
          row.rowNumber,
          'legalEntity',
          'Two legal entities employed this person in this month: say which paid this row.',
        );
        continue;
      }
      entity = here[0];
    }
    const problem = entity
      ? monthProblem({
          month,
          legalEntityId: entity,
          currentMonth: year.month,
          taxYear: year.taxYear,
          spans: mine,
          firstLocked: locked.get(`${personId}:${entity}`),
        })
      : month >= year.month
        ? 'future'
        : month < year.taxYear.start.slice(0, 7)
          ? 'year'
          : 'notEmployed';
    if (problem || !entity) {
      add('error', row.rowNumber, 'month', PROBLEM_TEXT[problem ?? 'notEmployed']);
      continue;
    }
    const key = `${personId}:${entity}:${month}`;
    const first = seen.get(key);
    if (first !== undefined) {
      add('error', row.rowNumber, 'month', `This person and month are already in row ${first}.`);
      continue;
    }
    seen.set(key, row.rowNumber);
    const amount = (column: string) =>
      typeof v[column] === 'bigint' ? (v[column] as bigint) : null;
    const taxable = amount('taxablePay');
    const tds = amount('taxDeducted');
    const pt = amount('professionalTax');
    const basic = amount('basic');
    const hra = amount('hra');
    const gross = amount('gross');
    const bonus = amount('bonusWage');
    const days = typeof v['paidDays'] === 'number' ? v['paidDays'] : null;
    const regime = text(v['regime']).toLowerCase();
    if (
      taxable === null ||
      tds === null ||
      pt === null ||
      basic === null ||
      hra === null ||
      gross === null ||
      bonus === null ||
      days === null ||
      (regime !== 'new' && regime !== 'old') ||
      typeof v['esiCovered'] !== 'boolean'
    )
      continue;
    // Each amount is a part of the one it is compared with.
    if (tds > taxable)
      add('error', row.rowNumber, 'taxDeducted', 'Tax deducted is more than the taxable pay.');
    if (basic > taxable)
      add('error', row.rowNumber, 'basic', 'Basic salary is more than the taxable pay.');
    if (hra > taxable)
      add('error', row.rowNumber, 'hra', 'House rent allowance is more than the taxable pay.');
    if (pt > gross)
      add(
        'error',
        row.rowNumber,
        'professionalTax',
        'Professional tax is more than the gross pay.',
      );
    if (taxable > gross)
      add(
        'warning',
        row.rowNumber,
        'taxablePay',
        'Taxable pay is more than gross pay: check it, unless a perquisite value is included.',
      );
    accepted.push({
      rowNumber: row.rowNumber,
      personId,
      legalEntityId: entity,
      month: {
        month,
        taxableSalary: taxable,
        tds,
        professionalTax: pt,
        basicSalary: basic,
        hraReceived: hra,
        gross,
        bonusWage: bonus,
        paidDays: String(Math.round(days * 1000) / 1000),
        regime,
        esiCovered: v['esiCovered'],
      },
    });
  }
  return { accepted, issues };
}

/** Rules across the rows of one person: one regime, no gap, nothing already waiting. */
async function personRules(accepted: readonly MonthRow[], ctx: ImportContext): Promise<RowIssue[]> {
  const { s } = ctx;
  const issues: RowIssue[] = [];
  if (accepted.length === 0) return issues;
  const year = await currentYear(s);
  if (!year.taxYear) return issues;
  const add = (severity: RowIssue['severity'], row: number, column: string, message: string) =>
    issues.push({ severity, row, column, code: 'excel.row.custom', message });
  const personIds = [...new Set(accepted.map((r) => r.personId))];
  const spans = await entitySpans(s, personIds);
  const held = await s.tx
    .select({
      personId: openingPayRecords.personId,
      legalEntityId: openingPayRecords.legalEntityId,
      status: openingPayRecords.status,
    })
    .from(openingPayRecords)
    .where(
      and(
        eq(openingPayRecords.orgId, s.actor.orgId),
        eq(openingPayRecords.taxYear, year.taxYear.label),
        inArray(openingPayRecords.personId, personIds),
      ),
    );
  const groups = new Map<string, MonthRow[]>();
  for (const row of accepted) {
    const key = `${row.personId}:${row.legalEntityId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const rows of groups.values()) {
    rows.sort((a, b) => (a.month.month < b.month.month ? -1 : 1));
    const first = rows[0]!;
    const { personId, legalEntityId } = first;
    const mine = held.filter((h) => h.personId === personId && h.legalEntityId === legalEntityId);
    if (mine.some((h) => h.status === 'pending'))
      add(
        'error',
        first.rowNumber,
        'month',
        'Figures for this person are already waiting to be sent or approved: finish or drop that import first.',
      );
    else if (mine.some((h) => h.status === 'approved'))
      add(
        'warning',
        first.rowNumber,
        'month',
        'This replaces the figures approved earlier for this person: give every month again.',
      );
    const regimes = new Set(rows.map((r) => r.month.regime));
    if (regimes.size > 1)
      add(
        'error',
        first.rowNumber,
        'regime',
        'One tax regime applies to a whole tax year: the rows of this person name both.',
      );
    // Every month the entity employed them, up to the last one given.
    const given = new Set(rows.map((r) => r.month.month));
    const last = rows.at(-1)!.month.month;
    const employed = (spans.get(personId) ?? []).filter((x) => x.legalEntityId === legalEntityId);
    for (const month of monthsUpTo(year.taxYear.start.slice(0, 7), last)) {
      if (given.has(month) || !entitiesIn(employed, month).includes(legalEntityId)) continue;
      add(
        'error',
        first.rowNumber,
        'month',
        `${monthName(month)} is missing for this person: give every month they were employed, with zeros where nothing was paid.`,
      );
    }
  }
  return issues;
}

function monthsUpTo(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number) as [number, number];
  for (;;) {
    const month = `${y}-${String(m).padStart(2, '0')}`;
    if (month > to) return out;
    out.push(month);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
}

export const openingPaySpec: ImportSpec = {
  key: SPEC_KEY,
  version: 1,
  title: 'Pay and tax of earlier months',
  sheetName: 'Earlier months',
  permissions: { import: p['opening_pay.prepare'], export: p['opening_pay.read'] },
  columns: [
    {
      key: 'employeeCode',
      header: 'Employee code',
      type: 'text',
      note: 'The employee code of a person already on record. Give this or the work email.',
      example: 'EXAMPLE0001',
      maxLength: 40,
      lookup: {
        name: 'employee codes',
        load: (ctx) => personKeys(ctx, 'code'),
        allowUnresolved: true,
      },
    },
    {
      key: 'workEmail',
      header: 'Work email',
      type: 'text',
      note: 'The work email of a person already on record. Give this or the employee code.',
      example: 'person@example.test',
      maxLength: 200,
      lookup: {
        name: 'work emails',
        load: (ctx) => personKeys(ctx, 'email'),
        allowUnresolved: true,
      },
    },
    {
      key: 'legalEntity',
      header: 'Legal entity code',
      type: 'text',
      note: 'Needed only where two legal entities employed the person in the same month.',
      example: 'ABC',
      maxLength: 40,
      lookup: { name: 'legal entity codes', load: entityCodes },
    },
    {
      key: 'month',
      header: 'Pay month',
      type: 'date',
      required: true,
      note: 'Any day of the month the pay is for, for example 2026-04-01.',
      example: '2026-04-01',
    },
    {
      key: 'regime',
      header: 'Tax regime',
      type: 'choice',
      required: true,
      allowed: ['new', 'old'],
      note: 'The regime used to deduct tax that month.',
      example: 'new',
    },
    money(
      'taxablePay',
      'Taxable pay',
      'Salary that is taxable, before the house-rent exemption and the standard deduction. Leave out reimbursements that are not taxed, and perquisites declared in the product.',
      60000,
    ),
    money('taxDeducted', 'Tax deducted', 'Income tax deducted from that month’s pay.', 2500),
    money('professionalTax', 'Professional tax', 'Professional tax deducted that month.', 200),
    money('basic', 'Basic salary', 'Basic salary (with dearness allowance) paid.', 30000),
    money('hra', 'House rent allowance', 'House rent allowance paid.', 12000),
    money('gross', 'Gross pay', 'All earnings of the month.', 60000),
    money('bonusWage', 'Bonus wages', 'Wages that count for statutory bonus.', 30000),
    {
      key: 'paidDays',
      header: 'Paid days',
      type: 'decimal',
      required: true,
      note: 'Days paid for in the month.',
      example: 30,
      validate: (value) =>
        typeof value === 'number' && value >= 0 && value <= 31
          ? undefined
          : 'Paid days must be between 0 and 31.',
    },
    {
      key: 'esiCovered',
      header: 'Covered by ESI',
      type: 'boolean',
      required: true,
      note: 'Whether Employees’ State Insurance was deducted that month.',
      example: 'No',
    },
  ],
  async fileRules(rows, ctx) {
    const { accepted, issues } = await monthRows(rows, ctx);
    return [...issues, ...(await personRules(accepted, ctx))];
  },
  commit() {
    // The rows go in through this module's own approval, never through the kit's runner.
    throw new ConflictError('errors.openingPay.approvalOnly');
  },
  async exportRows() {
    return [];
  },
};
