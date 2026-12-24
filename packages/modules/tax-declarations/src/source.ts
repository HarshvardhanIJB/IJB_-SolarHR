import { and, eq, inArray } from '@solarhr/db/orm';
import { taxDeclarations, taxProofDecisions, taxWindows } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { joiningDeclarationYears } from '@solarhr/module-onboarding';
import type { TaxDeclarationSource } from '@solarhr/module-payroll-run';
import { AUDIT } from './constants';
import { asEngine, delegated } from './context';
import { inForceOf, versionsOf } from './declarations';
import { declaredTaxOf, latestDecisions } from './items';
import { ruleBook, taxYearRulesOn } from './pack';
import { proofsOnlyOn } from './pure';
import { activeWindow } from './windows';

/*
 * What a pay run reads: for a person and the tax year of the payment, the latest submitted version
 * on the day it computes (the joining declaration in the joining year until there is one), with what
 * payroll accepted, and the month from which only that counts. The run was allowed by its own module;
 * the rows are read under the engine flag.
 */

export const declarationSource: TaxDeclarationSource = {
  declarationFor: (s, query) =>
    asEngine(s, async () => {
      const rules = taxYearRulesOn(await ruleBook(s), query.payDate);
      if (!rules || rules.label !== query.taxYear.label) return null;
      const inForce = await inForceOf(s, query.personId, rules);
      if (!inForce) return null;
      // The joining declaration was audited as it was read; a submitted version is audited here.
      if (inForce.versionId)
        await s.audit({
          action: 'reveal',
          entityType: AUDIT.declaration,
          entityId: inForce.versionId,
          metadata: { reason: 'Tax set-up for a payroll run' },
        });
      const window = await activeWindow(s, rules.label);
      const windowMonth = window ? Number(window.verifiedOnlyFrom.slice(5, 7)) : undefined;
      const decisions = (await latestDecisions(s, [query.personId], rules.label)).get(
        query.personId,
      );
      return declaredTaxOf({
        regime: inForce.regime,
        data: inForce.data,
        decisions: decisions ?? new Map(),
        proofsOnly: proofsOnlyOn(
          rules.start,
          query.payDate,
          windowMonth ?? query.policyProofsFromMonth,
        ),
        regimeReopened: inForce.regimeReopened,
        notCounted: inForce.notCounted,
        ...(windowMonth !== undefined ? { proofsFromMonth: windowMonth } : {}),
      });
    }),

  coveredPeople: (s, { personIds, taxYear }) =>
    asEngine(s, async () => {
      if (personIds.length === 0) return new Set<string>();
      const rows = await s.tx
        .selectDistinct({ personId: taxDeclarations.personId })
        .from(taxDeclarations)
        .where(
          and(
            eq(taxDeclarations.orgId, s.actor.orgId),
            eq(taxDeclarations.taxYear, taxYear.label),
            eq(taxDeclarations.status, 'submitted'),
            inArray(taxDeclarations.personId, [...personIds]),
          ),
        );
      return new Set(rows.map((r) => r.personId));
    }),

  signatures: (s: ScopedSession, { personIds, taxYear }) =>
    asEngine(s, async () => {
      const out = new Map<string, string>();
      if (personIds.length === 0) return out;
      const versions = await versionsOf(s, personIds, taxYear.label);
      const decisions = await s.tx
        .select({ id: taxProofDecisions.id, personId: taxProofDecisions.personId })
        .from(taxProofDecisions)
        .where(
          and(
            eq(taxProofDecisions.orgId, s.actor.orgId),
            eq(taxProofDecisions.taxYear, taxYear.label),
            inArray(taxProofDecisions.personId, [...personIds]),
          ),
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
        const submitted = (versions.get(personId) ?? []).filter((v) => v.status === 'submitted');
        const mine = decisions
          .filter((d) => d.personId === personId)
          .map((d) => d.id)
          .sort();
        const joinedThisYear =
          window !== undefined && joining.get(personId)?.start === taxYear.start;
        if (submitted.length === 0 && mine.length === 0 && !joinedThisYear) continue;
        out.set(personId, [submitted.at(-1)?.id ?? '', window?.id ?? '', ...mine].join('|'));
      }
      return out;
    }),
};
