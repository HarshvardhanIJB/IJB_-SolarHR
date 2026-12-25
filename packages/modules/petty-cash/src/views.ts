import { and, asc, desc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  legalEntities,
  locations,
  pettyCashChanges,
  pettyCashDayCloses,
  pettyCashDrafts,
  pettyCashFloats,
  pettyCashReplenishmentLines,
  pettyCashReplenishments,
  pettyCashVouchers,
  users,
  type PettyDenominations,
  type PettyFlag,
} from '@solarhr/db';
import { NotFoundError, getRequestDetail, hasPermission, type ScopedSession } from '@solarhr/core';
import {
  capturesOf,
  dimensionNames,
  locationView,
  maySeeLocation,
  readingView,
  readsOf,
  type BillPhotoView,
} from '@solarhr/module-expenses';
import {
  isCustodian,
  mayManage,
  orgToday,
  ownPersonId,
  personNames,
  readableFloat,
  type FloatRow,
} from './access';
import { VOUCHER_ENTITY } from './constants';
import { dayToClose } from './days';
import { pettyCashPermissions as p } from './permissions';
import { lastClosedDay, openDays, settingsNow, yearStartFrom, type VoucherRow } from './posting';
import { voucherLabel } from './pure/cash';
import { unclaimed } from './replenish';
import { floatsResource } from './resources';
import type { DayCloseRow } from './days';
import type { DraftRow } from './duplicate';
import type { ChangeRow } from './floats';

/*
 * What the screens read. Every view starts from a float the caller may read (or, for a handover,
 * one they are a party to); amounts leave as text paise.
 */

const text = (value: bigint | null | undefined) =>
  value === null || value === undefined ? null : value.toString();

export interface ApprovalView {
  id: string;
  canDecide: boolean;
  steps: { name: string; status: string; approvers: string[] }[];
}

async function approvalOf(
  s: ScopedSession,
  requestId: string | null,
): Promise<ApprovalView | null> {
  if (!requestId) return null;
  try {
    const detail = await getRequestDetail(s, requestId);
    const round = Math.max(...detail.steps.map((x) => x.round), 1);
    return {
      id: detail.request.id,
      canDecide: detail.can.decide,
      steps: detail.steps
        .filter((x) => x.round === round && x.status !== 'skipped')
        .map((x) => ({
          name: x.name,
          status: x.status,
          approvers: [
            ...new Set(
              detail.assignments
                .filter((a) => a.requestStepId === x.id)
                .map((a) => a.actedByName ?? a.approverName ?? ''),
            ),
          ].filter(Boolean),
        })),
    };
  } catch {
    return null; // the caller may not read the approval: the record itself still shows its state
  }
}

async function userNames(s: ScopedSession, ids: readonly (string | null)[]) {
  const wanted = [...new Set(ids.filter((v): v is string => !!v))];
  if (wanted.length === 0) return new Map<string, string>();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, wanted)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function places(s: ScopedSession) {
  const entities = await s.tx
    .select({ id: legalEntities.id, code: legalEntities.code })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId));
  const sites = await s.tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(eq(locations.orgId, s.actor.orgId));
  return {
    entity: new Map(entities.map((e) => [e.id, e.code])),
    location: new Map(sites.map((l) => [l.id, l.name])),
  };
}

export interface FloatView {
  id: string;
  code: string;
  name: string;
  status: string;
  entity: string;
  location: string;
  custodianPersonId: string;
  custodian: string;
  limitPaise: string;
  balancePaise: string;
  mine: boolean;
}

async function floatViews(s: ScopedSession, rows: FloatRow[]): Promise<FloatView[]> {
  const where = await places(s);
  const names = await personNames(
    s,
    rows.map((f) => f.custodianPersonId),
  );
  const me = await ownPersonId(s);
  return rows.map((f) => ({
    id: f.id,
    code: f.code,
    name: f.name,
    status: f.status,
    entity: where.entity.get(f.legalEntityId) ?? '',
    location: where.location.get(f.locationId) ?? '',
    custodianPersonId: f.custodianPersonId,
    custodian: names.get(f.custodianPersonId)?.name ?? '',
    limitPaise: f.limitPaise.toString(),
    balancePaise: f.balancePaise.toString(),
    mine: me === f.custodianPersonId,
  }));
}

