import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { leaveLedgerEntries, leaveTypes } from '@solarhr/db';
import {
  defineImportSpec,
  type ImportContext,
  type ParsedRow,
  type RowIssue,
} from '@solarhr/core/excel';
import { loadDirectory } from '@solarhr/module-attendance';
import { personCondition } from '@solarhr/module-people';
import { postLedgerEntry } from './ledger';
import { leavePermissions as p } from './permissions';
import { orgToday, trustedSession } from './person';

/*
 * Opening leave balances (WP-64, INT-01). A company going live brings its balances over from the
 * earlier records as of a date: one ledger entry of its own kind (`opening`) per person and leave
 * type. Never an edit: the ledger stays append-only, and one opening per person and type is all there
 * ever is (a mistake after that is corrected with a balance adjustment). It is refused where it would
 * contradict what the ledger already holds: any entry dated on or after the as-of date (later
 * activity the opening would double count) or any other entry before it (history the opening claims
 * to replace). Accrual skips the periods before an opening's date.
 */

export const OPENING_SPEC_KEY = 'leave.opening';

export interface OpeningSummary {
  posted: number;
  /** Thousandths of a day, by leave type code. */
  milliDaysByType: Record<string, number>;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

async function personCodes(ctx: ImportContext): Promise<ReadonlyMap<string, string>> {
  const { s } = ctx;
  const condition = await personCondition(s, p['leave.opening.import']);
  const result = await s.tx.execute<{ id: string; code: string }>(sql`
    select people.id, ed.employee_code as code
      from people
      join lateral (
        select * from employments x where x.person_id = people.id order by x.start_date desc limit 1
      ) e on true
      join employment_details ed on ed.employment_id = e.id
     where ${condition} and ed.employee_code is not null`);
  return new Map(result.rows.map((row) => [row.code.toUpperCase(), row.id]));
}

async function personEmails(ctx: ImportContext): Promise<ReadonlyMap<string, string>> {
  const { s } = ctx;
  const condition = await personCondition(s, p['leave.opening.import']);
  const result = await s.tx.execute<{ id: string; email: string }>(sql`
    select people.id, lower(people.work_email) as email from people
     where ${condition} and people.work_email is not null`);
  return new Map(result.rows.map((row) => [row.email, row.id]));
}

/** The person a row names, by employee code or work email. */
const personOf = (row: ParsedRow): string | undefined =>
  row.refs['employeeCode'] ?? row.refs['workEmail'];

/** Row errors for a row that names no one, someone unknown, or two different people. */
function referenceIssues(rows: ParsedRow[]): RowIssue[] {
  const issues: RowIssue[] = [];
  for (const row of rows) {
    const gaveCode = text(row.values['employeeCode']) !== '';
    const gaveEmail = text(row.values['workEmail']) !== '';
    const error = (column: string, message: string) =>
      issues.push({
        severity: 'error',
        row: row.rowNumber,
        column,
        code: 'excel.row.custom',
        message,
      });
    if (!gaveCode && !gaveEmail)
      error('employeeCode', 'Give the employee code or the work email of the person.');
    else if (gaveCode && !row.refs['employeeCode'])
      error('employeeCode', 'No person with this employee code in your scope.');
    else if (gaveEmail && !row.refs['workEmail'])
      error('workEmail', 'No person with this work email in your scope.');
    else if (
      row.refs['employeeCode'] &&
      row.refs['workEmail'] &&
      row.refs['employeeCode'] !== row.refs['workEmail']
    )
      error('workEmail', 'The employee code and the work email belong to different people.');
  }
  return issues;
}

async function typeCodes(ctx: ImportContext): Promise<ReadonlyMap<string, string>> {
  const rows = await ctx.s.tx
    .select({ id: leaveTypes.id, code: leaveTypes.code })
    .from(leaveTypes)
    .where(and(eq(leaveTypes.orgId, ctx.s.actor.orgId), eq(leaveTypes.active, true)));
  return new Map(rows.map((row) => [row.code.toUpperCase(), row.id]));
}

const milli = (days: unknown): number => Math.round(Number(days) * 1000);

/** The rows that contradict the ledger as it stands, as row errors. */
async function ledgerConflicts(s: ImportContext['s'], rows: ParsedRow[]): Promise<RowIssue[]> {
  const personIds = [...new Set(rows.map(personOf).filter((x): x is string => !!x))];
  if (personIds.length === 0) return [];
  const entries = await s.tx
    .select({
      personId: leaveLedgerEntries.personId,
      typeId: leaveLedgerEntries.leaveTypeId,
      kind: leaveLedgerEntries.kind,
      on: leaveLedgerEntries.effectiveOn,
    })
    .from(leaveLedgerEntries)
    .where(
      and(
        eq(leaveLedgerEntries.orgId, s.actor.orgId),
        inArray(leaveLedgerEntries.personId, personIds),
      ),
    );
  const issues: RowIssue[] = [];
  const error = (row: ParsedRow, column: string, message: string) =>
    issues.push({
      severity: 'error',
      row: row.rowNumber,
      column,
      code: 'excel.row.custom',
      message,
    });
  for (const row of rows) {
    const personId = personOf(row);
    const typeId = row.refs['leaveType'];
    const asOf = text(row.values['asOf']);
    if (!personId || !typeId || !asOf) continue;
    const mine = entries.filter((e) => e.personId === personId && e.typeId === typeId);
    if (mine.some((e) => e.kind === 'opening')) {
      error(
        row,
        'leaveType',
        'This person already has an opening balance for this leave type. A mistake is corrected with a balance adjustment.',
      );
    } else if (mine.some((e) => e.on > asOf)) {
      error(
        row,
        'asOf',
        'The ledger already has entries after this date, so an opening balance would be counted twice.',
      );
    } else if (mine.length > 0) {
      error(
        row,
        'asOf',
        'The ledger already has entries before this date: an opening balance is for a person and leave type that start from nothing.',
      );
    }
  }
  return issues;
}

export const openingBalanceImportSpec = defineImportSpec<OpeningSummary>({
  key: OPENING_SPEC_KEY,
  version: 1,
  title: 'Opening leave balances',
  sheetName: 'Opening balances',
  permissions: { import: p['leave.opening.import'], export: p['leave.opening.import'] },
  columns: [
    {
      key: 'employeeCode',
      header: 'Employee code',
      type: 'text',
      note: 'The employee code of a person already on record. Give this or the work email.',
      example: 'EXAMPLE0001',
      maxLength: 40,
      lookup: { name: 'employee codes', load: personCodes, allowUnresolved: true },
    },
    {
      key: 'workEmail',
      header: 'Work email',
      type: 'text',
      note: 'The work email of a person already on record. Give this or the employee code.',
      example: 'person@example.test',
      maxLength: 200,
      lookup: { name: 'work emails', load: personEmails, allowUnresolved: true },
    },
    {
      key: 'leaveType',
      header: 'Leave type code',
      type: 'text',
      required: true,
      note: 'The code of a leave type, for example EL.',
      example: 'EL',
      maxLength: 20,
      lookup: { name: 'leave types', load: typeCodes },
    },
    {
      key: 'asOf',
      header: 'Balance as of',
      type: 'date',
      required: true,
      note: 'The last day the earlier records cover: the balance at the end of that day. Accrual starts the day after. Not in the future.',
      example: '2026-04-01',
    },
    {
      key: 'days',
      header: 'Days',
      type: 'decimal',
      required: true,
      note: 'Days of leave left on that date; halves are fine.',
      example: 12.5,
      validate: (value) =>
        // After rounding to thousandths of a day: 0.0004 would round to nothing and fail at approval.
        typeof value === 'number' && Math.round(value * 1000) >= 1 && value <= 400
          ? undefined
          : 'Days must be at least 0.001 and at most 400. Leave a person out when the balance is nil.',
    },
  ],
  async fileRules(rows, ctx) {
    const issues: RowIssue[] = referenceIssues(rows);
    const today = await orgToday(ctx.s, ctx.now);
    const seen = new Map<string, number>();
    for (const row of rows) {
      const asOf = text(row.values['asOf']);
      if (asOf && asOf > today) {
        issues.push({
          severity: 'error',
          row: row.rowNumber,
          column: 'asOf',
          code: 'excel.row.custom',
          message: 'The date is in the future.',
        });
      }
      const key = `${personOf(row)}|${row.refs['leaveType']}`;
      const first = seen.get(key);
      if (first !== undefined) {
        issues.push({
          severity: 'error',
          row: row.rowNumber,
          column: 'leaveType',
          code: 'excel.row.custom',
          message: `This person and leave type are already in row ${first}.`,
        });
      } else seen.set(key, row.rowNumber);
    }
    return [...issues, ...(await ledgerConflicts(ctx.s, rows))];
  },
  async commit({ s }, rows): Promise<OpeningSummary> {
    // "No opening balances", declared and approved like any other file: nothing to write.
    if (rows.length === 0) return { posted: 0, milliDaysByType: {} };
    const conflicts = await ledgerConflicts(s, rows);
    if (conflicts.length > 0) throw new Error('errors.leave.openingConflict');
    const trusted = trustedSession(s);
    const typeRows = await s.tx
      .select({ id: leaveTypes.id, code: leaveTypes.code })
      .from(leaveTypes)
      .where(eq(leaveTypes.orgId, s.actor.orgId));
    const codeOf = new Map(typeRows.map((t) => [t.id, t.code]));
    const dates = rows.map((r) => text(r.values['asOf'])).sort();
    const personIds = [...new Set(rows.map((r) => personOf(r)!))];
    const directory = await loadDirectory(trusted, personIds, dates[0]!, dates.at(-1)!);
    const summary: OpeningSummary = { posted: 0, milliDaysByType: {} };
    for (const row of rows) {
      const personId = personOf(row)!;
      const typeId = row.refs['leaveType']!;
      const asOf = text(row.values['asOf']);
      const seat = directory.seatOf(personId, asOf);
      const amount = milli(row.values['days']);
      const posted = await postLedgerEntry(trusted, {
        personId,
        leaveTypeId: typeId,
        kind: 'opening',
        milliDays: amount,
        effectiveOn: asOf,
        sourceType: 'opening',
        idempotencyKey: `opening:${personId}:${typeId}`,
        explanation: [{ code: 'opening.balance', params: { asOf }, versionIds: [] }],
        legalEntityId: seat?.legalEntityId ?? null,
        departmentId: seat?.departmentId ?? null,
        createdBy: null,
      });
      if (posted.duplicate) continue;
      summary.posted += 1;
      const code = codeOf.get(typeId) ?? typeId;
      summary.milliDaysByType[code] = (summary.milliDaysByType[code] ?? 0) + amount;
    }
    return summary;
  },
  async exportRows(ctx) {
    const rows = await ctx.s.tx
      .select({
        personId: leaveLedgerEntries.personId,
        typeId: leaveLedgerEntries.leaveTypeId,
        on: leaveLedgerEntries.effectiveOn,
        milli: leaveLedgerEntries.milliDays,
      })
      .from(leaveLedgerEntries)
      .where(
        and(
          eq(leaveLedgerEntries.orgId, ctx.s.actor.orgId),
          eq(leaveLedgerEntries.kind, 'opening'),
        ),
      );
    const codes = new Map([...(await personCodes(ctx))].map(([code, id]) => [id, code]));
    const types = new Map([...(await typeCodes(ctx))].map(([code, id]) => [id, code]));
    return rows.map((r) => ({
      employeeCode: codes.get(r.personId) ?? '',
      leaveType: types.get(r.typeId) ?? '',
      asOf: r.on,
      days: r.milli / 1000,
    }));
  },
});
