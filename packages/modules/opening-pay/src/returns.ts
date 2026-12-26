import { and, asc, eq } from '@solarhr/db/orm';
import { openingPayBatches, openingPayRecords } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  getFieldCipher,
  type ScopedSession,
} from '@solarhr/core';
import type { OpeningMonth } from '@solarhr/module-payroll-run';
import { fromJson, toJson } from '@solarhr/payroll';
import { BATCH_AUDIT } from './constants';
import { peopleInScope, requireFigures } from './context';
import { unsealMonths } from './data';
import { loadBatch, type BatchRow } from './imports';
import { openingPayPermissions as p } from './permissions';

/*
 * The quarter totals of an import, and what the returns already filed say: the approver types the
 * figure from each return beside the total brought in, and both are kept with the import. A
 * difference is shown, never enforced.
 */

const PURPOSE = 'opening_pay_batches.return_check';

export interface QuarterSum {
  legalEntityId: string;
  /** 1 to 4, from the start of the tax year. */
  quarter: number;
  /** This import's figures. */
  taxable: bigint;
  tds: bigint;
  /** With the figures already approved for others: what the returns should show. */
  allTaxable: bigint;
  allTds: bigint;
}

export interface ReturnFigure {
  legalEntityId: string;
  quarter: number;
  /** As typed from the return; null where nothing was typed. */
  returnTaxable: bigint | null;
  returnTds: bigint | null;
  /** The totals brought in, as they stood when this was stored. */
  broughtTaxable: bigint;
  broughtTds: bigint;
}

const quarterOf = (taxYearStart: string, month: string): number => {
  const at = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  return Math.floor((at(month) - at(taxYearStart)) / 3) + 1;
};

export async function quarterSums(s: ScopedSession, batch: BatchRow): Promise<QuarterSum[]> {
  const all = await s.tx
    .select()
    .from(openingPayRecords)
    .where(
      and(eq(openingPayRecords.orgId, s.actor.orgId), eq(openingPayRecords.taxYear, batch.taxYear)),
    )
    .orderBy(asc(openingPayRecords.versionNo));
  const reach = await peopleInScope(s, p['opening_pay.figures.read']);
  const sums = new Map<string, QuarterSum>();
  const add = (legalEntityId: string, month: OpeningMonth, inFile: boolean) => {
    const quarter = quarterOf(batch.taxYearStart, month.month);
    const key = `${legalEntityId}:${quarter}`;
    const sum = sums.get(key) ?? {
      legalEntityId,
      quarter,
      taxable: 0n,
      tds: 0n,
      allTaxable: 0n,
      allTds: 0n,
    };
    if (inFile) {
      sum.taxable += month.taxableSalary;
      sum.tds += month.tds;
    }
    sum.allTaxable += month.taxableSalary;
    sum.allTds += month.tds;
    sums.set(key, sum);
  };
  const mine = all.filter((r) => r.batchId === batch.id && reach.has(r.personId));
  const inFile = new Set(mine.map((r) => `${r.personId}:${r.legalEntityId}`));
  // The latest approved version of everyone not in this import.
  const others = new Map<string, (typeof all)[number]>();
  for (const r of all)
    if (r.status === 'approved' && r.batchId !== batch.id && reach.has(r.personId))
      others.set(`${r.personId}:${r.legalEntityId}`, r);
  for (const record of mine)
    if (record.dataEnc)
      for (const month of await unsealMonths(s, record.dataEnc))
        add(record.legalEntityId, month, true);
  for (const [key, record] of others)
    if (!inFile.has(key) && record.dataEnc)
      for (const month of await unsealMonths(s, record.dataEnc))
        add(record.legalEntityId, month, false);
  return [...sums.values()].sort(
    (a, b) => a.legalEntityId.localeCompare(b.legalEntityId) || a.quarter - b.quarter,
  );
}

export async function storedReturns(s: ScopedSession, batch: BatchRow): Promise<ReturnFigure[]> {
  if (!batch.returnCheckEnc) return [];
  const text = await getFieldCipher().decrypt(batch.returnCheckEnc, {
    orgId: s.actor.orgId,
    purpose: PURPOSE,
  });
  return fromJson<ReturnFigure[]>(text);
}

export function sealReturns(s: ScopedSession, rows: readonly ReturnFigure[]): Promise<string> {
  return getFieldCipher().encrypt(toJson(rows), { orgId: s.actor.orgId, purpose: PURPOSE });
}

const sameQuarter = (
  a: { legalEntityId: string; quarter: number },
  b: { legalEntityId: string; quarter: number },
) => a.legalEntityId === b.legalEntityId && a.quarter === b.quarter;

/**
 * The stored figures with the brought-in totals as they stand now. A quarter the signed-in user
 * does not reach is not among their totals and is kept exactly as stored.
 */
export function withBrought(
  stored: readonly ReturnFigure[],
  sums: readonly QuarterSum[],
): ReturnFigure[] {
  const reached = sums.map((sum) => {
    const had = stored.find(
      (r) => r.legalEntityId === sum.legalEntityId && r.quarter === sum.quarter,
    );
    return {
      legalEntityId: sum.legalEntityId,
      quarter: sum.quarter,
      returnTaxable: had?.returnTaxable ?? null,
      returnTds: had?.returnTds ?? null,
      broughtTaxable: sum.allTaxable,
      broughtTds: sum.allTds,
    };
  });
  return [...reached, ...stored.filter((r) => !sums.some((sum) => sameQuarter(r, sum)))];
}

const paise = (text: string | null): bigint | null => {
  if (text === null) return null;
  if (!/^\d{1,15}$/.test(text)) throw new ValidationError('errors.openingPay.badReturn');
  return BigInt(text);
};

/** The approver's figures from the returns, stored beside the totals they are held against. */
export async function saveReturnFigures(
  s: ScopedSession,
  input: {
    batchId: string;
    figures: readonly {
      legalEntityId: string;
      quarter: number;
      taxable: string | null;
      tds: string | null;
    }[];
  },
): Promise<void> {
  requireFigures(s, p['opening_pay.figures.approve']);
  const batch = await loadBatch(s, input.batchId, true);
  if (batch.kind !== 'figures' || batch.status !== 'awaiting_approval')
    throw new ConflictError('errors.openingPay.notAwaiting');
  if (batch.createdBy === s.actor.userId)
    throw new AccessDeniedError('errors.openingPay.returnsBySecond');
  const sums = await quarterSums(s, batch);
  const typed: ReturnFigure[] = input.figures.map((f) => ({
    legalEntityId: f.legalEntityId,
    quarter: f.quarter,
    returnTaxable: paise(f.taxable),
    returnTds: paise(f.tds),
    broughtTaxable: 0n,
    broughtTds: 0n,
  }));
  // Only the quarters this approver reaches are theirs to write; the others stay as typed.
  const stored = await storedReturns(s, batch);
  const mine = typed.filter((f) => sums.some((sum) => sameQuarter(f, sum)));
  const rows = withBrought(
    [...mine, ...stored.filter((r) => !mine.some((f) => sameQuarter(r, f)))],
    sums,
  );
  await s.tx
    .update(openingPayBatches)
    .set({ returnCheckEnc: await sealReturns(s, rows), updatedBy: s.actor.userId })
    .where(eq(openingPayBatches.id, batch.id));
  await s.audit({
    action: 'opening_pay.returns',
    entityType: BATCH_AUDIT,
    entityId: batch.id,
    metadata: {
      quarters: rows.filter((r) => r.returnTds !== null || r.returnTaxable !== null).length,
    },
  });
}
