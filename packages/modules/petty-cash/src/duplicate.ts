import { and, desc, eq, inArray, ne, notInArray, sql } from '@solarhr/db/orm';
import {
  documentVersions,
  expenseBills,
  expenseClaims,
  type pettyCashDrafts,
  pettyCashFloats,
  pettyCashVouchers,
  type PettyFlag,
} from '@solarhr/db';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import type { DuplicateSource } from '@solarhr/module-expenses';
import { pettyCashPermissions as p } from './permissions';
import { floatsResource } from './resources';
import { billNumberKey, partyKey, voucherLabel } from './pure/cash';

/*
 * The same bill may not be paid twice. A voucher's bill is looked for on expense claims and on
 * other vouchers: the same file (its hash), or the same bill number with the same amount or the
 * same payee. Expenses has no such check of its own to call, so it lives here and only reads the
 * expense tables; an expense claim made after the voucher is not flagged on the expense screens.
 * A match reveals only the other claim's or voucher's number.
 */

export interface BillFacts {
  documentId: string | null;
  billNumber: string | null;
  party: string;
  amountPaise: bigint;
}

/** Claims in these states pay nothing, so their bills count for nothing. */
const DEAD_CLAIMS = ['draft', 'rejected', 'withdrawn'];

export async function billHash(s: ScopedSession, documentId: string | null) {
  if (!documentId) return null;
  const [row] = await s.tx
    .select({ sha256: documentVersions.sha256 })
    .from(documentVersions)
    .where(
      and(eq(documentVersions.orgId, s.actor.orgId), eq(documentVersions.documentId, documentId)),
    )
    .orderBy(desc(documentVersions.versionNo))
    .limit(1);
  return row?.sha256 ?? null;
}

const numberKeySql = (column: unknown) =>
  sql`lower(regexp_replace(${column}, '[^[:alnum:]]+', '', 'g'))`;

async function voucherMatches(s: ScopedSession, where: ReturnType<typeof sql>) {
  return s.tx
    .select({
      code: pettyCashFloats.code,
      fyLabel: pettyCashVouchers.fyLabel,
      id: pettyCashVouchers.id,
      floatId: pettyCashVouchers.floatId,
      date: pettyCashVouchers.postingDate,
      number: pettyCashVouchers.number,
      party: pettyCashVouchers.party,
      amount: pettyCashVouchers.amountPaise,
    })
    .from(pettyCashVouchers)
    .innerJoin(pettyCashFloats, eq(pettyCashFloats.id, pettyCashVouchers.floatId))
    .where(
      and(
        eq(pettyCashVouchers.orgId, s.actor.orgId),
        eq(pettyCashVouchers.source, 'manual'),
        eq(pettyCashVouchers.type, 'payment'),
        // A cancelled voucher paid nothing.
        sql`not exists (select 1 from petty_cash_vouchers r where r.reverses_voucher_id = ${pettyCashVouchers.id})`,
        where,
      ),
    );
}

async function expenseMatches(s: ScopedSession, where: ReturnType<typeof sql>) {
  return s.tx
    .select({
      claimId: expenseClaims.id,
      serial: expenseClaims.serial,
      vendor: expenseBills.vendor,
      amount: expenseBills.amountPaise,
    })
    .from(expenseBills)
    .innerJoin(expenseClaims, eq(expenseClaims.id, expenseBills.claimId))
    .where(
      and(
        eq(expenseBills.orgId, s.actor.orgId),
        notInArray(expenseClaims.status, DEAD_CLAIMS),
        ne(expenseBills.lineStatus, 'rejected'),
        where,
      ),
    );
}

/** A bill to look for: any of its file's hash and its number; the amount and payee go with the number. */
export interface BillKey {
  /** SHA-256 of the file, as core documents store it. */
  sha256: string | null;
  billNumber: string | null;
  amountPaise: bigint;
  payee: string;
}

export interface PayingVoucher {
  voucherId: string;
  floatId: string;
  /** e.g. PUN1/26-27/0007 */
  label: string;
  postingDate: string;
  amountPaise: bigint;
  match: PettyFlag['match'];
}

