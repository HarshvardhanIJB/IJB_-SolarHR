import { and, eq, gte, inArray, lte, ne, sql } from '@solarhr/db/orm';
import { payrollRunPeople, payrollRuns } from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import { fromJson, type EmployeeResult } from '@solarhr/payroll';
import { HIDDEN, registerDataset, type DataRow } from '@solarhr/module-reports/datasets';
import { SEAL } from './constants';
import { unseal } from './context';
import type { RowExtras } from './gather';
import { payrollRunPermissions as p } from './permissions';
import { arrearsCauseOf, arrearsPeriodOf, lineWords, SECTION_WORDS } from './pure';
import { allRuns } from './reports';
import { runsResource } from './resources';
import { monthWords } from './results';

/*
 * Pay runs and their lines as report builder datasets (WP-61a). Amounts come out of the sealed
 * results, so every run of the lines, and any use of a run total, is written down.
 */

const words = (value: string) => {
  const spaced = value.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};
const KIND_WORDS: Record<string, string> = {
  regular: 'Regular',
  supplementary: 'Supplementary',
  off_cycle: 'Off-cycle',
};
const RESULT = p['payroll.result.read'];
const money = [RESULT] as const;

/** Whether the viewer's right to see amounts reaches a run of this legal entity. */
const seesAmounts = (s: ScopedSession, legalEntityId: string) =>
  s.allows(runsResource, RESULT, { orgId: s.actor.orgId, legalEntityId });

registerDataset({
  id: 'pay_runs',
  title: 'Pay runs',
  note: 'One row for each pay run that is not cancelled, with its stored totals.',
  group: 'pay',
  anyOf: [p['payroll.run.read']],
  fields: [
    { key: 'month', label: 'Month from', type: 'date' },
    { key: 'entity', label: 'Legal entity', type: 'choice' },
    { key: 'group', label: 'Pay group', type: 'choice' },
    { key: 'kind', label: 'Kind', type: 'choice' },
    { key: 'status', label: 'Status', type: 'choice' },
    { key: 'payDate', label: 'Pay date', type: 'date', initial: false },
    { key: 'people', label: 'People', type: 'integer' },
    { key: 'gross', label: 'Gross pay', type: 'money', anyOf: money, sealed: 'salary' },
    { key: 'net', label: 'Net pay', type: 'money', anyOf: money, sealed: 'salary' },
  ],
  load: async ({ s, uses, check }) => {
    const { runs, capped } = await allRuns(s);
    check();
    const rows: DataRow[] = [];
    let uncalculated = 0;
    for (const r of runs) {
      const amounts = await seesAmounts(s, r.legalEntityId);
      if (amounts && !r.totals) uncalculated += 1;
      rows.push({
        month: r.periodFrom,
        entity: r.entityName,
        group: r.groupName,
        kind: KIND_WORDS[r.kind] ?? words(r.kind),
        status: words(r.status),
        payDate: r.payDate,
        people: r.people,
        gross: amounts ? (r.totals?.gross ?? null) : HIDDEN,
        net: amounts ? (r.totals?.net ?? null) : HIDDEN,
      });
    }
    // A total passes over an empty figure, so it would read as the whole.
    const notes =
      uncalculated > 0 && (uses.has('gross') || uses.has('net'))
        ? [
            `${uncalculated} pay ${uncalculated === 1 ? 'run has' : 'runs have'} no calculated totals and ${uncalculated === 1 ? 'adds' : 'add'} nothing to gross or net pay.`,
          ]
        : [];
    return { rows, truncated: capped, notes };
  },
});

interface Who extends Record<string, unknown> {
  person_id: string;
  name: string;
  code: string | null;
  department: string | null;
}

/** Name, code and department of each person as the month ended. */
async function peopleAsOf(
  s: ScopedSession,
  personIds: string[],
  on: string,
): Promise<Map<string, Who>> {
  if (personIds.length === 0) return new Map();
  const orgId = s.actor.orgId;
  const found = await s.tx.execute<Who>(sql`
    select distinct on (people.id) people.id as person_id, people.full_name as name,
           d.employee_code as code, departments.name as department
      from people
      left join employments e on e.person_id = people.id and e.org_id = people.org_id
       and e.continued_by_employment_id is null and e.start_date <= ${on}::date
      left join employment_details d on d.employment_id = e.id
      left join position_versions v on v.position_id = e.position_id and v.org_id = e.org_id
       and v.effective_from <= least(coalesce(e.end_date, ${on}::date), ${on}::date)
       and (v.effective_to is null
            or v.effective_to >= least(coalesce(e.end_date, ${on}::date), ${on}::date))
      left join departments on departments.id = v.department_id
     where people.org_id = ${orgId}::uuid and people.id in (${sql.join(
       personIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
     order by people.id, e.start_date desc nulls last`);
  return new Map(found.rows.map((r) => [r.person_id, r]));
}