export async function listFloats(s: ScopedSession): Promise<FloatView[]> {
  const rows = await s.list(floatsResource, { orderBy: [asc(pettyCashFloats.code)] });
  return floatViews(s, rows);
}

export interface VoucherView {
  id: string;
  floatId: string;
  floatCode: string;
  label: string;
  type: string;
  source: string;
  postingDate: string;
  txnDate: string;
  party: string;
  purpose: string;
  category: string | null;
  amountPaise: string;
  balanceAfterPaise: string;
  billNumber: string | null;
  hasBill: boolean;
  flags: PettyFlag[];
  reverses: string | null;
  reversedBy: string | null;
  reason: string | null;
  cancelPending: boolean;
}

async function voucherViews(
  s: ScopedSession,
  rows: VoucherRow[],
  floats: readonly { id: string; code: string }[],
): Promise<VoucherView[]> {
  if (rows.length === 0) return [];
  const codes = new Map(floats.map((f) => [f.id, f.code]));
  const floatIds = [...new Set(rows.map((r) => r.floatId))];
  const own = and(
    eq(pettyCashVouchers.orgId, s.actor.orgId),
    inArray(pettyCashVouchers.floatId, floatIds),
  );
  const all = await s.tx
    .select({
      id: pettyCashVouchers.id,
      floatId: pettyCashVouchers.floatId,
      fyLabel: pettyCashVouchers.fyLabel,
      number: pettyCashVouchers.number,
      reverses: pettyCashVouchers.reversesVoucherId,
    })
    .from(pettyCashVouchers)
    .where(own);
  const labels = new Map(
    all.map((r) => [r.id, voucherLabel(codes.get(r.floatId) ?? '', r.fyLabel, r.number)]),
  );
  const reversedBy = new Map(all.filter((r) => r.reverses).map((r) => [r.reverses!, r.id]));
  const pending = new Set(
    (
      await s.tx
        .select({ voucherId: pettyCashChanges.voucherId })
        .from(pettyCashChanges)
        .where(
          and(
            eq(pettyCashChanges.orgId, s.actor.orgId),
            eq(pettyCashChanges.kind, 'cancel'),
            eq(pettyCashChanges.status, 'pending'),
          ),
        )
    ).map((r) => r.voucherId),
  );
  const categories = await dimensionNames(s, 'category');
  return rows.map((r) => {
    const reversal = reversedBy.get(r.id);
    return {
      id: r.id,
      floatId: r.floatId,
      floatCode: codes.get(r.floatId) ?? '',
      label: labels.get(r.id)!,
      type: r.type,
      source: r.source,
      postingDate: r.postingDate,
      txnDate: r.txnDate,
      party: r.party,
      purpose: r.purpose,
      category: r.categoryCode ? (categories.get(r.categoryCode) ?? r.categoryCode) : null,
      amountPaise: r.amountPaise.toString(),
      balanceAfterPaise: r.balanceAfterPaise.toString(),
      billNumber: r.billNumber,
      hasBill: r.documentId !== null,
      flags: r.flags,
      reverses: r.reversesVoucherId ? (labels.get(r.reversesVoucherId) ?? null) : null,
      reversedBy: reversal ? (labels.get(reversal) ?? null) : null,
      reason: r.reason,
      cancelPending: pending.has(r.id),
    };
  });
}

export interface RegisterFilter {
  floatId?: string | undefined;
  from: string;
  to: string;
}

/** The voucher register: posted vouchers of the floats the caller may see, in book order. */
export async function voucherRegister(
  s: ScopedSession,
  filter: RegisterFilter,
  /** Narrows the floats further (the export grant's own scope). */
  only?: (float: FloatRow) => Promise<boolean>,
): Promise<VoucherView[]> {
  const floats: FloatRow[] = [];
  for (const float of await s.list(floatsResource)) {
    if (!only || (await only(float))) floats.push(float);
  }
  const ids = floats.map((f) => f.id).filter((v) => !filter.floatId || v === filter.floatId);
  if (filter.floatId && ids.length === 0) throw new NotFoundError('errors.pettycash.notFound');
  if (ids.length === 0) return [];
  const rows = await s.tx
    .select()
    .from(pettyCashVouchers)
    .where(
      and(
        eq(pettyCashVouchers.orgId, s.actor.orgId),
        inArray(pettyCashVouchers.floatId, ids),
        gte(pettyCashVouchers.postingDate, filter.from),
        lte(pettyCashVouchers.postingDate, filter.to),
      ),
    )
    .orderBy(asc(pettyCashVouchers.floatId), asc(pettyCashVouchers.seq));
  return voucherViews(s, rows, floats);
}

