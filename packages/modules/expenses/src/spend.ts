import { and, asc, eq, gte, inArray, isNull, lte, ne, or } from '@solarhr/db/orm';
import { expenseBills, expenseClaims } from '@solarhr/db';
import {
  AccessDeniedError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { AGE_BUCKETS, type AgeBucket } from './constants';
import { departmentNames, orgToday } from './person';
import { expensePermissions as p } from './permissions';
import { ageingGrid, isDate, waitedDays } from './pure';
import { claimsResource } from './resources';
import { dimensionNames } from './settings';
import { paidAmountOf } from './tally';

/*
 * Spend and ageing (EXP-11) for finance and HR: what was paid by category, department and month, and
 * what is still pending by stage and age. Figures are for groups, from the claims the caller may
 * read under `expenses.spend.read`; nothing here lists one person's claims.
 */

export const PENDING_STAGES = ['verify', 'approve', 'pay'] as const;

export interface SpendReport {
  from: string;
  to: string;
  today: string;
  paid: {
    count: number;
    totalPaise: string;
    salaryPaise: string;
    separatePaise: string;
    taxablePaise: string;
  };
  byCategory: { code: string; name: string; count: number; amountPaise: string }[];
  byDepartment: { id: string | null; name: string; count: number; amountPaise: string }[];
  byMonth: { month: string; count: number; amountPaise: string }[];
  pending: {
    stage: (typeof PENDING_STAGES)[number];
    count: number;
    amountPaise: string;
    oldestDays: number;
    buckets: { bucket: AgeBucket; count: number; amountPaise: string }[];
  }[];
  emergencyOpen: { count: number; oldestDays: number };
}

const add = <K>(
  map: Map<K, { count: number; amount: bigint }>,
  key: K,
  amount: bigint,
  count = 1,
) => {
  const e = map.get(key) ?? { count: 0, amount: 0n };
  e.count += count;
  e.amount += amount;
  map.set(key, e);
};

export async function spendReport(
  s: ScopedSession,
  input: { from: string; to: string },
): Promise<SpendReport> {
  if (!hasPermission(s.actor, p['expenses.spend.read'])) throw new AccessDeniedError();
  if (!isDate(input.from) || !isDate(input.to) || input.to < input.from) {
    throw new ValidationError('errors.expenses.badRange');
  }
  const scope = await s.where(claimsResource, p['expenses.spend.read']);
  const today = await orgToday(s);
  const paid = await s.tx
    .select()
    .from(expenseClaims)
    .where(
      and(
        scope,
        eq(expenseClaims.status, 'paid'),
        gte(expenseClaims.paidOn, input.from),
        lte(expenseClaims.paidOn, input.to),
      ),
    )
    .orderBy(asc(expenseClaims.paidOn));
  const bills = paid.length
    ? await s.tx
        .select()
        .from(expenseBills)
        .where(
          inArray(
            expenseBills.claimId,
            paid.map((c) => c.id),
          ),
        )
    : [];
  const categories = await dimensionNames(s, 'category');
  const byCategory = new Map<string, { count: number; amount: bigint }>();
  const byDepartment = new Map<string | null, { count: number; amount: bigint }>();
  const byMonth = new Map<string, { count: number; amount: bigint }>();
  let total = 0n;
  let salary = 0n;
  let separate = 0n;
  let taxable = 0n;
  const kindOf = new Map(paid.map((c) => [c.id, c.kind]));
  for (const bill of bills) {
    const amount = paidAmountOf(bill, kindOf.get(bill.claimId) ?? 'regular');
    if (amount > 0n) add(byCategory, bill.categoryCode, amount);
  }
  for (const claim of paid) {
    const amount = claim.paidPaise ?? 0n;
    total += amount;
    taxable += claim.taxablePaise ?? 0n;
    if (claim.route === 'salary') salary += amount;
    else separate += amount;
    add(byDepartment, claim.departmentId, amount);
    add(byMonth, claim.paidOn!.slice(0, 7), amount);
  }
  const departments = await departmentNames(s, [...byDepartment.keys()]);

  const open = await s.tx
    .select()
    .from(expenseClaims)
    .where(
      and(
        scope,
        or(
          eq(expenseClaims.status, 'submitted'),
          eq(expenseClaims.status, 'verified'),
          // An approved claim that settles a trip waits on the trip's settlement, not on a payer.
          and(eq(expenseClaims.status, 'approved'), isNull(expenseClaims.tripId)),
        ),
        ne(expenseClaims.status, 'paid'),
      ),
    );
  const staged = open
    .filter((c) => c.submittedOn !== null)
    .map((c) => {
      const stage =
        c.status === 'approved'
          ? 'pay'
          : c.status === 'verified' || (c.status === 'submitted' && c.kind === 'emergency')
            ? 'approve'
            : 'verify';
      const amount = c.approvedPaise ?? c.verifiedPaise ?? c.claimedPaise;
      return { stage, submittedOn: c.submittedOn!, amountPaise: amount };
    });
  const grid = ageingGrid(PENDING_STAGES, staged, today);
  const emergency = await s.tx
    .select({ submittedOn: expenseClaims.submittedOn })
    .from(expenseClaims)
    .where(and(scope, eq(expenseClaims.kind, 'emergency'), eq(expenseClaims.billsPending, true)));
  return {
    from: input.from,
    to: input.to,
    today,
    paid: {
      count: paid.length,
      totalPaise: total.toString(),
      salaryPaise: salary.toString(),
      separatePaise: separate.toString(),
      taxablePaise: taxable.toString(),
    },
    byCategory: [...byCategory.entries()]
      .map(([code, v]) => ({
        code,
        name: categories.get(code) ?? code,
        count: v.count,
        amountPaise: v.amount.toString(),
      }))
      .sort((a, b) => (BigInt(b.amountPaise) > BigInt(a.amountPaise) ? 1 : -1)),
    byDepartment: [...byDepartment.entries()]
      .map(([id, v]) => ({
        id,
        name: id ? (departments.get(id) ?? '') : '',
        count: v.count,
        amountPaise: v.amount.toString(),
      }))
      .sort((a, b) => (BigInt(b.amountPaise) > BigInt(a.amountPaise) ? 1 : -1)),
    byMonth: [...byMonth.entries()]
      .map(([month, v]) => ({ month, count: v.count, amountPaise: v.amount.toString() }))
      .sort((a, b) => (a.month < b.month ? -1 : 1)),
    pending: PENDING_STAGES.map((stage) => {
      const mine = grid.filter((g) => g.stage === stage);
      const claims = staged.filter((c) => c.stage === stage);
      return {
        stage,
        count: claims.length,
        amountPaise: claims.reduce((acc, c) => acc + c.amountPaise, 0n).toString(),
        oldestDays: claims.reduce((m, c) => Math.max(m, waitedDays(c.submittedOn, today)), 0),
        buckets: AGE_BUCKETS.map((bucket) => {
          const cell = mine.find((g) => g.bucket === bucket)!;
          return { bucket, count: cell.count, amountPaise: cell.amountPaise.toString() };
        }),
      };
    }),
    emergencyOpen: {
      count: emergency.length,
      oldestDays: emergency.reduce(
        (m, c) => Math.max(m, c.submittedOn ? waitedDays(c.submittedOn, today) : 0),
        0,
      ),
    },
  };
}
