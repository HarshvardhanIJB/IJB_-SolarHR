import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { payAssignments } from '@solarhr/db';
import {
  defineImportSpec,
  type ImportContext,
  type ParsedRow,
  type RowIssue,
} from '@solarhr/core/excel';
import { getFieldCipher, sealSensitive } from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { PAY_REASONS } from './constants';
import { closeCurrent, dayBefore, employmentFacts, orgToday, type EmploymentFacts } from './common';
import { compensationPermissions as p } from './permissions';
import { PAY_PURPOSE } from './assignments';
import { bandPosition, policyBook, salaryBand } from './policy';
import { defaultStructureFor } from './structures';
import { validateAtPay } from './validate';

/*
 * Pay history (WP-64, INT-01): the effective-dated pay of each person from the earlier records, as
 * approved pay assignments against the grade's structure. It is committed only on a second person's
 * approval (the migration checklist), so a row here is already "approved" when it is written: the
 * earlier rows become `superseded` with their end date, the newest `active`. A row outside the
 * grade's band is a warning with the code `compensation.pay.outsideBand`: the person who sends the
 * batch for approval must accept those exceptions first. Past pay creates no arrears: the payroll
 * engine only corrects periods that an earlier locked run of this system paid.
 */

export const PAY_HISTORY_SPEC_KEY = 'compensation.pay_history';
export const OUTSIDE_BAND_CODE = 'compensation.pay.outsideBand';

