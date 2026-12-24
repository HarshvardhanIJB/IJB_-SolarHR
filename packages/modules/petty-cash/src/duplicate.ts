import { and, desc, eq, ne, notInArray, sql } from '@solarhr/db/orm';
import {
  documentVersions,
  expenseBills,
  expenseClaims,
  type pettyCashDrafts,
  pettyCashFloats,
  pettyCashVouchers,
  type PettyFlag,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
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
      fyStart: pettyCashVouchers.fyStart,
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

/**
 * Where this bill appears already. Takes a transaction lock on the bill (by file and by number) so
 * two floats posting the same one at once see each other.
 */
export async function findDuplicates(s: ScopedSession, bill: BillFacts): Promise<PettyFlag[]> {
  const hash = await billHash(s, bill.documentId);
  const number = bill.billNumber ? billNumberKey(bill.billNumber) : '';
  for (const key of [hash ? `file:${hash}` : null, number ? `number:${number}` : null]) {
    if (key) {
      await s.tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`pettycash:${s.actor.orgId}:${key}`}, 0))`,
      );
    }
  }

  const found = new Map<string, PettyFlag>();
  const add = (source: PettyFlag['source'], ref: string, match: PettyFlag['match']) => {
    const key = `${source}:${ref}`;
    if (!found.has(key)) found.set(key, { code: 'duplicate_bill', source, ref, match });
  };

  if (hash) {
    const sameFile = (column: unknown) =>
      sql`exists (select 1 from document_versions dv where dv.document_id = ${column} and dv.sha256 = ${hash})`;
    for (const v of await voucherMatches(s, sql`${pettyCashVouchers.billSha256} = ${hash}`)) {
      add('voucher', voucherLabel(v.code, v.fyStart, v.number), 'file');
    }
    for (const c of await expenseMatches(s, sameFile(expenseBills.documentId))) {
      add('expense', c.serial ?? c.claimId.slice(0, 8), 'file');
    }
  }
  if (number) {
    const payee = partyKey(bill.party);
    for (const v of await voucherMatches(
      s,
      sql`${numberKeySql(pettyCashVouchers.billNumber)} = ${number}`,
    )) {
      if (v.amount === bill.amountPaise || partyKey(v.party) === payee) {
        add('voucher', voucherLabel(v.code, v.fyStart, v.number), 'number');
      }
    }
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
