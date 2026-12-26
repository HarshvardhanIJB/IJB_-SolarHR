import { sql } from '@solarhr/db/orm';
import type { ScopedSession } from '@solarhr/core';
import { payrollInputFor } from '@solarhr/module-compensation';
import { payPeriodOf, policyBook, readPolicy, salarySlice } from '@solarhr/module-payroll-run';
import { computeEmployee, toJson, type EmployeeInput } from '@solarhr/payroll';
import { delegated } from './context';

/*
 * The salary on record for months paid before this product, to hold the figures against: what the
 * engine would pay for a whole month on the approved pay then in force. Nothing is stored; a month
 * with no pay on record has none.
 */

export interface MonthOnRecord {
  taxable: bigint;
  gross: bigint;
}

export async function salaryOnRecord(
  s: ScopedSession,
  query: { personId: string; legalEntityId: string; months: readonly string[] },
): Promise<Map<string, MonthOnRecord>> {
  const out = new Map<string, MonthOnRecord>();
  const months = [...query.months].sort();
  if (months.length === 0) return out;
  const from = payPeriodOf(months[0]!).from;
  const to = payPeriodOf(months.at(-1)!).to;
  const { rows } = await s.tx.execute<{ id: string; from: string; to: string | null }>(sql`
    select e.id, e.start_date::text as "from", e.end_date::text as "to"
      from employments e
      join position_versions v on v.org_id = e.org_id and v.position_id = e.position_id
     where e.org_id = ${s.actor.orgId}::uuid and e.person_id = ${query.personId}::uuid
       and v.legal_entity_id = ${query.legalEntityId}::uuid
       and e.start_date <= ${to}::date and (e.end_date is null or e.end_date >= ${from}::date)
     group by e.id, e.start_date, e.end_date
     order by e.start_date`);
  if (rows.length === 0) return out;
  const comp = delegated(s, ['compensation.payroll_input.read']);
  const book = await policyBook(s);
  const computed = new Map<string, MonthOnRecord>();
  for (const employment of rows) {
    const mine = months.filter((m) => {
      const p = payPeriodOf(m);
      return employment.from <= p.to && (employment.to === null || employment.to >= p.from);
    });
    if (mine.length === 0) continue;
    const parts = await payrollInputFor(comp, employment.id, { from, to, payDate: to });
    if (!parts.statutory) continue;
    for (const month of mine) {
      const period = payPeriodOf(month);
      let salary = salarySlice(parts.salary, period);
      if (salary.length === 0) continue;
      // A first pay approved part-way through the month counts for the whole of it here.
      if (salary[0]!.effectiveFrom > period.from)
        salary = [{ ...salary[0]!, effectiveFrom: period.from }, ...salary.slice(1)];
      const policy = readPolicy(book, period.to).policy;
      const key = `${employment.id}:${toJson(salary.map((v) => ({ ...v, effectiveFrom: v.effectiveFrom > period.from ? v.effectiveFrom.slice(8) : '' })))}`;
      let found = computed.get(key);
      if (!found) {
        const input: EmployeeInput = {
          employeeId: employment.id,
          period: { ...period, payDate: period.to },
          scope: parts.scope,
          employment: { joiningDate: period.from },
          salary,
          statutory: parts.statutory,
          time: { lopDays: '0', workingDays: { inPeriod: '1', employed: '1' } },
          oneOffEarnings: [],
          deductions: [],
          carryForwards: [],
          tax: {
            regime: 'new',
            ageBand: 'below_60',
            resident: true,
            ytdTaxableSalary: 0n,
            ytdTds: 0n,
          },
          ytd: { professionalTax: 0n, ptBasisGrossBefore: 0n },
          policy,
          history: [],
        };
        const result = computeEmployee(book, input);
        const earnings = result.lines.filter((l) => l.effect === 'earning');
        if (earnings.length === 0) continue;
        found = {
          taxable: earnings.filter((l) => l.taxable === true).reduce((t, l) => t + l.amount, 0n),
          gross: result.totals.gross,
        };
        computed.set(key, found);
      }
      out.set(month, found);
    }
  }
  return out;
}

/** Whether a figure differs from the salary on record by more than the company's tolerance. */
export function differs(
  figure: bigint,
  record: bigint,
  tolerance: { percent: number; floorPaise: bigint },
): boolean {
  const gap = figure > record ? figure - record : record - figure;
  const share = (record * BigInt(tolerance.percent)) / 100n;
  return gap > (share > tolerance.floorPaise ? share : tolerance.floorPaise);
}