/** Takes a transaction lock on the bill (by file and by number) so two posting it at once see each other. */
async function lockBill(s: ScopedSession, hash: string | null, number: string): Promise<void> {
  for (const key of [hash ? `file:${hash}` : null, number ? `number:${number}` : null]) {
    if (key) {
      await s.tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`pettycash:${s.actor.orgId}:${key}`}, 0))`,
      );
    }
  }
}

/**
 * The petty cash vouchers that already paid this bill: the same file, or the same bill number with
 * the same amount or payee. Cancelled vouchers do not count. It reads across every float of the
 * organisation and names no one, so a package that checks expense claims (WP-41) may call it in
 * the claimant's transaction. The caller decides who sees the answer.
 */
export async function vouchersPayingBill(
  s: ScopedSession,
  bill: BillKey,
): Promise<PayingVoucher[]> {
  const number = bill.billNumber ? billNumberKey(bill.billNumber) : '';
  await lockBill(s, bill.sha256, number);
  const found = new Map<string, PayingVoucher>();
  const add = (
    v: Awaited<ReturnType<typeof voucherMatches>>[number],
    match: PettyFlag['match'],
  ) => {
    if (found.has(v.id)) return;
    found.set(v.id, {
      voucherId: v.id,
      floatId: v.floatId,
      label: voucherLabel(v.code, v.fyLabel, v.number),
      postingDate: v.date,
      amountPaise: v.amount,
      match,
    });
  };
  if (bill.sha256) {
    for (const v of await voucherMatches(
      s,
      sql`${pettyCashVouchers.billSha256} = ${bill.sha256}`,
    )) {
      add(v, 'file');
    }
  }
  if (number) {
    const payee = partyKey(bill.payee);
    for (const v of await voucherMatches(
      s,
      sql`${numberKeySql(pettyCashVouchers.billNumber)} = ${number}`,
    )) {
      if (v.amount === bill.amountPaise || partyKey(v.party) === payee) add(v, 'number');
    }
  }
  return [...found.values()];
}

/**
 * The vouchers that paid a bill now being claimed: the same file, or vendor, number, day and amount
 * (the claim screens' rule). Takes no lock: it is also run when a claim is only read. A voucher is
 * named only to one who may see its float.
 */
export const vouchersForClaim: DuplicateSource = async (s, bill) => {
  const found = new Map<string, { floatId: string; match: 'file' | 'details'; label: string }>();
  const add = (
    v: Awaited<ReturnType<typeof voucherMatches>>[number],
    match: 'file' | 'details',
  ) => {
    if (!found.has(v.id)) {
      const label = voucherLabel(v.code, v.fyLabel, v.number);
      found.set(v.id, { floatId: v.floatId, match, label });
    }
  };
  if (bill.sha256) {
    for (const v of await voucherMatches(
      s,
      sql`${pettyCashVouchers.billSha256} = ${bill.sha256}`,
    )) {
      add(v, 'file');
    }
  }
  const number = bill.billNumber ? billNumberKey(bill.billNumber) : '';
  if (number) {
    for (const v of await voucherMatches(
      s,
      sql`${numberKeySql(pettyCashVouchers.billNumber)} = ${number}
        and ${pettyCashVouchers.txnDate} = ${bill.billDate}
        and ${pettyCashVouchers.amountPaise} = ${bill.amountPaise}`,
    )) {
      if (partyKey(v.party) === partyKey(bill.vendor)) add(v, 'details');
    }
  }
  if (found.size === 0) return [];
  const floatIds = [...new Set([...found.values()].map((f) => f.floatId))];
  const seen = hasPermission(s.actor, p['pettycash.float.read'])
    ? await s.tx
        .select({ id: pettyCashFloats.id })
        .from(pettyCashFloats)
        .where(
          and(
            await s.where(floatsResource, p['pettycash.float.read']),
            inArray(pettyCashFloats.id, floatIds),
          ),
        )
    : [];
  const readable = new Set(seen.map((f) => f.id));
  return [...found.values()].map((f) => ({
    match: f.match,
    label: f.label,
    mayName: readable.has(f.floatId),
  }));
};

/**
 * Where a voucher's bill appears already: on other vouchers, and on expense claims (only read;
 * expenses has no check of its own to call).
 */
export async function findDuplicates(s: ScopedSession, bill: BillFacts): Promise<PettyFlag[]> {
  const hash = await billHash(s, bill.documentId);
  const number = bill.billNumber ? billNumberKey(bill.billNumber) : '';
  const found = new Map<string, PettyFlag>();
  const add = (source: PettyFlag['source'], ref: string, match: PettyFlag['match']) => {
    const key = `${source}:${ref}`;
    if (!found.has(key)) found.set(key, { code: 'duplicate_bill', source, ref, match });
  };

  for (const v of await vouchersPayingBill(s, {
    sha256: hash,
    billNumber: bill.billNumber,
    amountPaise: bill.amountPaise,
    payee: bill.party,
  })) {
    add('voucher', v.label, v.match);
  }
  if (hash) {
    const sameFile = (column: unknown) =>
      sql`exists (select 1 from document_versions dv where dv.document_id = ${column} and dv.sha256 = ${hash})`;
    for (const c of await expenseMatches(s, sameFile(expenseBills.documentId))) {
      add('expense', c.serial ?? c.claimId.slice(0, 8), 'file');
    }
  }
  if (number) {
    const payee = partyKey(bill.party);
    for (const c of await expenseMatches(
      s,
      sql`${numberKeySql(expenseBills.billNumber)} = ${number}`,
    )) {
      if (c.amount === bill.amountPaise || partyKey(c.vendor) === payee) {
        add('expense', c.serial ?? c.claimId.slice(0, 8), 'number');
      }
    }
  }
  return [...found.values()];
}

/** True when `now` names a match the approver was not shown. */
export function newFlags(now: readonly PettyFlag[], seen: readonly PettyFlag[]): boolean {
  const known = new Set(seen.map((f) => `${f.source}:${f.ref}`));
  return now.some((f) => !known.has(`${f.source}:${f.ref}`));
}

export type DraftRow = typeof pettyCashDrafts.$inferSelect;