/**
 * A draft's photo: what was read from it, and where it was captured for the custodian, the
 * draft's approvers and those allowed to see bill locations. The caller may read the float.
 */
async function draftPhoto(
  s: ScopedSession,
  draftId: string,
  now: {
    amountPaise: bigint;
    txnDate: string;
    party: string;
    billNumber: string | null;
    categoryCode: string | null;
  },
): Promise<BillPhotoView | null> {
  const capture = (await capturesOf(s, [draftId])).get(draftId);
  if (!capture) return null;
  const read = capture.replaced ? undefined : (await readsOf(s, [capture.id])).get(capture.id);
  const allowed = await maySeeLocation(s, {
    capturedBy: capture.capturedBy,
    personId: capture.personId,
    claimantUserId: null,
    approvals: { entityTypes: [VOUCHER_ENTITY], entityId: draftId },
  });
  return {
    captureId: capture.id,
    mediaType: capture.mediaType,
    reading: readingView(read, {
      amountPaise: now.amountPaise.toString(),
      billDate: now.txnDate,
      vendor: now.party,
      billNumber: now.billNumber ?? '',
      categoryCode: now.categoryCode ?? '',
    }),
    location: allowed ? await locationView(s, capture, null) : null,
  };
}

export async function getVoucher(s: ScopedSession, voucherId: string) {
  const [row] = await s.tx
    .select()
    .from(pettyCashVouchers)
    .where(and(eq(pettyCashVouchers.orgId, s.actor.orgId), eq(pettyCashVouchers.id, voucherId)));
  if (!row) throw new NotFoundError('errors.pettycash.notFound');
  const float = await readableFloat(s, row.floatId);
  const [view] = await voucherViews(s, [row], [float]);
  const canCancel =
    row.source === 'manual' &&
    !view!.reversedBy &&
    !view!.cancelPending &&
    ((await isCustodian(s, float)) || (await mayManage(s, float)));
  const photo = row.draftId ? await draftPhoto(s, row.draftId, row) : null;
  return { ...view!, floatName: float.name, canCancel, photo };
}

export interface DraftView {
  id: string;
  floatId: string;
  type: string;
  status: string;
  txnDate: string;
  party: string;
  purpose: string;
  categoryCode: string;
  category: string;
  projectCode: string | null;
  costCentreCode: string | null;
  amountPaise: string;
  billNumber: string | null;
  hasBill: boolean;
  flags: PettyFlag[];
  duplicateReason: string | null;
}

function draftView(row: DraftRow, categories: Map<string, string>): DraftView {
  return {
    id: row.id,
    floatId: row.floatId,
    type: row.type,
    status: row.status,
    txnDate: row.txnDate,
    party: row.party,
    purpose: row.purpose,
    categoryCode: row.categoryCode,
    category: categories.get(row.categoryCode) ?? row.categoryCode,
    projectCode: row.projectCode,
    costCentreCode: row.costCentreCode,
    amountPaise: row.amountPaise.toString(),
    billNumber: row.billNumber,
    hasBill: row.documentId !== null,
    flags: row.approvalFlags,
    duplicateReason: row.duplicateReason,
  };
}

/** One payment or receipt being written or waiting: what its approver reads. */
export async function getDraft(s: ScopedSession, draftId: string) {
  const [row] = await s.tx
    .select()
    .from(pettyCashDrafts)
    .where(and(eq(pettyCashDrafts.orgId, s.actor.orgId), eq(pettyCashDrafts.id, draftId)));
  if (!row) throw new NotFoundError('errors.pettycash.notFound');
  const float = await readableFloat(s, row.floatId);
  const settings = await settingsNow(s);
  const [view] = await floatViews(s, [float]);
  return {
    draft: draftView(row, await dimensionNames(s, 'category')),
    photo: await draftPhoto(s, row.id, row),
    float: view!,
    voucherLimitPaise: settings.voucherLimitPaise.toString(),
    canPost: (row.status === 'draft' || row.status === 'approved') && (await isCustodian(s, float)),
    approval: await approvalOf(s, row.approvalRequestId),
  };
}

