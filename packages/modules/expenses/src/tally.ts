import { randomUUID } from 'node:crypto';
import { and, asc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import { expenseBills, expenseClaims, legalEntities } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import { expensePermissions as p } from './permissions';
import { isDate, tallyFile, type TallyClaimVoucher } from './pure';
import { claimsResource } from './resources';
import { dimensionNames, listMappings, mappingOn } from './settings';

/*
 * The Tally export of paid claims (EXP-10): one voucher per claim paid in the period, expense ledgers
 * by category (a mapping stored as data, read on the payment date) against the ledger of the way it
 * was paid. Refused, with the list of what is unmapped, until every ledger is mapped. The debits are
 * the amounts that were paid, bill by bill, so the file's total is the paid total to the paisa.
 */

export type TallyResult =
  | { status: 'unmapped'; missing: string[] }
  | {
      status: 'ready';
      xml: string;
      fileName: string;
      claims: number;
      totalPaise: string;
      company: string;
    };

/** The amount of a bill that was paid: what the verifier accepted, or, for an emergency claim, what was approved. */
export const paidAmountOf = (
  bill: { amountPaise: bigint; verifiedAmountPaise: bigint | null },
  kind: string,
): bigint => (kind === 'emergency' ? bill.amountPaise : (bill.verifiedAmountPaise ?? 0n));

/** What another module posts in the same file for the period: its vouchers, and the ledgers still unmapped. */
export interface TallyAddition {
  vouchers: TallyClaimVoucher[];
  missing: string[];
}

export type TallySource = (
  s: ScopedSession,
  input: { from: string; to: string; legalEntityId: string },
  mapping: {
    /** The ledger mapped to a key on a date, or null. */
    ledgerOn: (key: string, date: string) => string | null;
    costCentreName: (code: string) => string;
  },
) => Promise<TallyAddition>;

const sources = new Map<string, TallySource>();

/**
 * Adds a module's vouchers to the export (WP-42 travel: advances, settlements and balance payments). The
 * source applies the exporter's own scope; the file, the company and the unmapped list stay one.
 */
export function registerTallySource(key: string, source: TallySource): void {
  sources.set(key, source);
}

export async function exportTally(
  s: ScopedSession,
  input: { from: string; to: string; legalEntityId: string },
): Promise<TallyResult> {
  if (!hasPermission(s.actor, p['expenses.export.tally'])) throw new AccessDeniedError();
  if (!isDate(input.from) || !isDate(input.to) || input.to < input.from) {
    throw new ValidationError('errors.expenses.badRange');
  }
  const scope = await s.where(claimsResource, p['expenses.export.tally']);
  const claims = await s.tx
    .select()
    .from(expenseClaims)
    .where(
      and(
        scope,
        eq(expenseClaims.status, 'paid'),
        eq(expenseClaims.legalEntityId, input.legalEntityId),
        gte(expenseClaims.paidOn, input.from),
        lte(expenseClaims.paidOn, input.to),
      ),
    )
    .orderBy(asc(expenseClaims.paidOn), asc(expenseClaims.serial));
  const [entity] = await s.tx
    .select()
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.id, input.legalEntityId)));
  if (!entity) throw new ValidationError('errors.expenses.notFound');
  const bills = claims.length
    ? await s.tx
        .select()
        .from(expenseBills)
        .where(
          inArray(
            expenseBills.claimId,
            claims.map((c) => c.id),
          ),
        )
        .orderBy(asc(expenseBills.lineNo))
    : [];
  const mappings = await listMappings(s);
  const centres = await dimensionNames(s, 'cost_centre');
  const missing = new Set<string>();
  const vouchers: TallyClaimVoucher[] = [];
  let total = 0n;
  for (const claim of claims) {
    const paidOn = claim.paidOn!;
    const credit = mappingOn(mappings, `credit:${claim.paidMode ?? 'salary'}`, paidOn);
    if (!credit) missing.add(`credit:${claim.paidMode ?? 'salary'}`);
    const grouped = new Map<
      string,
      { ledger: string; costCentre: string | null; amount: bigint }
    >();
    for (const bill of bills.filter((b) => b.claimId === claim.id)) {
      const amount = paidAmountOf(bill, claim.kind);
      if (amount === 0n) continue;
      const ledger = mappingOn(mappings, bill.categoryCode, paidOn);
      if (!ledger) {
        missing.add(bill.categoryCode);
        continue;
      }
      const costCentre = bill.costCentreCode
        ? (centres.get(bill.costCentreCode) ?? bill.costCentreCode)
        : null;
      const key = `${ledger}|${costCentre ?? ''}`;
      const entry = grouped.get(key) ?? { ledger, costCentre, amount: 0n };
      entry.amount += amount;
      grouped.set(key, entry);
    }
    const debits = [...grouped.values()];
    const debitTotal = debits.reduce((acc, d) => acc + d.amount, 0n);
    if (missing.size === 0 && debitTotal !== (claim.paidPaise ?? 0n)) {
      throw new ConflictError('errors.expenses.tallyMismatch');
    }
    total += debitTotal;
    vouchers.push({
      type: claim.route === 'salary' ? 'Journal' : 'Payment',
      number: claim.serial!,
      date: paidOn,
      narration: `Expense claim ${claim.serial}${claim.route === 'salary' ? ' paid with salary' : ''}`,
      debits,
      creditLedger: credit ?? '',
    });
  }
  for (const [, source] of [...sources].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const added = await source(s, input, {
      ledgerOn: (key, date) => mappingOn(mappings, key, date),
      costCentreName: (code) => centres.get(code) ?? code,
    });
    for (const key of added.missing) missing.add(key);
    for (const voucher of added.vouchers) {
      total += voucher.debits.reduce((acc, d) => acc + d.amount, 0n);
      vouchers.push(voucher);
    }
  }
  if (missing.size > 0) return { status: 'unmapped', missing: [...missing].sort() };
  const company = entity.tradeName || entity.legalName;
  await s.audit({
    action: 'expenses.export.tally',
    entityType: AUDIT.export,
    entityId: randomUUID(),
    metadata: {
      from: input.from,
      to: input.to,
      claims: claims.length,
      vouchers: vouchers.length,
      total: total.toString(),
    },
  });
  return {
    status: 'ready',
    xml: tallyFile(company, vouchers),
    fileName: `expense-vouchers-${input.from}-${input.to}.xml`,
    claims: vouchers.length,
    totalPaise: total.toString(),
    company,
  };
}
