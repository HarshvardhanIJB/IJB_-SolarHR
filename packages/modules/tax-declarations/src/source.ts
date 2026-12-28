import { and, eq, sql } from '@solarhr/db/orm';
import { taxWindows } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { joiningDeclarationYears } from '@solarhr/module-onboarding';
import type { TaxDeclarationSource } from '@solarhr/module-payroll-run';
import { AUDIT } from './constants';
import { delegated } from './context';
import { inForceOf, type VersionFacts } from './declarations';
import { declaredTaxOf, openAmount, type Decision } from './items';
import { packRulesOn, ruleBook } from './pack';
import { proofsOnlyOn } from './pure';
import { activeWindow } from './windows';

/*
 * What a pay run reads: for a person and the tax year of the payment, the latest submitted version
 * on the day it computes (the joining declaration in the joining year until there is one), with what
 * payroll accepted, and the month from which only that counts.
 *
 * The rows are read through two database functions that check the signed-in user themselves
 * (migration guards): the pay rows for whoever may prepare a run that pays the person or their final
 * settlement, the person or a verifier, and the identifiers a stale run is told by for whoever may
 * read a run. A refusal is never "nothing declared": the run is told, and blocks the person or says so.
 */

type PayRow = {
  kind: 'allowed' | 'version' | 'decision';
  id: string | null;
  seq: number;
  item_key: string | null;
  label: string | null;
  sealed: string | null;
  reopen_id: string | null;
} & Record<string, unknown>;

type Marker = { person_id: string; kind: 'version' | 'decision'; id: string } & Record<
  string,
  unknown
>;

const idList = (ids: readonly string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;

/** Null: the database refused the signed-in user. */
async function payRows(
  s: ScopedSession,
  personId: string,
  taxYear: string,
): Promise<{ versions: VersionFacts[]; decisions: Map<string, PayRow> } | null> {
  const { rows } = await s.tx.execute<PayRow>(
    sql`select * from tax_pay_rows(${s.actor.orgId}::uuid, ${personId}::uuid, ${taxYear})`,
  );
  if (!rows.some((r) => r.kind === 'allowed')) return null;
  const versions = rows
    .filter((r) => r.kind === 'version')
    .sort((a, b) => a.seq - b.seq)
    .map((r) => ({
      id: r.id!,
      versionNo: r.seq,
      status: 'submitted',
      regime: r.label,
      dataEnc: r.sealed,
      reopenId: r.reopen_id,
      submittedAt: null,
    }));
  // The highest-numbered decision on each item stands.
  const decisions = new Map<string, PayRow>();
  for (const row of rows.filter((r) => r.kind === 'decision').sort((a, b) => a.seq - b.seq))
    decisions.set(row.item_key!, row);
  return { versions, decisions };
}

export const declarationSource: TaxDeclarationSource = {
  declarationFor: async (s, query) => {
    // The run has settled which year the payment is in; the pack gives that year's heads. A pack that
    // cannot be read fails the run: it never becomes "nothing declared".
    const version = packRulesOn(await ruleBook(s), query.payDate);
    if (!version) throw new Error(`no income-tax rules on ${query.payDate}`);
    const rules = { ...query.taxYear, heads: version.heads };
    const read = await payRows(s, query.personId, rules.label);
    if (!read) return 'withheld';
    const inForce = await inForceOf(s, query.personId, rules, read.versions, {
      ...(query.unseen ? { unseen: true } : {}),
    });
    if (!inForce) return null;
    // The joining declaration was audited as it was read; a submitted version is audited here.
    if (inForce.versionId && !query.unseen)
      await s.audit({
        action: 'reveal',
        entityType: AUDIT.declaration,
        entityId: inForce.versionId,
        metadata: { reason: 'Tax set-up for a payroll run' },
      });
    const decisions = new Map<string, Pick<Decision, 'outcome' | 'amount' | 'basis'>>();
    for (const [item, row] of read.decisions)
      decisions.set(item, {
        outcome: row.label as Decision['outcome'],
        ...(await openAmount(s, row.sealed)),
      });
    const window = await activeWindow(s, rules.label);
    const windowMonth = window ? Number(window.verifiedOnlyFrom.slice(5, 7)) : undefined;
    return declaredTaxOf({
      regime: inForce.regime,
      data: inForce.data,
      decisions,
      notCounted: inForce.notCounted,
      proofsOnly: proofsOnlyOn(
        rules.start,
        query.payDate,
        windowMonth ?? query.policyProofsFromMonth,
      ),
      regimeReopened: inForce.regimeReopened,
      ...(windowMonth !== undefined ? { proofsFromMonth: windowMonth } : {}),
    });
  },

  coveredPeople: async (s, { personIds, taxYear }) => {
    if (personIds.length === 0) return new Set<string>();
    const { rows } = await s.tx.execute<Marker>(
      sql`select * from tax_run_markers(${s.actor.orgId}::uuid, ${taxYear.label}, ${idList(personIds)})`,
    );
    return new Set(rows.filter((r) => r.kind === 'version').map((r) => r.person_id));
  },

  signatures: async (s, { personIds, taxYear }) => {
    const out = new Map<string, string>();
    if (personIds.length === 0) return out;
    const { rows } = await s.tx.execute<Marker>(
      sql`select * from tax_run_markers(${s.actor.orgId}::uuid, ${taxYear.label}, ${idList(personIds)})`,
    );
    const [window] = await s.tx
      .select({ id: taxWindows.id })
      .from(taxWindows)
      .where(
        and(
          eq(taxWindows.orgId, s.actor.orgId),
          eq(taxWindows.taxYear, taxYear.label),
          eq(taxWindows.status, 'active'),
        ),
      );
    // A joining declaration of this year is read through the window too (no amount is opened).
    const joining = await joiningDeclarationYears(delegated(s, ['onboarding.case.read']), [
      ...personIds,
    ]);
    for (const personId of personIds) {
      const mine = rows.filter((r) => r.person_id === personId);
      const version = mine.find((r) => r.kind === 'version')?.id;
      const decisions = mine
        .filter((r) => r.kind === 'decision')
        .map((r) => r.id)
        .sort();
      const joinedThisYear = window !== undefined && joining.get(personId)?.start === taxYear.start;
      if (!version && decisions.length === 0 && !joinedThisYear) continue;
      out.set(personId, [version ?? '', window?.id ?? '', ...decisions].join('|'));
    }
    return out;
  },
};