export interface DayCloseView {
  id: string;
  floatId: string;
  floatCode: string;
  floatName: string;
  day: string;
  openingPaise: string;
  receiptsPaise: string;
  paymentsPaise: string;
  closingPaise: string;
  countedPaise: string;
  variancePaise: string;
  denominations: PettyDenominations;
  reason: string | null;
  reviewStatus: string;
  closedBy: string;
  reviewedBy: string | null;
}

async function dayViews(
  s: ScopedSession,
  rows: DayCloseRow[],
  float: FloatRow,
): Promise<DayCloseView[]> {
  const names = await userNames(
    s,
    rows.flatMap((r) => [r.closedBy, r.reviewedBy]),
  );
  return rows.map((r) => ({
    id: r.id,
    floatId: r.floatId,
    floatCode: float.code,
    floatName: float.name,
    day: r.day,
    openingPaise: r.openingPaise.toString(),
    receiptsPaise: r.receiptsPaise.toString(),
    paymentsPaise: r.paymentsPaise.toString(),
    closingPaise: r.closingPaise.toString(),
    countedPaise: r.countedPaise.toString(),
    variancePaise: r.variancePaise.toString(),
    denominations: r.denominations,
    reason: r.reason,
    reviewStatus: r.reviewStatus,
    closedBy: names.get(r.closedBy) ?? '',
    reviewedBy: r.reviewedBy ? (names.get(r.reviewedBy) ?? '') : null,
  }));
}

export async function getDayClose(s: ScopedSession, dayCloseId: string) {
  const [row] = await s.tx
    .select()
    .from(pettyCashDayCloses)
    .where(and(eq(pettyCashDayCloses.orgId, s.actor.orgId), eq(pettyCashDayCloses.id, dayCloseId)));
  if (!row) throw new NotFoundError('errors.pettycash.notFound');
  const float = await readableFloat(s, row.floatId);
  const vouchers = await s.tx
    .select()
    .from(pettyCashVouchers)
    .where(
      and(
        eq(pettyCashVouchers.orgId, s.actor.orgId),
        eq(pettyCashVouchers.floatId, float.id),
        eq(pettyCashVouchers.postingDate, row.day),
      ),
    )
    .orderBy(asc(pettyCashVouchers.seq));
  const [view] = await dayViews(s, [row], float);
  return {
    close: view!,
    vouchers: await voucherViews(s, vouchers, [float]),
    approval: await approvalOf(s, row.approvalRequestId),
  };
}

export interface ReplenishmentView {
  id: string;
  floatId: string;
  status: string;
  amountPaise: string;
  requestedBy: string;
  decidedBy: string | null;
  lines: { label: string; date: string; party: string; purpose: string; amountPaise: string }[];
}

async function replenishmentView(
  s: ScopedSession,
  row: typeof pettyCashReplenishments.$inferSelect,
  float: FloatRow,
): Promise<ReplenishmentView> {
  const lines = await s.tx
    .select({ voucher: pettyCashVouchers, amount: pettyCashReplenishmentLines.amountPaise })
    .from(pettyCashReplenishmentLines)
    .innerJoin(pettyCashVouchers, eq(pettyCashVouchers.id, pettyCashReplenishmentLines.voucherId))
    .where(
      and(
        eq(pettyCashReplenishmentLines.orgId, s.actor.orgId),
        eq(pettyCashReplenishmentLines.replenishmentId, row.id),
      ),
    )
    .orderBy(asc(pettyCashVouchers.seq));
  const names = await userNames(s, [row.requestedBy, row.decidedBy]);
  return {
    id: row.id,
    floatId: row.floatId,
    status: row.status,
    amountPaise: row.amountPaise.toString(),
    requestedBy: names.get(row.requestedBy) ?? '',
    decidedBy: row.decidedBy ? (names.get(row.decidedBy) ?? '') : null,
    lines: lines.map((l) => ({
      label: voucherLabel(float.code, l.voucher.fyLabel, l.voucher.number),
      date: l.voucher.postingDate,
      party: l.voucher.party,
      purpose: l.voucher.purpose,
      amountPaise: l.amount.toString(),
    })),
  };
}