export interface PayHistorySummary {
  rows: number;
  people: number;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

async function employmentCodes(ctx: ImportContext): Promise<ReadonlyMap<string, string>> {
  const { s } = ctx;
  const condition = await personCondition(s, p['compensation.pay.import']);
  const result = await s.tx.execute<{ id: string; code: string }>(sql`
    select e.id, ed.employee_code as code
      from people
      join lateral (
        select * from employments x where x.person_id = people.id order by x.start_date desc limit 1
      ) e on true
      join employment_details ed on ed.employment_id = e.id
     where ${condition} and ed.employee_code is not null`);
  return new Map(result.rows.map((row) => [row.code.toUpperCase(), row.id]));
}

async function employmentEmails(ctx: ImportContext): Promise<ReadonlyMap<string, string>> {
  const { s } = ctx;
  const condition = await personCondition(s, p['compensation.pay.import']);
  const result = await s.tx.execute<{ id: string; email: string }>(sql`
    select e.id, lower(people.work_email) as email
      from people
      join lateral (
        select * from employments x where x.person_id = people.id order by x.start_date desc limit 1
      ) e on true
     where ${condition} and people.work_email is not null`);
  return new Map(result.rows.map((row) => [row.email, row.id]));
}

/** The employment a row names, by employee code or work email. */
const employmentOf = (row: ParsedRow): string | undefined =>
  row.refs['employeeCode'] ?? row.refs['workEmail'];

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

const byEmployment = (rows: ParsedRow[]) => {
  const groups = new Map<string, ParsedRow[]>();
  for (const row of rows) {
    const id = employmentOf(row);
    if (!id) continue;
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  for (const list of groups.values())
    list.sort((a, b) =>
      text(a.values['effectiveFrom']).localeCompare(text(b.values['effectiveFrom'])),
    );
  return groups;
};

export const payHistoryImportSpec = defineImportSpec<PayHistorySummary>({
  key: PAY_HISTORY_SPEC_KEY,
  version: 1,
  title: 'Pay history',
  sheetName: 'Pay history',
  permissions: { import: p['compensation.pay.import'], export: p['compensation.pay.import'] },
  columns: [
    {
      key: 'employeeCode',
      header: 'Employee code',
      type: 'text',
      note: 'The employee code of a person already on record. Give this or the work email.',
      example: 'EXAMPLE0001',
      maxLength: 40,
      lookup: { name: 'employee codes', load: employmentCodes, allowUnresolved: true },
    },
    {
      key: 'workEmail',
      header: 'Work email',
      type: 'text',
      note: 'The work email of a person already on record. Give this or the employee code.',
      example: 'person@example.test',
      maxLength: 200,
      lookup: { name: 'work emails', load: employmentEmails, allowUnresolved: true },
    },
    {
      key: 'effectiveFrom',
      header: 'Effective from',
      type: 'date',
      required: true,
      note: 'The date this annual pay began. One row per change of pay, oldest first or in any order.',
      example: '2025-04-01',
    },
    {
      key: 'annualPay',
      header: 'Annual pay (rupees)',
      type: 'money',
      required: true,
      note: 'The annual pay in rupees from that date (the fixed annual amount the structure splits).',
      example: 600000,
      sensitive: true,
    },
    {
      key: 'reason',
      header: 'Reason',
      type: 'choice',
      allowed: PAY_REASONS,
      note: 'joining, revision, promotion, correction or other. Blank means other.',
      example: 'joining',
    },
  ],
  async fileRules(rows, ctx) {
    const issues: RowIssue[] = referenceIssues(rows);
    const { s } = ctx;
    const error = (row: ParsedRow, column: string, message: string) =>
      issues.push({
        severity: 'error',
        row: row.rowNumber,
        column,
        code: 'excel.row.custom',
        message,
      });
    const today = await orgToday(s.tx, s.actor.orgId);
    const book = await policyBook(s);
    // Once a pay run has been locked, pay dated inside it would be corrected next month as arrears. History
    // belongs before the first pay run of this system, so a row dated on or after the first locked
    // period's start is refused, never imported.
    const lockedFrom = (
      await s.tx.execute<{ d: string | null }>(
        sql`select min(period_from)::text as d from payroll_runs
             where org_id = ${s.actor.orgId}::uuid and locked_at is not null`,
      )
    ).rows[0]?.d;
    const groups = byEmployment(rows);
    const existing = groups.size
      ? await s.tx
          .select({
            employmentId: payAssignments.employmentId,
            from: payAssignments.effectiveFrom,
            status: payAssignments.status,
          })
          .from(payAssignments)
          .where(
            and(
              eq(payAssignments.orgId, s.actor.orgId),
              inArray(payAssignments.employmentId, [...groups.keys()]),
            ),
          )
      : [];
    for (const [employmentId, list] of groups) {
      const first = text(list[0]!.values['effectiveFrom']);
      const mine = existing.filter((e) => e.employmentId === employmentId);
      if (mine.some((e) => e.status === 'pending')) {
        error(
          list[0]!,
          'effectiveFrom',
          'This person has a pay change waiting for approval. Settle it first.',
        );
      }
      const kept = mine.filter((e) => e.status === 'active' || e.status === 'superseded');
      const lastNew = text(list[list.length - 1]!.values['effectiveFrom']);
      if (kept.length > 0) {
        const froms = kept.map((e) => e.from).sort();
        const earliest = froms[0]!;
        const latest = froms[froms.length - 1]!;
        // History sits wholly before the pay already there, or carries on wholly after it.
        if (!(lastNew < earliest) && !(first > latest)) {
          error(
            list[0]!,
            'effectiveFrom',
            'This person already has pay in these dates. Imported history must come wholly before the pay already there, or after it.',
          );
        }
      }
      let previous = '';
      for (const [index, row] of list.entries()) {
        const date = text(row.values['effectiveFrom']);
        if (date === previous) {
          error(row, 'effectiveFrom', 'This person has two rows with the same date.');
          continue;
        }
        previous = date;
        if (lockedFrom && date >= lockedFrom) {
          error(
            row,
            'effectiveFrom',
            'This date is in a month that has already been paid by a locked pay run. Imported history comes before the first pay run: a change from this date is a pay revision.',
          );
          continue;
        }
        if (date > today) {
          error(row, 'effectiveFrom', 'The date is in the future. Imported pay is history.');
          continue;
        }
        let facts: EmploymentFacts;
        try {
          facts = await employmentFacts(s, employmentId, date, p['compensation.pay.import']);
        } catch {
          error(
            row,
            'employeeCode',
            'This person is not employed on that date, or is outside your scope.',
          );
          continue;
        }
        if (date < facts.startDate || (facts.endDate && date > facts.endDate)) {
          error(row, 'effectiveFrom', 'The person is not employed on this date.');
          continue;
        }
        const structure = await defaultStructureFor(s, facts.gradeId, date);
        if (!structure?.version) {
          error(
            row,
            'effectiveFrom',
            `No salary structure is set for grade ${facts.gradeCode} on this date.`,
          );
          continue;
        }
        const paise = row.values['annualPay'];
        if (typeof paise !== 'bigint' || paise <= 0n) continue;
        if (index === list.length - 1) {
          const report = validateAtPay(book, {
            components: structure.version.components,
            effectiveFrom: date,
            annualPaise: paise,
            gradeCode: facts.gradeCode,
            state: facts.stateCode,
          });
          if (!report.ok)
            error(
              row,
              'annualPay',
              'This pay does not fit the salary structure of the grade on that date.',
            );
        }
        const band = salaryBand(book, facts.gradeCode, date);
        if (band) {
          const place = bandPosition(band, paise);
          if (place.state !== 'within') {
            issues.push({
              severity: 'warning',
              row: row.rowNumber,
              column: 'annualPay',
              code: OUTSIDE_BAND_CODE,
              message: `This pay is ${place.state === 'below' ? 'below' : 'above'} the band of grade ${facts.gradeCode}. A person must accept it as an exception before the batch is sent for approval.`,
            });
          }
        }
      }
    }
    return issues;
  },
  async commit({ s }, rows) {
    const cipher = getFieldCipher();
    const groups = byEmployment(rows);
    let written = 0;
    for (const [employmentId, list] of groups) {
      const first = text(list[0]!.values['effectiveFrom']);
      const last = text(list[list.length - 1]!.values['effectiveFrom']);
      // Pay already there: history before it ends the day before it begins; history after it closes it.
      const there = (
        await s.tx
          .select({ from: payAssignments.effectiveFrom })
          .from(payAssignments)
          .where(
            and(
              eq(payAssignments.orgId, s.actor.orgId),
              eq(payAssignments.employmentId, employmentId),
              inArray(payAssignments.status, ['active', 'superseded']),
            ),
          )
      )
        .map((r) => r.from)
        .sort();
      const before = there.length > 0 && last < there[0]!;
      if (there.length > 0 && !before) {
        await closeCurrent(
          s.tx,
          'pay_assignments',
          'employment_id',
          employmentId,
          first,
          null,
          s.actor.orgId,
        );
      }
      for (const [index, row] of list.entries()) {
        const date = text(row.values['effectiveFrom']);
        const next = list[index + 1];
        const facts = await employmentFacts(s, employmentId, date, p['compensation.pay.import']);
        const structure = await defaultStructureFor(s, facts.gradeId, date);
        if (!structure?.version) throw new Error('errors.compensation.noDefaultStructure');
        const sealed = await sealSensitive(cipher, {
          orgId: s.actor.orgId,
          kind: 'salary',
          purpose: PAY_PURPOSE,
          value: (row.values['annualPay'] as bigint).toString(),
        });
        const reason = text(row.values['reason']) || 'other';
        const [created] = await s.tx
          .insert(payAssignments)
          .values({
            orgId: s.actor.orgId,
            employmentId,
            structureVersionId: structure.version.id,
            annualPayEnc: sealed.enc,
            effectiveFrom: date,
            effectiveTo: next
              ? dayBefore(text(next.values['effectiveFrom']))
              : before
                ? dayBefore(there[0]!)
                : null,
            reason,
            note: 'Imported from the earlier records',
            status: next || before ? 'superseded' : 'active',
            decidedAt: new Date(),
            createdBy: null,
            updatedBy: null,
          })
          .returning({ id: payAssignments.id });
        // No amount in the audit entry.
        await s.audit({
          action: 'compensation.pay.import',
          entityType: 'compensation.pay',
          entityId: employmentId,
          metadata: { recordId: created!.id, effectiveFrom: date, reason },
        });
        written += 1;
      }
    }
    return { rows: written, people: groups.size };
  },
  async exportRows() {
    // Pay leaves the system only through a reveal, with a reason and an audit row: never in a bulk file.
    return [];
  },
});
