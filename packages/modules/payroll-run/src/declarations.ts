import type { ScopedSession } from '@solarhr/core';

/*
 * The seam to the yearly tax declaration: one source of "the declaration for this person and tax
 * year", registered by the tax-declarations module when it is imported. This package knows nothing
 * of it. With none registered (or none for a person) the run reads the joining declaration as
 * before. What counts, what is verified and whether a regime may change is the source's business;
 * the engine still applies the pack to whatever it is given.
 */

export interface DeclaredClaim {
  /** Annual amounts in paise. `verified` is what payroll accepted on proof (absent: nothing yet). */
  declared: bigint;
  verified?: bigint;
}

export interface DeclaredTax {
  /** Null: nothing chosen, the pack's default regime applies. */
  regime: 'new' | 'old' | null;
  /** Payroll reopened the locked regime: the engine is not held to the one applied so far. */
  regimeReopened: boolean;
  /** Deduction head (`claim_<head>` of the income_tax pack) to its claim. */
  claims: Record<string, DeclaredClaim>;
  rent: {
    from: string;
    to: string;
    monthlyRent: bigint;
    city: string;
    verified?: boolean;
  }[];
  selfOccupiedInterest: DeclaredClaim | null;
  previousEmployers: {
    grossSalary: bigint;
    exemptions: bigint;
    professionalTax: bigint;
    tds: bigint;
  }[];
  parentsSenior: boolean;
  /** Calendar month (1–12) from which only verified amounts count; absent: the payroll policy's. */
  proofsFromMonth?: number;
}

export interface DeclarationQuery {
  personId: string;
  /** The income_tax pack's tax year of the payment. */
  taxYear: { start: string; end: string; label: string };
  payDate: string;
  /** The payroll policy's proof month, for when the source has no cut-off of its own. */
  policyProofsFromMonth?: number;
  /**
   * The reading goes to no person (a recount that keeps only a hash of it): the source writes no
   * "reveal" for it, as nothing is revealed.
   */
  unseen?: boolean;
}

/**
 * `withheld`: the source may not show the signed-in user this person's declaration. It is not
 * "nothing declared": a run being computed blocks that person, a preview says so.
 */
export type DeclarationAnswer = DeclaredTax | 'withheld' | null;

export interface TaxDeclarationSource {
  /** Null: the source has nothing for the person this year. */
  declarationFor(s: ScopedSession, query: DeclarationQuery): Promise<DeclarationAnswer>;
  /** Of these people, those with a declaration for the tax year (no amounts are read). */
  coveredPeople(
    s: ScopedSession,
    query: { personIds: readonly string[]; taxYear: { start: string; label: string } },
  ): Promise<ReadonlySet<string>>;
  /**
   * For each person with something for the tax year, a marker that changes whenever what a run would
   * read changes (ids only, no amounts): a computed run that read an older one is stale.
   */
  signatures(
    s: ScopedSession,
    query: { personIds: readonly string[]; taxYear: { start: string; label: string } },
  ): Promise<ReadonlyMap<string, string>>;
}

let registered: TaxDeclarationSource | null = null;

export function registerTaxDeclarationSource(source: TaxDeclarationSource): void {
  registered = source;
}

export function taxDeclarationSource(): TaxDeclarationSource | null {
  return registered;
}

export function resetTaxDeclarationSource(): void {
  registered = null;
}