export async function getReplenishment(s: ScopedSession, replenishmentId: string) {
  const [row] = await s.tx
    .select()
    .from(pettyCashReplenishments)
    .where(
      and(
        eq(pettyCashReplenishments.orgId, s.actor.orgId),
        eq(pettyCashReplenishments.id, replenishmentId),
      ),
    );
  if (!row) throw new NotFoundError('errors.pettycash.notFound');
  const float = await readableFloat(s, row.floatId);
  const [view] = await floatViews(s, [float]);
  return {
    replenishment: await replenishmentView(s, row, float),
    float: view!,
    canReceive: row.status === 'approved' && (await isCustodian(s, float)),
    approval: await approvalOf(s, row.approvalRequestId),
  };
}

export interface ChangeView {
  id: string;
  kind: string;
  status: string;
  floatId: string | null;
  floatCode: string | null;
  floatName: string | null;
  currentCustodian: string | null;
  proposedCustodian: string | null;
  currentLimitPaise: string | null;
  proposedLimitPaise: string | null;
  amountPaise: string | null;
  reason: string | null;
  voucher: { id: string; label: string; party: string; type: string; amountPaise: string } | null;
  count: {
    denominations: PettyDenominations;
    bookPaise: string;
    countedPaise: string;
    variancePaise: string;
  } | null;
  outgoingSigned: boolean;
  /** The outgoing custodian could not sign (left, or no login). */
  outgoingAbsent: boolean;
  incomingSigned: boolean;
  settings: {
    voucherLimitPaise: { from: string; to: string };
    varianceReviewPaise: { from: string; to: string };
    duplicateNeedsApproval: { from: boolean; to: boolean };
    backdateLimitDays: { from: number; to: number };
  } | null;
  requestedBy: string;
  decidedBy: string | null;
  received: boolean;
}

async function changeView(
  s: ScopedSession,
  row: ChangeRow,
  float: FloatRow | null,
): Promise<ChangeView> {
  const people = await personNames(s, [
    row.custodianPersonId,
    row.proposedCustodianPersonId,
    float?.custodianPersonId ?? null,
  ]);
  const names = await userNames(s, [row.requestedBy, row.decidedBy]);
  let voucher: ChangeView['voucher'] = null;
  if (row.voucherId && float) {
    const [v] = await s.tx
      .select()
      .from(pettyCashVouchers)
      .where(eq(pettyCashVouchers.id, row.voucherId));
    if (v) {
      voucher = {
        id: v.id,
        label: voucherLabel(float.code, v.fyLabel, v.number),
        party: v.party,
        type: v.type,
        amountPaise: v.amountPaise.toString(),
      };
    }
  }
  const now = row.kind === 'settings' ? await settingsNow(s) : null;
  const decided = row.status === 'approved';
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    floatId: row.floatId,
    floatCode: float?.code ?? null,
    floatName: float?.name ?? null,
    // What it was when asked: the float itself has moved once the change is approved.
    currentCustodian: row.custodianPersonId
      ? (people.get(row.custodianPersonId)?.name ?? null)
      : null,
    proposedCustodian: row.proposedCustodianPersonId
      ? (people.get(row.proposedCustodianPersonId)?.name ?? null)
      : null,
    currentLimitPaise: row.kind === 'limit' && !decided ? text(float?.limitPaise) : null,
    proposedLimitPaise: text(row.proposedLimitPaise),
    amountPaise: text(row.amountPaise),
    reason: row.reason,
    voucher,
    count: row.denominations
      ? {
          denominations: row.denominations,
          bookPaise: row.bookPaise!.toString(),
          countedPaise: row.countedPaise!.toString(),
          variancePaise: row.variancePaise!.toString(),
        }
      : null,
    outgoingSigned: row.outgoingSignedAt !== null,
    outgoingAbsent: row.outgoingAbsent,
    incomingSigned: row.incomingSignedAt !== null,
    settings: now
      ? {
          voucherLimitPaise: {
            from: now.voucherLimitPaise.toString(),
            to: row.voucherLimitPaise!.toString(),
          },
          varianceReviewPaise: {
            from: now.varianceReviewPaise.toString(),
            to: row.varianceReviewPaise!.toString(),
          },
          duplicateNeedsApproval: {
            from: now.duplicateNeedsApproval,
            to: row.duplicateNeedsApproval!,
          },
          backdateLimitDays: { from: now.backdateLimitDays, to: row.backdateLimitDays! },
        }
      : null,
    requestedBy: names.get(row.requestedBy) ?? '',
    decidedBy: row.decidedBy ? (names.get(row.decidedBy) ?? '') : null,
    received: row.receivedAt !== null,
  };
}

