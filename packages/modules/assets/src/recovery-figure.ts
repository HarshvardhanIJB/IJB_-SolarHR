import { and, eq, inArray } from '@solarhr/db/orm';
import {
  assetClearanceLines,
  assetClearances,
  assetHoldings,
  assets,
  assetTypes,
} from '@solarhr/db';
import { NotFoundError, type ScopedSession } from '@solarhr/core';
import { policyBook, typePolicy } from './policy';
import type { ClearanceOutcome } from './pure/constants';
import { computeRecovery } from './pure/recovery';

/*
 * One thing's recovery figure from the policy, used by the exit clearance and by writing off a
 * thing somebody holds.
 */

export interface RecoveryFigure {
  computed: bigint;
  /** What the thing is worth on record: its purchase value, or the policy's for items. */
  valuePaise: bigint;
  basis: Record<string, string>;
}

export async function proposeRecovery(
  s: ScopedSession,
  input: { holdingId: string; asOf: string; outcome: ClearanceOutcome },
): Promise<RecoveryFigure> {
  const [row] = await s.tx
    .select({ holding: assetHoldings, code: assetTypes.code, asset: assets })
    .from(assetHoldings)
    .innerJoin(assetTypes, eq(assetTypes.id, assetHoldings.typeId))
    .leftJoin(assets, eq(assets.id, assetHoldings.assetId))
    .where(and(eq(assetHoldings.orgId, s.actor.orgId), eq(assetHoldings.id, input.holdingId)));
  if (!row) throw new NotFoundError();
  const policy = typePolicy(await policyBook(s), row.code, input.asOf);
  const purchased = row.asset?.purchaseValuePaise ?? null;
  const value = purchased ?? policy.replacementValuePaise * BigInt(row.holding.quantity);
  const since = row.asset?.purchaseDate ?? row.holding.issuedOn;
  const result = computeRecovery(policy, {
    purchaseValuePaise: value,
    purchasedOn: since,
    asOf: input.asOf,
    outcome: input.outcome,
  });
  return {
    computed: result.amountPaise,
    valuePaise: value,
    basis: {
      basis: policy.basis,
      method: policy.method,
      valueSource: purchased === null ? 'policy' : 'purchase',
      purchaseValuePaise: value.toString(),
      since,
      ageMonths: String(result.ageMonths),
      basisValuePaise: result.basisValuePaise.toString(),
      sharePercent: String(Number((result.share.n * 10000n) / result.share.d) / 100),
      versionId: policy.versionId,
    },
  };
}

/** A person's clearance that is being prepared or waits for approval. */
export async function openClearanceOf(s: ScopedSession, personId: string) {
  const [row] = await s.tx
    .select()
    .from(assetClearances)
    .where(
      and(
        eq(assetClearances.orgId, s.actor.orgId),
        eq(assetClearances.personId, personId),
        inArray(assetClearances.status, ['draft', 'pending']),
      ),
    );
  return row ?? null;
}

/**
 * The approved write-off of a held thing is a recovery decision like any other: it is kept as a
 * clearance of one line, which `assetRecoveriesFor` gives to the final settlement.
 */
export async function recordWriteOffRecovery(
  trusted: ScopedSession,
  input: {
    personId: string;
    holdingId: string;
    description: string;
    onDate: string;
    computedPaise: bigint;
    finalPaise: bigint;
    adjustReason: string | null;
    basis: Record<string, string>;
    note: string;
    scope: { legalEntityId: string | null; departmentId: string | null };
    preparedBy: string | null;
    approvedBy: string | null;
  },
): Promise<string> {
  const orgId = trusted.actor.orgId;
  const [clearance] = await trusted.tx
    .insert(assetClearances)
    .values({
      orgId,
      personId: input.personId,
      clearanceDate: input.onDate,
      note: input.note,
      ...input.scope,
      createdBy: input.preparedBy,
      updatedBy: input.approvedBy,
    })
    .returning({ id: assetClearances.id });
  await trusted.tx.insert(assetClearanceLines).values({
    orgId,
    clearanceId: clearance!.id,
    holdingId: input.holdingId,
    description: input.description,
    outcome: 'not_returned',
    computedPaise: input.computedPaise,
    finalPaise: input.finalPaise,
    adjustReason: input.adjustReason,
    basis: input.basis,
    createdBy: input.preparedBy,
    updatedBy: input.approvedBy,
  });
  await trusted.tx
    .update(assetClearances)
    .set({
      status: 'approved',
      totalPaise: input.finalPaise,
      submittedBy: input.preparedBy,
      submittedAt: new Date(),
      decidedBy: input.approvedBy,
      decidedAt: new Date(),
    })
    .where(eq(assetClearances.id, clearance!.id));
  return clearance!.id;
}