registerDataset({
  id: 'pay_lines',
  title: 'Pay run lines',
  note: 'One row for each pay line of each person in the runs of the months chosen. A held person’s lines are listed and marked: they were not paid in that run.',
  group: 'pay',
  anyOf: [p['payroll.run.read']],
  allOf: [RESULT],
  sealed: 'salary',
  period: { label: 'Months ending', maxDays: 366 },
  fields: [
    { key: 'month', label: 'Month from', type: 'date' },
    { key: 'entity', label: 'Legal entity', type: 'choice', initial: false },
    { key: 'group', label: 'Pay group', type: 'choice', initial: false },
    { key: 'kind', label: 'Kind of run', type: 'choice', initial: false },
    { key: 'status', label: 'Run status', type: 'choice' },
    { key: 'code', label: 'Employee code', type: 'text' },
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'department', label: 'Department', type: 'choice' },
    { key: 'held', label: 'Held', type: 'choice', initial: false },
    // Each comes out of the sealed result, as the amount does: the record names every one used.
    { key: 'component', label: 'Component', type: 'choice', sealed: 'salary' },
    { key: 'section', label: 'Section', type: 'choice', initial: false, sealed: 'salary' },
    { key: 'effect', label: 'Effect', type: 'choice', sealed: 'salary' },
    { key: 'amount', label: 'Amount', type: 'money', sealed: 'salary' },
  ],
  load: async ({ s, period, limit, check }) => {
    const orgId = s.actor.orgId;
    // Runs the viewer may both open and see the figures of.
    const runs = await s.tx
      .select()
      .from(payrollRuns)
      .where(
        and(
          await s.where(runsResource, p['payroll.run.read']),
          await s.where(runsResource, RESULT),
          ne(payrollRuns.status, 'cancelled'),
          gte(payrollRuns.periodTo, period!.from),
          lte(payrollRuns.periodTo, period!.to),
        ),
      )
      .orderBy(payrollRuns.periodFrom, payrollRuns.createdAt);
    // Runs the viewer may open and not see the amounts of are said to be missing: a total by
    // company would otherwise read as the whole.
    const openable = await s.tx
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(
        and(
          await s.where(runsResource, p['payroll.run.read']),
          ne(payrollRuns.status, 'cancelled'),
          gte(payrollRuns.periodTo, period!.from),
          lte(payrollRuns.periodTo, period!.to),
        ),
      );
    const unseen = openable.length - runs.length;
    const unseenNotes =
      unseen > 0
        ? [
            `Not listed: ${unseen} pay ${unseen === 1 ? 'run' : 'runs'} whose amounts you may not see.`,
          ]
        : [];
    if (runs.length === 0) return { rows: [], notes: unseenNotes };
    const { runs: views } = await allRuns(s);
    const view = new Map(views.map((v) => [v.id, v]));
    const members = await s.tx
      .select()
      .from(payrollRunPeople)
      .where(
        and(
          eq(payrollRunPeople.orgId, orgId),
          inArray(
            payrollRunPeople.runId,
            runs.map((r) => r.id),
          ),
        ),
      );
    const rows: DataRow[] = [];
    let truncated = false;
    let uncalculated = 0;
    let blocked = 0;
    for (const run of runs) {
      if (truncated) break;
      const mine = members.filter((m) => m.runId === run.id && m.state !== 'excluded');
      const who = await peopleAsOf(
        s,
        mine.map((m) => m.personId),
        run.periodTo,
      );
      mine.sort((a, b) =>
        (who.get(a.personId)?.name ?? '').localeCompare(who.get(b.personId)?.name ?? ''),
      );
      for (const member of mine) {
        // Not computed yet, added since the last compute, or blocked before a result was made.
        if (!member.resultEnc) {
          uncalculated += 1;
          continue;
        }
        if (rows.length >= limit) {
          truncated = true;
          break;
        }
        check();
        const result = fromJson<EmployeeResult>(await unseal(s, SEAL.result, member.resultEnc));
        const arrears = result.lines.some((l) => l.section === 'arrears');
        const extras =
          arrears && member.extrasEnc
            ? fromJson<RowExtras>(await unseal(s, SEAL.extras, member.extrasEnc))
            : null;
        const known = {
          lateLop: (extras?.time.lateLop ?? []).map((l) => l.payPeriodFrom),
          reversals: (extras?.time.reversals ?? []).map((l) => l.payPeriodFrom),
        };
        const person = who.get(member.personId);
        if (result.status !== 'ok') blocked += 1;
        for (const line of result.lines) {
          const cause =
            line.section === 'arrears'
              ? arrearsCauseOf(
                  arrearsPeriodOf(line.code) ?? line.forPeriod ?? null,
                  known,
                  line.amount,
                )
              : 'revision';
          rows.push({
            month: run.periodFrom,
            entity: view.get(run.id)?.entityName ?? null,
            group: view.get(run.id)?.groupName ?? null,
            kind: KIND_WORDS[run.kind] ?? words(run.kind),
            status: words(run.status),
            code: person?.code ?? null,
            name: person?.name ?? null,
            department: person?.department ?? null,
            held: member.state === 'held' ? 'Yes' : 'No',
            component: lineWords(line, monthWords, cause),
            section: SECTION_WORDS[line.section] ?? words(line.section),
            effect: words(line.effect),
            amount: line.amount.toString(),
          });
        }
      }
    }
    const people = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'person' : 'people'}`;
    const notes = [...unseenNotes];
    if (uncalculated > 0)
      notes.push(`Not listed: ${people(uncalculated)} in these runs with no calculated pay.`);
    if (blocked > 0)
      notes.push(`Listed but blocked, so not payable as they stand: ${people(blocked)}.`);
    return { rows, truncated, notes };
  },
});
