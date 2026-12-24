import { and, asc, eq, inArray, isNull } from '@solarhr/db/orm';
import { documentVersions, documents, taxProofDecisions, taxProofs } from '@solarhr/db';
import { getFieldCipher, type ScopedSession } from '@solarhr/core';
import type { DeclaredClaim, DeclaredTax } from '@solarhr/module-payroll-run';
import { SEAL } from './constants';
import type { DeclarationData } from './data';
import { HOME_LOAN_ITEM, PREVIOUS_ITEM, itemKindOf, rentItemKey, type ItemKind } from './pure';

/*
 * The items of a declaration that need proof, what payroll decided about each, and what the pay
 * engine is given from the two. The rule throughout: until the cut-off the declared figure counts;
 * from it, only what was accepted, and an item nobody accepted counts as nothing. An earlier
 * employer's salary always counts (it only adds to the tax); its tax credit and exemptions need
 * proof like any claim.
 */

export interface DeclarationItem {
  key: string;
  kind: ItemKind;
  /** Annual paise; for rent, the rent of one month; for an earlier employer, the tax deducted. */
  declared: bigint;
  rent?: { from: string; to: string; city: string };
  /** An earlier employer's other figures that need the same proof, where declared. */
  parts?: { key: StatementPart; declared: bigint }[];
}

export type StatementPart = 'exemptions' | 'professionalTax';

export function itemsOf(data: DeclarationData): DeclarationItem[] {
  const out: DeclarationItem[] = [];
  for (const key of Object.keys(data.claims).sort()) {
    const declared = BigInt(data.claims[key]!);
    if (declared > 0n) out.push({ key, kind: itemKindOf(key), declared });
  }
  if (data.homeLoanInterest && BigInt(data.homeLoanInterest) > 0n)
    out.push({ key: HOME_LOAN_ITEM, kind: 'home_loan', declared: BigInt(data.homeLoanInterest) });
  for (const line of data.rent)
    out.push({
      key: rentItemKey(line),
      kind: 'rent',
      declared: BigInt(line.monthlyRent),
      rent: { from: line.from, to: line.to, city: line.city },
    });
  if (data.previousEmployer) {
    const statement = data.previousEmployer;
    out.push({
      key: PREVIOUS_ITEM,
      kind: 'previous_employer',
      declared: BigInt(statement.taxDeducted),
      parts: (['exemptions', 'professionalTax'] as const)
        .map((key) => ({ key, declared: BigInt(statement[key]) }))
        .filter((part) => part.declared > 0n),
    });
  }
  return out;
}

/** The earlier employer's figures a decision was made on: a change to any of them undoes it. */
export const previousBasis = (data: DeclarationData): string | null => {
  const p = data.previousEmployer;
  return p ? [p.income, p.taxDeducted, p.exemptions, p.professionalTax].join(':') : null;
};

export interface Decision {
  /** For the earlier employer only: the figures the decision was made on. */
  basis?: string;
  /** For the earlier employer only: what was accepted of its exemptions and professional tax. */
  exemptions?: bigint;
  professionalTax?: bigint;
  id: string;
  itemKey: string;
  decisionNo: number;
  outcome: 'accepted' | 'rejected';
  amount: bigint | null;
  reason: string | null;
  proofIds: string[];
  decidedBy: string;
  decidedAt: Date;
}

/** What a decision seals: the amount, and for an earlier employer what else it was about. */
export type SealedAmount = Pick<Decision, 'amount' | 'basis' | 'exemptions' | 'professionalTax'>;

/** `amount`, or for an earlier employer `amount|basis|exemptions|professionalTax`. */
export async function sealAmount(
  s: ScopedSession,
  value: {
    amount: bigint;
    previous?: { basis: string; exemptions: bigint; professionalTax: bigint };
  },
): Promise<string> {
  const { amount, previous } = value;
  return getFieldCipher().encrypt(
    previous
      ? [amount, previous.basis, previous.exemptions, previous.professionalTax].join('|')
      : String(amount),
    { orgId: s.actor.orgId, purpose: SEAL.amount },
  );
}

export async function openAmount(s: ScopedSession, sealed: string | null): Promise<SealedAmount> {
  if (!sealed) return { amount: null };
  const [amount, basis, exemptions, professionalTax] = (
    await getFieldCipher().decrypt(sealed, { orgId: s.actor.orgId, purpose: SEAL.amount })
  ).split('|');
  return {
    amount: BigInt(amount!),
    ...(basis
      ? { basis, exemptions: BigInt(exemptions!), professionalTax: BigInt(professionalTax!) }
      : {}),
  };
}

/** The latest decision on each item of each person for a tax year. */
export async function latestDecisions(
  s: ScopedSession,
  personIds: readonly string[],
  taxYear: string,
): Promise<Map<string, Map<string, Decision>>> {
  const out = new Map<string, Map<string, Decision>>();
  if (personIds.length === 0) return out;
  const rows = await s.tx
    .select()
    .from(taxProofDecisions)
    .where(
      and(
        eq(taxProofDecisions.orgId, s.actor.orgId),
        inArray(taxProofDecisions.personId, [...personIds]),
        eq(taxProofDecisions.taxYear, taxYear),
      ),
    )
    .orderBy(asc(taxProofDecisions.decisionNo));
  for (const row of rows) {
    const mine = out.get(row.personId) ?? new Map<string, Decision>();
    mine.set(row.itemKey, {
      ...(await openAmount(s, row.amountEnc)),
      id: row.id,
      itemKey: row.itemKey,
      decisionNo: row.decisionNo,
      outcome: row.outcome as Decision['outcome'],
      reason: row.reason,
      proofIds: row.proofIds,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt,
    });
    out.set(row.personId, mine);
  }
  return out;
}

