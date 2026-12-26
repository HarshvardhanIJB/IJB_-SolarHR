import { and, desc, eq, inArray, notInArray, or, sql } from '@solarhr/db/orm';
import { documentVersions, expenseBills, expenseClaims } from '@solarhr/db';
import { ConflictError, ValidationError, hasPermission, type ScopedSession } from '@solarhr/core';
import type { ClaimStatus } from './constants';
import { expensePermissions as p } from './permissions';
import { EDITABLE } from './pure';
import { claimsResource } from './resources';
import type { ClaimRow } from './trail';

/*
 * The same bill claimed twice: the same file (its hash), or the same vendor, bill number, date and
 * amount, by anyone in the company. Never a silent block: the claimant and the approver are shown
 * what matches and the claimant says why the bill goes on. The earlier claim is named only to one
 * who may read it; to everyone else it was "claimed before". Another module that pays bills (petty
 * cash) registers itself as a second place to look.
 */

/** A claim in these states claims nothing, so its bills count for nothing. */
const NOTHING_CLAIMED = ['draft', 'withdrawn', 'rejected'];

export interface BillToCheck {
  sha256: string | null;
  vendor: string;
  billNumber: string | null;
  billDate: string;
  amountPaise: bigint;
}

export interface BillMatch {
  source: 'claim' | 'voucher';
  match: 'file' | 'details';
  /** The claim, when the viewer may be told which; null reads "claimed before". */
  claimId: string | null;
  label: string | null;
}

export type DuplicateSource = (
  s: ScopedSession,
  bill: BillToCheck,
) => Promise<{ match: 'file' | 'details'; label: string; mayName: boolean }[]>;

const sources: DuplicateSource[] = [];

export function registerBillDuplicateSource(source: DuplicateSource): void {
  if (!sources.includes(source)) sources.push(source);
}

