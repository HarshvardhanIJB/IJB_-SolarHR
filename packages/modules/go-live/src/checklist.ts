import { and, desc, eq, inArray, sql } from '@solarhr/db/orm';
import { goLiveBatches, importRuns, orgImportBatches, orgs, users } from '@solarhr/db';
import {
  businessDate,
  getFieldCipher,
  grantsFor,
  hasPermission,
  loginState,
  type ScopedSession,
} from '@solarhr/core';
import { PAY_TOTAL_PURPOSE, STEPS, type StepKey, type StepMode, type StepState } from './constants';
import { goLivePermissions as p, requireOrgWide } from './permissions';
import { STATE_RANK } from './pure';

/*
 * The go-live checklist (WP-64): the imports in their order, each with its state, who did it, and
 * totals to compare with the earlier records. Totals of pay are shown only to someone who holds the
 * pay permission organisation-wide.
 */

export interface Missing {
  /** What is missing, as a message key under `goLive.missing.*`. */
  key: 'seats' | 'leaveTypes' | 'structures' | 'payGroups';
  /** The screen that creates it; null when the reader may not open that screen (a link is offered only to those who can open its target). */
  href: string | null;
}

export interface StepStatus {
  key: StepKey;
  specKey: string | null;
  mode: StepMode;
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
  /** The page of an existing import that does this step (kit and organisation steps). */
  href: string | null;
  /** True when every step before this one that can be done is committed. */
  ready: boolean;
  /** What this step needs that does not exist yet, with the screen that makes it. Empty when nothing is missing. */
  missing: Missing[];
  /** Pay only: nobody but the uploader may open the amounts and approve (nobody else holds the reveal permission), so the file cannot be approved. */
  noApprover: boolean;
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

async function countOf(s: ScopedSession, text: ReturnType<typeof sql>): Promise<number> {
  return Number((await s.tx.execute<{ n: number }>(text)).rows[0]?.n ?? 0);
}

/** What each step needs before it can be done: seats for people, leave types for balances, structures and pay groups for pay. */
async function missingFor(s: ScopedSession, step: StepKey): Promise<Missing[]> {
  const org = s.actor.orgId;
  const out: Missing[] = [];
  if (step === 'people' || step === 'identifiers') {
    if (
      (await countOf(
        s,
        sql`select count(*)::int as n from positions where org_id = ${org}::uuid`,
      )) === 0
    )
      out.push({ key: 'seats', href: offered(s, '/staff/organisation/import') });
  }
  if (step === 'leave') {
    if (
      (await countOf(
        s,
        sql`select count(*)::int as n from leave_types where org_id = ${org}::uuid and active`,
      )) === 0
    )
      out.push({ key: 'leaveTypes', href: offered(s, '/staff/leave/types') });
  }
  if (step === 'pay') {
    if (
      (await countOf(
        s,
        sql`select count(*)::int as n from salary_structure_versions where org_id = ${org}::uuid and status = 'active'`,
      )) === 0
    )
      out.push({ key: 'structures', href: offered(s, '/staff/compensation/structures') });
    if (
      (await countOf(
        s,
        sql`select count(*)::int as n from payroll_pay_groups where org_id = ${org}::uuid`,
      )) === 0
    )
      out.push({ key: 'payGroups', href: offered(s, '/staff/payroll/groups') });
  }
  return out;
}

/** How many people other than the uploader may open pay in clear (hold the reveal permission across the organisation). */
async function payApprovers(s: ScopedSession, uploader: string | null): Promise<number> {
  const today = businessDate('Asia/Kolkata');
  return countOf(
    s,
    sql`select count(distinct ra.user_id)::int as n
          from role_assignments ra
          join roles r on r.id = ra.role_id
          join role_permissions rp on rp.role_id = r.id
          join users u on u.id = ra.user_id
         where ra.org_id = ${s.actor.orgId}::uuid and ra.scope_type = 'all'
           and ra.effective_from <= ${today}::date
           and (ra.effective_to is null or ra.effective_to >= ${today}::date)
           and rp.scope_limit is null
           and rp.permission in ('sensitive.salary.reveal', 'sensitive.salary.*', 'sensitive.*', '*')
           and u.status = 'active'
           and (${uploader}::uuid is null or ra.user_id <> ${uploader}::uuid)`,
  );
}

/**
 * A link on this page is offered only to someone who can open its target: the permission that
 * screen's own read asks for (the navigation's registry holds the same rules). Without it the page
 * says what is needed and names no link.
 */
const LINK_NEEDS: Record<string, { anyOf: string[]; orgWide?: boolean }> = {
  '/staff/organisation/import': { anyOf: ['org.import.read'], orgWide: true },
  '/staff/people/import/employees': { anyOf: ['people.import.manage'] },
  '/staff/people/import/statutory': { anyOf: ['people.import.manage'] },
  '/staff/leave/types': { anyOf: ['leave.type.read'] },
  '/staff/compensation/structures': { anyOf: ['compensation.structure.read'] },
  '/staff/payroll/groups': { anyOf: ['payroll.group.read'] },
  '/staff/settings/access': { anyOf: ['core.user.manage', 'core.role.manage'], orgWide: true },
};

function offered(s: ScopedSession, href: string | null): string | null {
  if (!href) return null;
  const need = LINK_NEEDS[href];
  if (!need) return null; // a link nobody listed is not offered
  const ok = need.anyOf.some((permission) =>
    need.orgWide
      ? grantsFor(s.actor, permission).some((grant) => grant.scopeType === 'all')
      : hasPermission(s.actor, permission),
  );
  return ok ? href : null;
}

/** Who sees where the sign-ins stand: those who may manage users or roles across the organisation. */
function canSeeLogins(s: ScopedSession): boolean {
  return ['core.user.manage', 'core.role.manage'].some((permission) =>
    grantsFor(s.actor, permission).some((grant) => grant.scopeType === 'all'),
  );
}

export async function stepStates(s: ScopedSession): Promise<Map<StepKey, StepStatus>> {
  const orgId = s.actor.orgId;
  const batches = await s.tx
    .select()
    .from(goLiveBatches)
    .where(eq(goLiveBatches.orgId, orgId))
    .orderBy(desc(goLiveBatches.createdAt));
  const [orgBatch] = await s.tx
    .select()
    .from(orgImportBatches)
    .where(and(eq(orgImportBatches.orgId, orgId), eq(orgImportBatches.specKey, 'org.hierarchy')))
    .orderBy(desc(orgImportBatches.createdAt))
    .limit(1);
  const runs = await s.tx
    .select()
    .from(importRuns)
    .where(
      and(
        eq(importRuns.orgId, orgId),
        inArray(
          importRuns.specKey,
          STEPS.filter((x) => x.mode === 'kit').map((x) => x.specKey!),
        ),
      ),
    )
    .orderBy(desc(importRuns.committedAt));
  const names = await nameMap(s, [
    ...batches.flatMap((b) => [b.createdBy, b.approvedBy]),
    ...runs.map((r) => r.committedBy),
    orgBatch?.createdBy ?? null,
  ]);
  const out = new Map<StepKey, StepStatus>();
  let previousDone = true;
  for (const step of STEPS) {
    let status: StepStatus = {
      key: step.key,
      specKey: step.specKey,
      mode: step.mode,
      state: step.mode === 'access' ? 'not_available' : 'not_started',
      batchId: null,
      approvalRequestId: null,
      fileName: null,
      uploadedBy: null,
      approvedBy: null,
      at: null,
      rowCount: 0,
      outsideBand: 0,
      href: offered(s, step.href),
      // Sign-ins can be made as soon as the people are in; every other step waits for the one before it.
      ready: step.mode === 'access' ? out.get('people')?.state === 'committed' : previousDone,
      missing: step.mode === 'access' ? [] : await missingFor(s, step.key),
      noApprover: false,
    };
    if (step.mode === 'org') {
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
    } else if (step.mode === 'kit') {
      const run = runs.find((r) => r.specKey === step.specKey);
      if (run) {
        status = {
          ...status,
          state: 'committed',
          fileName: run.fileName,
          uploadedBy: run.committedBy ? (names.get(run.committedBy) ?? null) : null,
          at: run.committedAt.toISOString(),
          rowCount: run.rowCount,
        };
      }
    } else if (step.mode === 'staged') {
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
    if (step.mode === 'access' && canSeeLogins(s)) {
      // The people who can have a sign-in (a work e-mail, a current employment), and where each stands.
      const today = businessDate('Asia/Kolkata');
      const ids = (
        await s.tx.execute<{ id: string }>(sql`
          select p.id from people p
           where p.org_id = ${orgId}::uuid and p.active and p.work_email is not null
             and exists (select 1 from employments e
                          where e.org_id = p.org_id and e.person_id = p.id
                            and (e.end_date is null or e.end_date >= ${today}::date))`)
      ).rows.map((r) => r.id);
      const have = (await loginState(s, ids)).filter((x) => x.state !== 'none').length;
      status = {
        ...status,
        state:
          ids.length === 0 || have === 0
            ? 'not_started'
            : have === ids.length
              ? 'committed'
              : 'in_progress',
        rowCount: have,
      };
    }
    if (
      step.key === 'pay' &&
      (status.state === 'dry_run_clean' || status.state === 'awaiting_approval')
    ) {
      const uploader = batches.find((b) => b.id === status.batchId)?.createdBy ?? s.actor.userId;
      status = { ...status, noApprover: (await payApprovers(s, uploader)) === 0 };
    }
    out.set(step.key, status);
    if (step.mode !== 'access') previousDone = previousDone && status.state === 'committed';
  }
  return out;
}

export async function checklist(s: ScopedSession): Promise<StepStatus[]> {
  requireOrgWide(s, p['go_live.checklist.read']);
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
  requireOrgWide(s, p['go_live.checklist.read']);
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
    .select({ totals: goLiveBatches.sourceTotals })
    .from(goLiveBatches)
    .where(
      and(
        eq(goLiveBatches.orgId, orgId),
        eq(goLiveBatches.step, 'leave'),
        eq(goLiveBatches.status, 'committed'),
      ),
    )
    .orderBy(desc(goLiveBatches.committedAt))
    .limit(1);
  const fileLeave = ((leaveBatch?.totals ?? {}) as { leaveMilliByType?: Record<string, number> })
    .leaveMilliByType;

  let pay: Reconciliation['pay'] = null;
  // The pay total is pay in clear (with one person it is that person's salary): the reveal permission.
  if (grantsFor(s.actor, 'sensitive.salary.reveal').some((g) => g.scopeType === 'all')) {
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
      .select({ enc: goLiveBatches.payTotalEnc })
      .from(goLiveBatches)
      .where(
        and(
          eq(goLiveBatches.orgId, orgId),
          eq(goLiveBatches.step, 'pay'),
          eq(goLiveBatches.status, 'committed'),
        ),
      )
      .orderBy(desc(goLiveBatches.committedAt))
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