export interface Proof {
  id: string;
  itemKey: string;
  documentId: string;
  versionId: string;
  fileName: string;
  uploadedAt: Date;
}

/** The proofs in place (withdrawn ones left out), by person and item. */
export async function proofsOf(
  s: ScopedSession,
  personIds: readonly string[],
  taxYear: string,
): Promise<Map<string, Map<string, Proof[]>>> {
  const out = new Map<string, Map<string, Proof[]>>();
  if (personIds.length === 0) return out;
  const rows = await s.tx
    .select({
      proof: taxProofs,
      fileName: documentVersions.fileName,
      versionId: documentVersions.id,
    })
    .from(taxProofs)
    .innerJoin(documents, eq(documents.id, taxProofs.documentId))
    // The version the employee uploaded: a later version of the document changes nothing here.
    .innerJoin(
      documentVersions,
      and(eq(documentVersions.documentId, documents.id), eq(documentVersions.versionNo, 1)),
    )
    .where(
      and(
        eq(taxProofs.orgId, s.actor.orgId),
        inArray(taxProofs.personId, [...personIds]),
        eq(taxProofs.taxYear, taxYear),
        isNull(taxProofs.removedAt),
      ),
    )
    .orderBy(asc(taxProofs.createdAt), asc(taxProofs.id));
  for (const { proof, fileName, versionId } of rows) {
    const mine = out.get(proof.personId) ?? new Map<string, Proof[]>();
    const list = mine.get(proof.itemKey) ?? [];
    list.push({
      id: proof.id,
      itemKey: proof.itemKey,
      documentId: proof.documentId,
      versionId,
      fileName,
      uploadedAt: proof.createdAt,
    });
    mine.set(proof.itemKey, list);
    out.set(proof.personId, mine);
  }
  return out;
}

const least = (a: bigint, b: bigint) => (a < b ? a : b);

/** The decisions that still stand for a declaration: see `previousBasis`. */
export function standing<D extends Pick<Decision, 'outcome' | 'basis'>>(
  data: DeclarationData,
  decisions: ReadonlyMap<string, D>,
): ReadonlyMap<string, D> {
  const previous = decisions.get(PREVIOUS_ITEM);
  if (!previous || previous.outcome !== 'accepted' || previous.basis === previousBasis(data))
    return decisions;
  const out = new Map(decisions);
  out.delete(PREVIOUS_ITEM);
  return out;
}

/** What payroll accepted of an item, capped at what is declared now (null: nothing decided). */
export function acceptedAmount(
  decision: Pick<Decision, 'outcome' | 'amount'> | undefined,
  declared: bigint,
): bigint | null {
  if (!decision) return null;
  return decision.outcome === 'accepted' ? least(decision.amount ?? 0n, declared) : 0n;
}

/** What the engine is given for one payment. */
export function declaredTaxOf(args: {
  regime: 'new' | 'old' | null;
  data: DeclarationData;
  decisions: ReadonlyMap<string, Pick<Decision, 'outcome'> & SealedAmount>;
  /** Whether this payment counts verified amounts only. */
  proofsOnly: boolean;
  regimeReopened: boolean;
  proofsFromMonth?: number;
  /** Amounts no head takes: given to the engine under their own keys, so it warns of each. */
  notCounted?: Readonly<Record<string, bigint>>;
}): DeclaredTax {
  const { data, proofsOnly } = args;
  const decisions = standing(data, args.decisions);
  const claim = (key: string, declared: bigint): DeclaredClaim => {
    const verified = acceptedAmount(decisions.get(key), declared);
    return verified === null ? { declared } : { declared, verified };
  };
  const previous = data.previousEmployer;
  const decided = decisions.get(PREVIOUS_ITEM);
  const previousAccepted = previous ? acceptedAmount(decided, BigInt(previous.taxDeducted)) : null;
  // Each figure of the statement counts up to what was accepted of it, and of what is declared.
  const proven = (accepted: bigint | undefined, declared: string) =>
    proofsOnly
      ? decided?.outcome === 'accepted'
        ? least(accepted ?? 0n, BigInt(declared))
        : 0n
      : BigInt(declared);
  return {
    regime: args.regime,
    regimeReopened: args.regimeReopened,
    claims: Object.fromEntries([
      ...Object.entries(args.notCounted ?? {}).map(([key, v]) => [key, { declared: v }] as const),
      ...Object.entries(data.claims)
        .filter(([, v]) => BigInt(v) > 0n)
        .map(([key, v]) => [key, claim(key, BigInt(v))] as const),
    ]),
    rent: data.rent.map((line) => {
      const monthly = BigInt(line.monthlyRent);
      const accepted = acceptedAmount(decisions.get(rentItemKey(line)), monthly);
      return {
        from: line.from,
        to: line.to,
        city: line.city,
        monthlyRent: proofsOnly ? (accepted ?? monthly) : monthly,
        verified: accepted !== null && accepted > 0n,
      };
    }),
    selfOccupiedInterest:
      data.homeLoanInterest && BigInt(data.homeLoanInterest) > 0n
        ? claim(HOME_LOAN_ITEM, BigInt(data.homeLoanInterest))
        : null,
    previousEmployers: previous
      ? [
          {
            grossSalary: BigInt(previous.income),
            exemptions: proven(decided?.exemptions, previous.exemptions),
            professionalTax: proven(decided?.professionalTax, previous.professionalTax),
            tds: proofsOnly ? (previousAccepted ?? 0n) : BigInt(previous.taxDeducted),
          },
        ]
      : [],
    parentsSenior: data.parentsSenior,
    ...(args.proofsFromMonth !== undefined ? { proofsFromMonth: args.proofsFromMonth } : {}),
  };
}