/** A change, for its approver, its maker, the float's readers and the two parties of a handover. */
export async function getChange(s: ScopedSession, changeId: string) {
  const [row] = await s.tx
    .select()
    .from(pettyCashChanges)
    .where(and(eq(pettyCashChanges.orgId, s.actor.orgId), eq(pettyCashChanges.id, changeId)));
  if (!row) throw new NotFoundError('errors.pettycash.notFound');
  const me = await ownPersonId(s);
  const party =
    row.kind === 'handover' &&
    !!me &&
    (me === row.custodianPersonId || me === row.proposedCustodianPersonId);
  let float: FloatRow | null = null;
  if (row.floatId) {
    if (party) {
      [float = null] = await s.tx
        .select()
        .from(pettyCashFloats)
        .where(eq(pettyCashFloats.id, row.floatId));
    } else {
      float = await readableFloat(s, row.floatId);
    }
  } else if (!hasPermission(s.actor, p['pettycash.settings.read'])) {
    throw new NotFoundError('errors.pettycash.notFound');
  }
  const signing = row.status === 'signing' && party;
  return {
    change: await changeView(s, row, float),
    canSign:
      signing && !(me === row.custodianPersonId ? row.outgoingSignedAt : row.incomingSignedAt),
    canWithdraw: row.status === 'signing' && (party || (!!float && (await mayManage(s, float)))),
    canReceive:
      row.status === 'approved' &&
      (row.kind === 'open' || row.kind === 'topup') &&
      !row.receivedAt &&
      !!float &&
      (await isCustodian(s, float)),
    approval: await approvalOf(s, row.approvalRequestId),
  };
}

/** Handovers waiting for the signed-in person, whether or not they may read the float yet. */
export async function handoversToSign(s: ScopedSession) {
  const me = await ownPersonId(s);
  if (!me) return [];
  const rows = await s.tx
    .select({ change: pettyCashChanges, code: pettyCashFloats.code, name: pettyCashFloats.name })
    .from(pettyCashChanges)
    .innerJoin(pettyCashFloats, eq(pettyCashFloats.id, pettyCashChanges.floatId))
    .where(
      and(
        eq(pettyCashChanges.orgId, s.actor.orgId),
        eq(pettyCashChanges.kind, 'handover'),
        eq(pettyCashChanges.status, 'signing'),
      ),
    );
  return rows
    .filter(
      (r) =>
        (r.change.custodianPersonId === me && !r.change.outgoingSignedAt) ||
        (r.change.proposedCustodianPersonId === me && !r.change.incomingSignedAt),
    )
    .map((r) => ({ changeId: r.change.id, floatCode: r.code, floatName: r.name }));
}

/** The export grant has its own scope: reading every float does not mean downloading every float. */
export async function mayExport(s: ScopedSession, float: FloatRow): Promise<boolean> {
  return s.allows(floatsResource, p['pettycash.register.export'], float);
}

/** True when any float the person can see is one they may download. */
export async function mayExportAny(s: ScopedSession): Promise<boolean> {
  if (!hasPermission(s.actor, p['pettycash.register.export'])) return false;
  for (const float of await s.list(floatsResource)) {
    if (await mayExport(s, float)) return true;
  }
  return false;
}

