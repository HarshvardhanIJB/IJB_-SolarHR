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
import { COUNTRY, SPEC_KEY } from './constants';
import { currentYear, peopleInScope } from './context';
import { openingPayPermissions as p } from './permissions';
import { PROBLEM_TEXT, entitiesIn, firstLockedMonths, monthName, monthProblem } from './rules';

/*
 * The Excel template of the months paid before this product: one row per person and pay month, laid
 * out like a monthly salary register, so that a register is keyed or pasted into it row for row. The
 * columns a register holds for the records' sake are accepted and not stored; the few things a
 * register does not say are optional, each with how to find it. The spec is deliberately not registered with the kit's generic import screens (`defineImportSpec`):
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
  const condition = await personCondition(ctx.s, p['opening_pay.figures.prepare']);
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

const notNegative = (value: CellValue) =>
  typeof value === 'bigint' && value < 0n ? 'An amount cannot be negative.' : undefined;

const money = (key: string, header: string, note: string, example: number, required = false) => ({
  key,
  header,
  type: 'money' as const,
  required,
  note: `${note} In rupees.`,
  example,
  validate: notNegative,
});

/** Columns of the register that are only added up, or kept there for reference. */
const OTHER_EARNINGS = [
  'conveyance',
  'childEducation',
  'leaveTravel',
  'telephone',
  'special',
  'statutoryBonus',
] as const;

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
  const names = new Map(
    [...(await peopleInScope(s, p['opening_pay.figures.prepare'], personIds))].map(([id, x]) => [
      id,
      x.fullName,
    ]),
  );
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
    const gross = amount('gross');
    const basic = amount('basic');
    const tds = amount('incomeTax');
    const days = typeof v['presentDays'] === 'number' ? v['presentDays'] : null;
    if (gross === null || basic === null || tds === null || days === null) continue;
    // A register leaves a cell empty where there was nothing.
    const hra = amount('hra') ?? 0n;
    const pt = amount('professionalTax') ?? 0n;
    const taxable = amount('taxablePay') ?? gross;
    const bonus = amount('bonusWage') ?? basic;
    const chosen = text(v['regime']).toLowerCase();
    const regime = chosen === 'old' || chosen === 'new' ? chosen : null;
    const other = OTHER_EARNINGS.reduce((sum, key) => sum + (amount(key) ?? 0n), 0n);
    if (other > 0n && basic + hra + other !== gross)
      add(
        'warning',
        row.rowNumber,
        'gross',
        'The earnings do not add up to the gross salary: check the row.',
      );
    const taken = amount('totalDeductions');
    const net = amount('netSalary');
    if (taken !== null && net !== null && gross - taken !== net)
      add(
        'warning',
        row.rowNumber,
        'netSalary',
        'Net salary is not the gross salary less the total deductions: check the row.',
      );
    const given = text(v['name']).toLowerCase().replace(/\s+/g, ' ');
    const known = names.get(personId)?.toLowerCase().replace(/\s+/g, ' ');
    if (given && known && given !== known)
      add(
        'warning',
        row.rowNumber,
        'name',
        'The name is not the one on record for this employee code: check the row.',
      );
    // Each amount is a part of the one it is compared with.
    if (tds > taxable)
      add('error', row.rowNumber, 'incomeTax', 'Tax deducted is more than the taxable pay.');
    if (basic > gross)
      add('error', row.rowNumber, 'basic', 'Basic salary is more than the gross salary.');
    if (hra > gross)
      add('error', row.rowNumber, 'hra', 'House rent allowance is more than the gross salary.');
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
        esiCovered: v['esiCovered'] === true,
      },
    });
  }
  // A row that names no regime has the one the person's other rows name, else the law's default.
  const fallback = year.book
    .resolve('income_tax', { date: year.taxYear.start, scope: { country: COUNTRY } })
    .text('default_regime');
  const byPerson = new Map<string, 'new' | 'old'>();
  for (const r of accepted)
    if (r.month.regime) byPerson.set(`${r.personId}:${r.legalEntityId}`, r.month.regime);
  for (const r of accepted)
    r.month.regime ??=
      byPerson.get(`${r.personId}:${r.legalEntityId}`) ?? (fallback === 'old' ? 'old' : 'new');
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
  permissions: { import: p['opening_pay.figures.prepare'], export: p['opening_pay.figures.read'] },
  columns: [
    {
      key: 'month',
      header: 'Pay month',
      type: 'date',
      required: true,
      note: 'The month of the register the row comes from: any day of it, for example 2026-04-01.',
      example: '2026-04-01',
    },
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
      key: 'name',
      header: 'Name',
      type: 'text',
      note: 'As the register has it. Only checked against the record.',
      example: 'Example Person',
      maxLength: 200,
    },
    {
      key: 'designation',
      header: 'Designation',
      type: 'text',
      note: 'Not used.',
      example: 'Engineer',
      maxLength: 200,
    },
    {
      key: 'presentDays',
      header: 'Present days',
      type: 'decimal',
      required: true,
      note: 'Days paid for in the month.',
      example: 30,
      validate: (value) =>
        typeof value === 'number' && value >= 0 && value <= 31
          ? undefined
          : 'Present days must be between 0 and 31.',
    },
    money('basic', 'Basic with DA', 'Basic salary with dearness allowance.', 30000, true),
    money('hra', 'House rent', 'House rent allowance.', 12000),
    money('conveyance', 'Conveyance', 'Conveyance allowance.', 1600),
    money('childEducation', 'Child education', 'Child education allowance.', 200),
    money('leaveTravel', 'Leave travel', 'Leave travel allowance.', 2500),
    money('telephone', 'Telephone or internet', 'Telephone or internet allowance.', 1000),
    money('special', 'Special', 'Special allowance.', 10200),
    money('statutoryBonus', 'Statutory bonus', 'Statutory bonus paid in the month.', 2500),
    money('gross', 'Gross salary', 'All earnings of the month.', 60000, true),
    money('employeePf', 'Employee PF', 'Not used.', 1800),
    money('professionalTax', 'Professional tax', 'Professional tax deducted.', 200),
    money('incomeTax', 'Income tax', 'Income tax deducted; 0 where none was.', 2500, true),
    money('totalDeductions', 'Total deductions', 'Only added up against the net salary.', 4500),
    money('netSalary', 'Net salary', 'Only checked against gross less deductions.', 55500),
    money('employerPf', 'Employer PF', 'Not used.', 1800),
    money('gratuity', 'Gratuity', 'Not used.', 1443),
    money('insurance', 'Insurance', 'Not used.', 500),
    money('monthlyCtc', 'Monthly cost to company', 'Not used.', 63743),
    money(
      'taxablePay',
      'Taxable pay',
      'Not in a register. Empty means the gross salary. Fill it only where part of the gross was not taxed, for example a reimbursement paid against bills.',
      60000,
    ),
    money(
      'bonusWage',
      'Bonus wages',
      'Not in a register. Empty means basic with DA: the wages counted for statutory bonus.',
      30000,
    ),
    {
      key: 'regime',
      header: 'Tax regime',
      type: 'choice',
      allowed: ['new', 'old'],
      note: 'Not in a register. The regime the tax was deducted under: the employee’s written choice to payroll for the year, or the tax working used. Empty means the default regime of the law.',
      example: 'new',
    },
    {
      key: 'esiCovered',
      header: 'Covered by ESI',
      type: 'boolean',
      note: 'Not in a register. Yes where Employees’ State Insurance was deducted from that month’s pay: the payslip, or the contribution history on the ESIC portal. Empty means no.',
      example: 'No',
    },
    {
      key: 'workEmail',
      header: 'Work email',
      type: 'text',
      note: 'Instead of the employee code.',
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
