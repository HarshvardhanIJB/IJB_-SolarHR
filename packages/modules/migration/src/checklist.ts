import { and, desc, eq, inArray, sql } from '@solarhr/db/orm';
import { migrationBatches, orgImportBatches, orgs, users } from '@solarhr/db';
import { businessDate, getFieldCipher, grantsFor, type ScopedSession } from '@solarhr/core';
import { PAY_TOTAL_PURPOSE, STEPS, type StepKey, type StepState } from './constants';
import { migrationPermissions as p, requireOrgWide } from './permissions';
import { STATE_RANK } from './pure';

/*
 * The go-live checklist (WP-64): the imports in their order, each with its state, who did it, and
 * totals to compare with the earlier records. Totals of pay are shown only to someone who holds the
 * pay permission organisation-wide.
 */

export interface StepStatus {
  key: StepKey;
  specKey: string;
  state: StepState;
  batchId: string | null;
  /** The approval of the batch, while it waits for a second person. */
  approvalRequestId: string | null;
  fileName: string | null;
  uploadedBy: string | null;
  approvedBy: string | null;
  at: string | null;
  rowCount: number;
  outsideBand: number;
  /** True when every step before this one is committed. */
  ready: boolean;
}

async function nameMap(s: ScopedSession, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function stepStates(s: ScopedSession): Promise<Map<StepKey, StepStatus>> {
  const orgId = s.actor.orgId;
  const batches = await s.tx
    .select()
    .from(migrationBatches)
    .where(eq(migrationBatches.orgId, orgId))
    .orderBy(desc(migrationBatches.createdAt));
  const [orgBatch] = await s.tx
    .select()
    .from(orgImportBatches)
    .where(and(eq(orgImportBatches.orgId, orgId), eq(orgImportBatches.specKey, 'org.hierarchy')))
    .orderBy(desc(orgImportBatches.createdAt))
    .limit(1);
  const names = await nameMap(s, [
    ...batches.flatMap((b) => [b.createdBy, b.approvedBy]),
    orgBatch?.createdBy ?? null,
  ]);
  const out = new Map<StepKey, StepStatus>();
  let previousDone = true;
  for (const step of STEPS) {
    let status: StepStatus = {
      key: step.key,
      specKey: step.specKey,
      state: 'not_started',
      batchId: null,
      approvalRequestId: null,
      fileName: null,
      uploadedBy: null,
      approvedBy: null,
      at: null,
      rowCount: 0,
      outsideBand: 0,
      ready: previousDone,
    };
    if (step.key === 'organisation') {
      if (orgBatch) {
        const state: StepState =
          orgBatch.status === 'committed'
            ? 'committed'
            : orgBatch.status === 'submitted'
              ? 'awaiting_approval'
              : orgBatch.status === 'rejected'
                ? 'not_started'
                : 'in_progress';
        status = {
          ...status,
          state,
          batchId: orgBatch.id,
          fileName: orgBatch.fileName,
          uploadedBy: orgBatch.createdBy ? (names.get(orgBatch.createdBy) ?? null) : null,
          at: (orgBatch.committedAt ?? orgBatch.createdAt).toISOString(),
        };
      }
    } else {
      const mine = batches.filter((b) => b.step === step.key && b.status !== 'rejected');
      let best: (typeof mine)[number] | undefined;
      for (const b of mine) {
        if (!best || STATE_RANK[b.status as StepState] > STATE_RANK[best.status as StepState]) {
          best = b;
        }
      }
      if (best) {
        status = {
          ...status,
          state: best.status as StepState,
          batchId: best.id,
          approvalRequestId: best.approvalRequestId,
          fileName: best.fileName,
          uploadedBy: best.createdBy ? (names.get(best.createdBy) ?? null) : null,
          approvedBy: best.approvedBy ? (names.get(best.approvedBy) ?? null) : null,
          at: (best.committedAt ?? best.createdAt).toISOString(),
          rowCount: best.rowCount,
          outsideBand: (best.exceptionRows ?? []).length,
        };
      }
    }
    out.set(step.key, status);
    previousDone = previousDone && status.state === 'committed';
  }
  return out;
}

export async function checklist(s: ScopedSession): Promise<StepStatus[]> {
  requireOrgWide(s, p['migration.checklist.read']);
  return [...(await stepStates(s)).values()];
}

export interface Reconciliation {
  asOf: string;
  headcountByDepartment: { department: string; count: number; inFile: number | null }[];
  /** Employed people whose seat has no reports-to line (the head of the company has none by nature). */
  withoutManager: number;
  leave: {
    type: string;
    systemMilliDays: number;
    fileMilliDays: number | null;
    matches: boolean | null;
  }[];
  /** Null unless the reader holds the pay permission organisation-wide. */
  pay: {
    monthlyGrossPaise: string;
    fileMonthlyGrossPaise: string | null;
    matches: boolean | null;
    people: number;
  } | null;
}

const PAY_PURPOSE = 'pay_assignments.annual_pay';

export async function reconciliation(s: ScopedSession): Promise<Reconciliation> {
  requireOrgWide(s, p['migration.checklist.read']);
  const orgId = s.actor.orgId;
  const [org] = await s.tx.select({ tz: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  const asOf = businessDate(org?.tz ?? 'Asia/Kolkata');

  const heads = await s.tx.execute<{ department: string; n: number }>(sql`
    select d.name as department, count(*)::int as n
      from employments e
      join position_versions pv on pv.position_id = e.position_id
       and pv.effective_from <= ${asOf}::date and (pv.effective_to is null or pv.effective_to >= ${asOf}::date)
      join departments d on d.id = pv.department_id
     where e.org_id = ${orgId}::uuid and e.start_date <= ${asOf}::date
       and (e.end_date is null or e.end_date >= ${asOf}::date)
     group by d.name order by d.name`);
  const [withoutManager] = (
    await s.tx.execute<{ n: number }>(sql`
      select count(*)::int as n
        from employments e
        join position_versions pv on pv.position_id = e.position_id
         and pv.effective_from <= ${asOf}::date and (pv.effective_to is null or pv.effective_to >= ${asOf}::date)
       where e.org_id = ${orgId}::uuid and e.start_date <= ${asOf}::date
         and (e.end_date is null or e.end_date >= ${asOf}::date) and pv.reports_to_position_id is null`)
  ).rows;

  const [orgBatch] = await s.tx
    .select({ rows: orgImportBatches.rows })
    .from(orgImportBatches)
    .where(and(eq(orgImportBatches.orgId, orgId), eq(orgImportBatches.status, 'committed')))
    .orderBy(desc(orgImportBatches.committedAt))
    .limit(1);
  const fileHeads = new Map<string, number>();
  for (const row of (orgBatch?.rows ?? []) as { dept?: string; name?: string | null }[]) {
    if (!row.name || !row.dept) continue;
    const key = row.dept.trim().toLowerCase();
    fileHeads.set(key, (fileHeads.get(key) ?? 0) + 1);
  }

  const leaveRows = await s.tx.execute<{ code: string; milli: string }>(sql`
    select t.code, sum(l.milli_days)::text as milli
      from leave_ledger_entries l join leave_types t on t.id = l.leave_type_id
     where l.org_id = ${orgId}::uuid and l.kind = 'opening'
     group by t.code order by t.code`);
  const [leaveBatch] = await s.tx
    .select({ totals: migrationBatches.sourceTotals })
    .from(migrationBatches)
    .where(
      and(
        eq(migrationBatches.orgId, orgId),
        eq(migrationBatches.step, 'leave'),
        eq(migrationBatches.status, 'committed'),
      ),
    )
    .orderBy(desc(migrationBatches.committedAt))
    .limit(1);
  const fileLeave = ((leaveBatch?.totals ?? {}) as { leaveMilliByType?: Record<string, number> })
    .leaveMilliByType;

  let pay: Reconciliation['pay'] = null;
  if (grantsFor(s.actor, 'compensation.pay.read').some((g) => g.scopeType === 'all')) {
    const rows = await s.tx.execute<{ enc: string }>(sql`
      select a.annual_pay_enc as enc
        from pay_assignments a join employments e on e.id = a.employment_id
       where a.org_id = ${orgId}::uuid and a.status = 'active'
         and a.effective_from <= ${asOf}::date and (a.effective_to is null or a.effective_to >= ${asOf}::date)
         and e.start_date <= ${asOf}::date and (e.end_date is null or e.end_date >= ${asOf}::date)`);
    const cipher = getFieldCipher();
    let total = 0n;
    for (const row of rows.rows) {
      total += BigInt(await cipher.decrypt(row.enc, { orgId, purpose: PAY_PURPOSE })) / 12n;
    }
    const [payBatch] = await s.tx
      .select({ enc: migrationBatches.payTotalEnc })
      .from(migrationBatches)
      .where(
        and(
          eq(migrationBatches.orgId, orgId),
          eq(migrationBatches.step, 'pay'),
          eq(migrationBatches.status, 'committed'),
        ),
      )
      .orderBy(desc(migrationBatches.committedAt))
      .limit(1);
    const file = payBatch?.enc
      ? BigInt(await cipher.decrypt(payBatch.enc, { orgId, purpose: PAY_TOTAL_PURPOSE }))
      : null;
    pay = {
      monthlyGrossPaise: total.toString(),
      fileMonthlyGrossPaise: file === null ? null : file.toString(),
      matches: file === null ? null : file === total,
      people: rows.rows.length,
    };
  }
  const types = new Set([...leaveRows.rows.map((r) => r.code), ...Object.keys(fileLeave ?? {})]);
  return {
    asOf,
    headcountByDepartment: heads.rows.map((r) => ({
      department: r.department,
      count: r.n,
      inFile: orgBatch ? (fileHeads.get(r.department.trim().toLowerCase()) ?? 0) : null,
    })),
    withoutManager: withoutManager?.n ?? 0,
    leave: [...types].sort().map((type) => {
      const system = Number(leaveRows.rows.find((r) => r.code === type)?.milli ?? 0);
      const file = fileLeave ? (fileLeave[type.toUpperCase()] ?? 0) : null;
      return {
        type,
        systemMilliDays: system,
        fileMilliDays: file,
        matches: file === null ? null : file === system,
      };
    }),
    pay,
  };
}