/** Letters and digits only, lower case: "INV/12-A" and "inv 12a" are one number. */
export const billKey = (text: string | null): string =>
  (text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const keySql = (column: unknown) => sql`lower(regexp_replace(${column}, '[^[:alnum:]]+', '', 'g'))`;

/** The hash of the latest version of each bill file. */
export async function fileHashes(
  s: ScopedSession,
  documentIds: readonly (string | null)[],
): Promise<Map<string, string>> {
  const ids = documentIds.filter((id): id is string => id !== null);
  if (ids.length === 0) return new Map();
  const rows = await s.tx
    .select({ documentId: documentVersions.documentId, sha256: documentVersions.sha256 })
    .from(documentVersions)
    .where(
      and(eq(documentVersions.orgId, s.actor.orgId), inArray(documentVersions.documentId, ids)),
    )
    .orderBy(desc(documentVersions.versionNo));
  const out = new Map<string, string>();
  for (const row of rows) if (!out.has(row.documentId)) out.set(row.documentId, row.sha256);
  return out;
}

type BillLine = typeof expenseBills.$inferSelect;

interface Found {
  billId: string;
  claimId: string;
  serial: string | null;
  lineNo: number;
  status: string;
  submittedAt: Date | null;
  vendor: string;
  billNumber: string | null;
  billDate: string;
  amountPaise: bigint;
  documentId: string | null;
}

const found = {
  billId: expenseBills.id,
  claimId: expenseBills.claimId,
  serial: expenseClaims.serial,
  lineNo: expenseBills.lineNo,
  status: expenseClaims.status,
  submittedAt: expenseClaims.submittedAt,
  vendor: expenseBills.vendor,
  billNumber: expenseBills.billNumber,
  billDate: expenseBills.billDate,
  amountPaise: expenseBills.amountPaise,
  documentId: expenseBills.documentId,
};

const sameDetails = (
  a: Pick<BillToCheck, 'vendor' | 'billNumber' | 'billDate' | 'amountPaise'>,
  b: Pick<Found, 'vendor' | 'billNumber' | 'billDate' | 'amountPaise'>,
) =>
  billKey(a.billNumber) !== '' &&
  billKey(a.billNumber) === billKey(b.billNumber) &&
  billKey(a.vendor) === billKey(b.vendor) &&
  a.billDate === b.billDate &&
  a.amountPaise === b.amountPaise;

/**
 * What each bill of a claim matches: lines claimed before it (on any claim handed in earlier, or
 * higher up this one) and whatever the other registered sources hold.
 */
export async function claimDuplicates(
  s: ScopedSession,
  claim: ClaimRow,
  bills: readonly BillLine[],
): Promise<Map<string, BillMatch[]>> {
  const out = new Map<string, BillMatch[]>();
  if (bills.length === 0) return out;
  const hashes = await fileHashes(
    s,
    bills.map((b) => b.documentId),
  );
  const elsewhere = and(
    eq(expenseBills.orgId, s.actor.orgId),
    notInArray(expenseClaims.status, NOTHING_CLAIMED),
    sql`${expenseBills.claimId} <> ${claim.id}`,
    sql`${expenseBills.lineStatus} <> 'rejected'`,
  );
  // By number first: it narrows far better than date and amount, and a bill without one never matches.
  const numbers = [...new Set(bills.map((b) => billKey(b.billNumber)).filter(Boolean))];
  const byDetails: Found[] =
    numbers.length === 0
      ? []
      : await s.tx
          .select(found)
          .from(expenseBills)
          .innerJoin(expenseClaims, eq(expenseClaims.id, expenseBills.claimId))
          .where(
            and(
              elsewhere,
              inArray(keySql(expenseBills.billNumber), numbers),
              or(
                ...bills.map((b) =>
                  and(
                    eq(expenseBills.billDate, b.billDate),
                    eq(expenseBills.amountPaise, b.amountPaise),
                  ),
                ),
              ),
            ),
          );
  const sha = [...new Set(hashes.values())];
  const byFile: (Found & { sha256: string })[] =
    sha.length === 0
      ? []
      : await s.tx
          .select({ ...found, sha256: documentVersions.sha256 })
          .from(documentVersions)
          .innerJoin(expenseBills, eq(expenseBills.documentId, documentVersions.documentId))
          .innerJoin(expenseClaims, eq(expenseClaims.id, expenseBills.claimId))
          .where(
            and(
              eq(documentVersions.orgId, s.actor.orgId),
              inArray(documentVersions.sha256, sha),
              // The file a bill has now, not one it replaced.
              sql`not exists (select 1 from document_versions newer
                where newer.document_id = ${documentVersions.documentId}
                  and newer.version_no > ${documentVersions.versionNo})`,
              elsewhere,
            ),
          );
  // Once a claim is handed in, only what was handed in before it counts as claimed before it.
  // One still being written, or sent back to be written again, is checked against everything.
  const mine = EDITABLE.includes(claim.status as ClaimStatus) ? null : claim.submittedAt;
  const earlier = (other: Found) =>
    mine === null || other.submittedAt === null || other.submittedAt <= mine;

  const hits = new Map<string, { other: Found; match: BillMatch['match'] }[]>();
  const add = (billId: string, other: Found, match: BillMatch['match']) => {
    const list = hits.get(billId) ?? [];
    if (!list.some((h) => h.other.billId === other.billId)) list.push({ other, match });
    hits.set(billId, list);
  };
  const sorted = [...bills].sort((a, b) => a.lineNo - b.lineNo);
  for (const bill of sorted) {
    const hash = bill.documentId ? hashes.get(bill.documentId) : undefined;
    for (const other of byFile) {
      if (other.sha256 === hash && earlier(other)) add(bill.id, other, 'file');
    }
    for (const other of byDetails) {
      if (sameDetails(bill, other) && earlier(other)) add(bill.id, other, 'details');
    }
    // Twice on one claim: the lower line is the one that repeats.
    for (const above of sorted) {
      if (above.lineNo >= bill.lineNo || above.lineStatus === 'rejected') continue;
      const match =
        hash && above.documentId && hashes.get(above.documentId) === hash
          ? 'file'
          : sameDetails(bill, above)
            ? 'details'
            : null;
      if (match) {
        add(
          bill.id,
          {
            ...above,
            billId: above.id,
            serial: claim.serial,
            status: claim.status,
            submittedAt: claim.submittedAt,
          },
          match,
        );
      }
    }
  }

  const otherClaims = [...new Set([...hits.values()].flat().map((h) => h.other.claimId))].filter(
    (id) => id !== claim.id,
  );
  const readable = await claimsReadable(s, otherClaims);
  readable.add(claim.id);
  for (const [billId, list] of hits) {
    out.set(
      billId,
      list.map(({ other, match }) => {
        const named = readable.has(other.claimId);
        return {
          source: 'claim',
          match,
          claimId: named ? other.claimId : null,
          label: named ? `${other.serial ?? ''} · ${other.lineNo}`.trim() : null,
        };
      }),
    );
  }
  for (const bill of sorted) {
    for (const source of sources) {
      const matches = await source(s, {
        sha256: bill.documentId ? (hashes.get(bill.documentId) ?? null) : null,
        vendor: bill.vendor,
        billNumber: bill.billNumber,
        billDate: bill.billDate,
        amountPaise: bill.amountPaise,
      });
      if (matches.length === 0) continue;
      out.set(bill.id, [
        ...(out.get(bill.id) ?? []),
        ...matches.map((m) => ({
          source: 'voucher' as const,
          match: m.match,
          claimId: null,
          label: m.mayName ? m.label : null,
        })),
      ]);
    }
  }
  return out;
}

/** Which of these claims the viewer may read: their own, and those in their read scope. */
async function claimsReadable(s: ScopedSession, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const me = s.actor.userId;
  const scope = hasPermission(s.actor, p['expenses.claim.read'])
    ? await s.where(claimsResource, p['expenses.claim.read'])
    : sql`false`;
  const rows = await s.tx
    .select({ id: expenseClaims.id })
    .from(expenseClaims)
    .where(
      and(
        eq(expenseClaims.orgId, s.actor.orgId),
        inArray(expenseClaims.id, ids),
        me
          ? or(scope, eq(expenseClaims.claimantUserId, me), eq(expenseClaims.raisedBy, me))
          : scope,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * Two people handing in the same bill at once see each other, whether on claims or in petty cash:
 * a lock per file and per bill number, taken in one order, held to the end of the transaction.
 */
export async function lockBillKeys(
  s: ScopedSession,
  bills: readonly { sha256: string | null; billNumber: string | null }[],
): Promise<void> {
  const keys = [
    ...new Set(
      bills.flatMap((b) => [
        ...(b.sha256 ? [`file:${b.sha256}`] : []),
        ...(billKey(b.billNumber) ? [`number:${billKey(b.billNumber)}`] : []),
      ]),
    ),
  ].sort();
  for (const key of keys) {
    await s.tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`bill:${s.actor.orgId}:${key}`}, 0))`,
    );
  }
}

export async function lockBillsForSubmit(
  s: ScopedSession,
  bills: readonly BillLine[],
): Promise<void> {
  const hashes = await fileHashes(
    s,
    bills.map((b) => b.documentId),
  );
  await lockBillKeys(
    s,
    bills.map((b) => ({
      sha256: b.documentId ? (hashes.get(b.documentId) ?? null) : null,
      billNumber: b.billNumber,
    })),
  );
}

export const REASON_MIN = 5;
export const REASON_MAX = 300;

export function checkDuplicateReason(text: string): string {
  const reason = text.trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    throw new ValidationError('errors.expenses.duplicateReasonLength');
  }
  return reason;
}

/** Submitting needs a reason on every bill that matches something claimed before. */
export function requireReasons(
  bills: readonly BillLine[],
  matches: ReadonlyMap<string, BillMatch[]>,
): void {
  if (bills.some((b) => (matches.get(b.id)?.length ?? 0) > 0 && !b.duplicateReason)) {
    throw new ConflictError('errors.expenses.duplicateReasonNeeded');
  }
}