/** A float as a record: its cash book of the day, what waits and the last closed days. */
export async function floatDetail(s: ScopedSession, floatId: string) {
  const float = await readableFloat(s, floatId);
  const [view] = await floatViews(s, [float]);
  const today = await orgToday(s);
  const canRecord = float.status === 'active' && (await isCustodian(s, float));
  const canManage = await mayManage(s, float);
  const next = float.status === 'active' ? await dayToClose(s, float.id) : null;
  const bookDay = next?.day ?? today;
  const own = and(
    eq(pettyCashVouchers.orgId, s.actor.orgId),
    eq(pettyCashVouchers.floatId, float.id),
  );
  const dayRows = await s.tx
    .select()
    .from(pettyCashVouchers)
    .where(and(own, eq(pettyCashVouchers.postingDate, bookDay)))
    .orderBy(asc(pettyCashVouchers.seq));
  const categories = await dimensionNames(s, 'category');
  const drafts = await s.tx
    .select()
    .from(pettyCashDrafts)
    .where(
      and(
        eq(pettyCashDrafts.orgId, s.actor.orgId),
        eq(pettyCashDrafts.floatId, float.id),
        inArray(pettyCashDrafts.status, ['draft', 'awaiting_approval', 'approved']),
      ),
    )
    .orderBy(desc(pettyCashDrafts.createdAt));
  const changeRows = await s.tx
    .select()
    .from(pettyCashChanges)
    .where(
      and(
        eq(pettyCashChanges.orgId, s.actor.orgId),
        eq(pettyCashChanges.floatId, float.id),
        inArray(pettyCashChanges.status, ['signing', 'pending', 'approved']),
      ),
    )
    .orderBy(asc(pettyCashChanges.createdAt));
  const waiting = changeRows.filter(
    (c) => c.status !== 'approved' || ((c.kind === 'open' || c.kind === 'topup') && !c.receivedAt),
  );
  const callable = waiting.filter((c) => c.status === 'approved').map((c) => c.id);
  const changes: ChangeView[] = [];
  for (const row of waiting) changes.push(await changeView(s, row, float));
  // Accounts, never the custodian, may call off approved cash that did not arrive.
  const me = await ownPersonId(s);
  // One call-off waits per float: none is offered while one does.
  const mayCallOff =
    canManage &&
    me !== float.custodianPersonId &&
    !changeRows.some((c) => c.kind === 'call_off' && c.status === 'pending');
  const [replenishment] = await s.tx
    .select()
    .from(pettyCashReplenishments)
    .where(
      and(
        eq(pettyCashReplenishments.orgId, s.actor.orgId),
        eq(pettyCashReplenishments.floatId, float.id),
        inArray(pettyCashReplenishments.status, ['requested', 'approved']),
      ),
    );
  const spent = replenishment ? [] : await unclaimed(s, float.id);
  const closes = await s.tx
    .select()
    .from(pettyCashDayCloses)
    .where(
      and(eq(pettyCashDayCloses.orgId, s.actor.orgId), eq(pettyCashDayCloses.floatId, float.id)),
    )
    .orderBy(desc(pettyCashDayCloses.day))
    .limit(30);
  const openBefore = float.status === 'active' ? await openDays(s, float.id, today) : [];
  return {
    float: view!,
    today,
    yearStart: yearStartFrom(float.yearStartMonth, today),
    canRecord,
    canManage,
    canExport: await mayExport(s, float),
    lastClosedDay: await lastClosedDay(s, float.id),
    earlierOpenDay: openBefore[0] ?? null,
    day: next
      ? {
          day: next.day,
          openingPaise: next.openingPaise.toString(),
          receiptsPaise: next.receiptsPaise.toString(),
          paymentsPaise: next.paymentsPaise.toString(),
          closingPaise: next.closingPaise.toString(),
        }
      : null,
    bookDay,
    vouchers: await voucherViews(s, dayRows, [float]),
    drafts: drafts.map((d) => draftView(d, categories)),
    changes,
    callOffChanges: mayCallOff ? callable : ([] as string[]),
    callOffReplenishment: mayCallOff && replenishment?.status === 'approved',
    replenishment: replenishment ? await replenishmentView(s, replenishment, float) : null,
    unclaimed: {
      count: spent.length,
      amountPaise: spent.reduce((sum, l) => sum + l.amountPaise, 0n).toString(),
    },
    closes: await dayViews(s, closes, float),
  };
}
