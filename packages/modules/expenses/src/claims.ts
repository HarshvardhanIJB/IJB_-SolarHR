import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from '@solarhr/db/orm';
import { billCaptures, expenseBills, expenseClaimEvents, expenseClaims, people } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  businessDate,
  NotFoundError,
  ValidationError,
  getRequestDetail,
  hasPermission,
  nextNumber,
  submitForApproval,
  withdrawRequest,
  type ScopedSession,
} from '@solarhr/core';
import { requestUpload, requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import {
  AUDIT,
  BILL_DOCUMENT_TYPE,
  BILL_OWNER_TYPE,
  CLAIM_ENTITY,
  EMERGENCY_ENTITY,
  MAX_BILLS_PER_CLAIM,
  SEQUENCE_KIND,
  type ClaimKind,
  type ClaimStatus,
  type DimensionKind,
} from './constants';
import { commitBillPhoto, NO_POSITION, type PositionInput, type Refused } from './capture/capture';
import { photoViews, type BillPhotoView } from './capture/views';
import {
  checkDuplicateReason,
  claimDuplicates,
  lockBillsForSubmit,
  requireReasons,
  type BillMatch,
} from './duplicates';
import { offered } from './pure/reading';
import { readsOf, confirmRead, proposedOf, type ReadRow } from './reader/service';
import { orgTimeZone } from '@solarhr/module-attendance';
import { personCondition } from '@solarhr/module-people';
import { now as clockNow } from './clock';
import { addDaysTo, monthRange } from './dates';
import { expensePermissions as p } from './permissions';
import {
  delegated,
  departmentNames,
  orgToday,
  ownPerson,
  personLines,
  requireSeePerson,
  seatOn,
  trustedSession,
} from './person';
import { policyBook, policyVersionIds, readLinePolicy, readThresholds, readWindow } from './policy';
import {
  COUNTED,
  EDITABLE,
  blocking,
  countLines,
  evaluateBill,
  isDate,
  isOverLimit,
  needsException,
  nextStepOf,
  thresholdFacts,
  type BillFlag,
} from './pure';
import { heldClaimIds } from './payroll';
import { claimsResource } from './resources';
import { dimensionNames, dimensionsOn } from './settings';
import { recordEvent, type ClaimRow } from './trail';

/*
 * Making a claim (EXP-03, EXP-04, EXP-08). A claim belongs to one person and one legal entity and
 * has bills. The claimant (or, for an emergency, their manager or HR on their behalf) adds bills
 * one at a time, sees every limit as they go, and submits. The serial is assigned at submission and
 * is gapless per legal entity and financial year.
 */

export type { ClaimRow };
export type BillRow = typeof expenseBills.$inferSelect;

const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PURPOSE_MAX = 200;

export interface BillInput {
  billDate: string;
  categoryCode: string;
  vendor: string;
  billNumber?: string | null | undefined;
  description: string;
  amountPaise: bigint;
  projectCode?: string | null | undefined;
  costCentreCode?: string | null | undefined;
  gstin?: string | null | undefined;
  taxableValuePaise?: bigint | null | undefined;
  cgstPaise?: bigint | null | undefined;
  sgstPaise?: bigint | null | undefined;
  igstPaise?: bigint | null | undefined;
  cessPaise?: bigint | null | undefined;
  /** Where each field came from, when it did not come from the claimant's own typing (a bill read from its photo). */
  sources?: Record<string, { source: string; confidence?: number }> | undefined;
  /** The photo this line is made from, when it started with one (`addBill` only). */
  captureId?: string | null | undefined;
}

const BILL_FIELDS = [
  'billDate',
  'categoryCode',
  'vendor',
  'billNumber',
  'description',
  'amountPaise',
  'projectCode',
  'costCentreCode',
  'gstin',
  'taxableValuePaise',
  'cgstPaise',
  'sgstPaise',
  'igstPaise',
  'cessPaise',
] as const;

// ---------------------------------------------------------------------------------------------
// Access

async function userOf(s: ScopedSession, personId: string): Promise<string | null> {
  const [row] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  return row?.userId ?? null;
}

/** A claim by id for the claimant or whoever raised it (never through read scope: the person decides). */
export async function editableClaim(s: ScopedSession, id: string, lock = true): Promise<ClaimRow> {
  const query = s.tx
    .select()
    .from(expenseClaims)
    .where(and(eq(expenseClaims.orgId, s.actor.orgId), eq(expenseClaims.id, id)))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  const me = s.actor.userId;
  if (!row || !me || (row.claimantUserId !== me && row.raisedBy !== me)) throw new NotFoundError();
  return row;
}

/** A claim the caller may read, with a lock when it is going to change. */
export async function readableClaim(
  s: ScopedSession,
  id: string,
  permission: string = p['expenses.claim.read'],
  lock = false,
): Promise<ClaimRow> {
  const scope = await s.where(claimsResource, permission);
  const query = s.tx
    .select()
    .from(expenseClaims)
    .where(and(scope, eq(expenseClaims.id, id)))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * A claim that settles a trip (WP-42) is handed in and dropped by the trip, never from the claim screens:
 * the trip checks what each bill is before it goes to the desk, and a withdrawn claim would leave the
 * trip with nothing to settle against.
 */
function assertStepFromTrip(claim: ClaimRow, fromTrip: boolean | undefined): void {
  if (claim.tripId && !fromTrip) throw new ConflictError('errors.expenses.tripClaimStep');
}

/**
 * The claim for a submit or withdraw step: the claimant's own, or a trip's claim that the travel
 * module takes for its traveller (it has checked who may, and why).
 */
async function claimForStep(
  s: ScopedSession,
  id: string,
  options: { fromTrip?: boolean; forClaimant?: boolean },
): Promise<ClaimRow> {
  if (!(options.fromTrip && options.forClaimant)) return editableClaim(s, id);
  const [row] = await s.tx
    .select()
    .from(expenseClaims)
    .where(and(eq(expenseClaims.orgId, s.actor.orgId), eq(expenseClaims.id, id)))
    .for('update');
  if (!row?.tripId) throw new NotFoundError();
  return row;
}

// ---------------------------------------------------------------------------------------------
// Draft

export interface CreateClaimInput {
  kind?: ClaimKind | undefined;
  purpose: string;
  /** Emergency only: what happened, in words. */
  emergencyNote?: string | null | undefined;
  /** On behalf of this person (emergency claims only); omit to claim for yourself. */
  personId?: string | undefined;
  /** The trip this claim settles (WP-42 travel makes it): such a claim is never paid from here, see `expense_claims.trip_id`. */
  tripId?: string | undefined;
}

export async function createClaim(s: ScopedSession, input: CreateClaimInput): Promise<ClaimRow> {
  if (!hasPermission(s.actor, p['expenses.claim.create']) || !s.actor.userId) {
    throw new AccessDeniedError();
  }
  const kind: ClaimKind = input.kind ?? 'regular';
  const purpose = input.purpose.trim();
  if (purpose.length < 3 || purpose.length > PURPOSE_MAX) {
    throw new ValidationError('errors.expenses.purposeLength');
  }
  const own = await ownPerson(s).catch(() => null);
  const personId = input.personId ?? own?.personId;
  if (!personId) throw new NotFoundError('errors.expenses.noPerson');
  const onBehalf = personId !== own?.personId;
  if (onBehalf) {
    if (kind !== 'emergency') throw new ValidationError('errors.expenses.onBehalfEmergencyOnly');
    await requireSeePerson(s, personId, p['expenses.claim.raise']);
  }
  const note = input.emergencyNote?.trim() ?? '';
  if (kind === 'emergency' && (note.length < 5 || note.length > 600)) {
    throw new ValidationError('errors.expenses.emergencyNoteLength');
  }
  const today = await orgToday(s);
  const seat = await seatOn(s, personId, today);
  if (!seat?.legalEntityId) throw new ValidationError('errors.expenses.noSeat');
  const [row] = await s.tx
    .insert(expenseClaims)
    .values({
      orgId: s.actor.orgId,
      personId,
      claimantUserId: await userOf(s, personId),
      legalEntityId: seat.legalEntityId,
      departmentId: seat.departmentId,
      gradeCode: seat.gradeCode,
      kind,
      status: 'draft',
      purpose,
      emergencyNote: kind === 'emergency' ? note : null,
      raisedBy: s.actor.userId,
      onBehalf,
      tripId: input.tripId ?? null,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'expenses.claim.create',
    entityType: AUDIT.claim,
    entityId: row!.id,
    after: { kind, onBehalf, legalEntityId: seat.legalEntityId },
  });
  await recordEvent(
    s,
    { ...row!, status: 'draft' },
    {
      action: 'created',
      toStatus: 'draft',
      detail: { kind, onBehalf },
    },
  );
  return row!;
}

export async function updateClaimDetails(
  s: ScopedSession,
  id: string,
  input: { purpose: string; emergencyNote?: string | null | undefined },
): Promise<ClaimRow> {
  const claim = await editableClaim(s, id);
  if (!EDITABLE.includes(claim.status as ClaimStatus))
    throw new ConflictError('errors.expenses.notEditable');
  const purpose = input.purpose.trim();
  if (purpose.length < 3 || purpose.length > PURPOSE_MAX) {
    throw new ValidationError('errors.expenses.purposeLength');
  }
  const [row] = await s.tx
    .update(expenseClaims)
    .set({
      purpose,
      emergencyNote:
        claim.kind === 'emergency' ? (input.emergencyNote?.trim() ?? claim.emergencyNote) : null,
      updatedBy: s.actor.userId,
    })
    .where(eq(expenseClaims.id, claim.id))
    .returning();
  await s.audit({ action: 'expenses.claim.update', entityType: AUDIT.claim, entityId: claim.id });
  return row!;
}

// ---------------------------------------------------------------------------------------------
// Bills

async function validateBill(
  s: ScopedSession,
  claim: ClaimRow,
  input: BillInput,
  today: string,
): Promise<void> {
  if (!isDate(input.billDate) || input.billDate > today) {
    throw new ValidationError('errors.expenses.badBillDate');
  }
  const vendor = input.vendor.trim();
  const description = input.description.trim();
  if (vendor.length < 2 || vendor.length > 120)
    throw new ValidationError('errors.expenses.vendorLength');
  if (description.length < 3 || description.length > 300) {
    throw new ValidationError('errors.expenses.descriptionLength');
  }
  if (input.billNumber && input.billNumber.length > 60)
    throw new ValidationError('errors.expenses.billNumberLength');
  if (input.amountPaise <= 0n || input.amountPaise > 100_000_000_000n) {
    throw new ValidationError('errors.expenses.badAmount');
  }
  const categories = await dimensionsOn(s, 'category', input.billDate);
  if (!categories.has(input.categoryCode))
    throw new ValidationError('errors.expenses.unknownCategory');
  for (const [kind, code] of [
    ['project', input.projectCode],
    ['cost_centre', input.costCentreCode],
  ] as [DimensionKind, string | null | undefined][]) {
    if (code && !(await dimensionsOn(s, kind, input.billDate)).has(code)) {
      throw new ValidationError('errors.expenses.unknownDimension');
    }
  }
  if (input.gstin && !GSTIN.test(input.gstin.trim().toUpperCase())) {
    throw new ValidationError('errors.expenses.badGstin');
  }
  const parts = [
    input.taxableValuePaise,
    input.cgstPaise,
    input.sgstPaise,
    input.igstPaise,
    input.cessPaise,
  ];
  if (parts.some((v) => v !== null && v !== undefined && v < 0n)) {
    throw new ValidationError('errors.expenses.badGstAmount');
  }
  const total = parts.reduce<bigint>((acc, v) => acc + (v ?? 0n), 0n);
  if (total > input.amountPaise) throw new ValidationError('errors.expenses.gstExceedsAmount');
  void claim;
}

function values(claim: ClaimRow, input: BillInput, userId: string | null, previous?: BillRow) {
  const stamp = {
    source: 'typed',
    ...(userId ? { by: userId } : {}),
    at: clockNow().toISOString(),
  };
  const fieldSources: BillRow['fieldSources'] = { ...(previous?.fieldSources ?? {}) };
  for (const field of BILL_FIELDS) {
    const next = input[field as keyof BillInput];
    const was = previous ? previous[field as keyof BillRow] : undefined;
    const changed = !previous || String(next ?? '') !== String(was ?? '');
    const given = input.sources?.[field];
    if (given) fieldSources[field] = { ...stamp, ...given };
    else if (changed && next !== undefined && next !== null && next !== '')
      fieldSources[field] = stamp;
  }
  return {
    billDate: input.billDate,
    categoryCode: input.categoryCode,
    vendor: input.vendor.trim(),
    billNumber: input.billNumber?.trim() || null,
    description: input.description.trim(),
    amountPaise: input.amountPaise,
    projectCode: input.projectCode || null,
    costCentreCode: input.costCentreCode || null,
    gstin: input.gstin?.trim().toUpperCase() || null,
    taxableValuePaise: input.taxableValuePaise ?? null,
    cgstPaise: input.cgstPaise ?? null,
    sgstPaise: input.sgstPaise ?? null,
    igstPaise: input.igstPaise ?? null,
    cessPaise: input.cessPaise ?? null,
    fieldSources,
    personId: claim.personId,
    legalEntityId: claim.legalEntityId,
    departmentId: claim.departmentId,
    updatedBy: userId,
  };
}

export async function addBill(
  s: ScopedSession,
  claimId: string,
  input: BillInput,
): Promise<BillView> {
  const claim = await editableClaim(s, claimId);
  if (!EDITABLE.includes(claim.status as ClaimStatus))
    throw new ConflictError('errors.expenses.notEditable');
  const today = await orgToday(s);
  await validateBill(s, claim, input, today);
  const existing = await s.tx
    .select({ lineNo: expenseBills.lineNo })
    .from(expenseBills)
    .where(eq(expenseBills.claimId, claim.id));
  if (existing.length >= MAX_BILLS_PER_CLAIM)
    throw new ValidationError('errors.expenses.tooManyBills');
  const lineNo = existing.reduce((m, r) => Math.max(m, r.lineNo), 0) + 1;
  const photo = input.captureId ? await photoFor(s, claim, input.captureId) : null;
  const [row] = await s.tx
    .insert(expenseBills)
    .values({
      ...values(claim, photo ? withSources(input, photo.read) : input, s.actor.userId),
      ...(photo ? { id: photo.billId, documentId: photo.documentId } : {}),
      orgId: s.actor.orgId,
      claimId: claim.id,
      lineNo,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'expenses.bill.add',
    entityType: AUDIT.bill,
    entityId: row!.id,
    metadata: { claimId: claim.id, lineNo, ...(photo ? { captureId: input.captureId! } : {}) },
  });
  if (photo?.read) await confirmRead(s, photo.read, confirmedValues(row!));
  await refreshFlags(s, claim);
  return (await billViews(s, claim, [row!.id]))[0]!;
}

/** The waiting photo a new line is made from: of this claim, not put aside, not used. */
async function photoFor(s: ScopedSession, claim: ClaimRow, captureId: string) {
  const [capture] = await s.tx
    .select()
    .from(billCaptures)
    .where(
      and(
        eq(billCaptures.orgId, s.actor.orgId),
        eq(billCaptures.id, captureId),
        eq(billCaptures.claimId, claim.id),
        eq(billCaptures.ownerKind, 'expense_bill'),
        isNull(billCaptures.discardedAt),
      ),
    )
    .for('update');
  if (!capture) throw new NotFoundError();
  const [used] = await s.tx
    .select({ id: expenseBills.id })
    .from(expenseBills)
    .where(eq(expenseBills.id, capture.ownerId));
  if (used) throw new ConflictError('errors.expenses.photoUsed');
  const read = (await readsOf(s, [capture.id])).get(capture.id);
  return { billId: capture.ownerId, documentId: capture.documentId, read };
}

/** A field the person kept as it was filled in from the photo is marked as read, with its confidence. */
function withSources(input: BillInput, read: ReadRow | undefined): BillInput {
  const proposed = proposedOf(read);
  const sources: NonNullable<BillInput['sources']> = {};
  for (const [field, value] of Object.entries(offered(proposed))) {
    if (String(input[field as keyof BillInput] ?? '').trim() === value) {
      sources[field] = { source: 'extracted', confidence: proposed[field]!.confidence };
    }
  }
  return { ...input, sources };
}

/** The line as confirmed, in the words a reading is proposed in. */
function confirmedValues(row: BillRow): Record<string, string> {
  return Object.fromEntries(
    (
      [
        'billDate',
        'categoryCode',
        'vendor',
        'billNumber',
        'gstin',
        'amountPaise',
        'taxableValuePaise',
        'cgstPaise',
        'sgstPaise',
        'igstPaise',
        'cessPaise',
      ] as const
    ).map((field) => [field, String(row[field] ?? '')]),
  );
}

/** Why a bill that looks claimed before goes on. Kept on the line and shown to the approver. */
export async function setDuplicateReason(
  s: ScopedSession,
  billId: string,
  text: string,
): Promise<void> {
  const bill = await ownBill(s, billId);
  const claim = await editableClaim(s, bill.claimId);
  if (!EDITABLE.includes(claim.status as ClaimStatus))
    throw new ConflictError('errors.expenses.notEditable');
  const reason = checkDuplicateReason(text);
  await s.tx
    .update(expenseBills)
    .set({ duplicateReason: reason, updatedBy: s.actor.userId })
    .where(eq(expenseBills.id, bill.id));
  await s.audit({
    action: 'expenses.bill.duplicate_reason',
    entityType: AUDIT.bill,
    entityId: bill.id,
    after: { reason },
  });
}

export async function updateBill(
  s: ScopedSession,
  billId: string,
  input: BillInput,
): Promise<BillView> {
  const bill = await ownBill(s, billId);
  const claim = await editableClaim(s, bill.claimId);
  if (!EDITABLE.includes(claim.status as ClaimStatus))
    throw new ConflictError('errors.expenses.notEditable');
  await validateBill(s, claim, input, await orgToday(s));
  const next = values(claim, input, s.actor.userId, bill);
  // A reason was given for this bill as it was: what matches is looked at again, and asked again.
  const another =
    next.vendor !== bill.vendor ||
    next.billNumber !== bill.billNumber ||
    next.billDate !== bill.billDate ||
    next.amountPaise !== bill.amountPaise;
  await s.tx
    .update(expenseBills)
    .set({ ...next, ...(another ? { duplicateReason: null } : {}) })
    .where(eq(expenseBills.id, bill.id));
  await s.audit({
    action: 'expenses.bill.update',
    entityType: AUDIT.bill,
    entityId: bill.id,
    metadata: { claimId: claim.id, lineNo: bill.lineNo },
  });
  await refreshFlags(s, claim);
  return (await billViews(s, claim, [bill.id]))[0]!;
}

export async function removeBill(s: ScopedSession, billId: string): Promise<void> {
  const bill = await ownBill(s, billId);
  const claim = await editableClaim(s, bill.claimId);
  if (!EDITABLE.includes(claim.status as ClaimStatus))
    throw new ConflictError('errors.expenses.notEditable');
  await s.tx.delete(expenseBills).where(eq(expenseBills.id, bill.id));
  await s.tx
    .update(billCaptures)
    .set({ discardedAt: clockNow() })
    .where(
      and(
        eq(billCaptures.orgId, s.actor.orgId),
        eq(billCaptures.ownerId, bill.id),
        isNull(billCaptures.discardedAt),
      ),
    );
  await s.audit({
    action: 'expenses.bill.remove',
    entityType: AUDIT.bill,
    entityId: bill.id,
    metadata: { claimId: claim.id, lineNo: bill.lineNo },
  });
  await refreshFlags(s, claim);
}

async function ownBill(s: ScopedSession, billId: string): Promise<BillRow> {
  const [bill] = await s.tx
    .select()
    .from(expenseBills)
    .where(and(eq(expenseBills.orgId, s.actor.orgId), eq(expenseBills.id, billId)))
    .for('update');
  if (!bill) throw new NotFoundError();
  return bill;
}

/**
 * Re-evaluates every bill of a claim against policy and stores what was found on each bill (the
 * flags everyone sees) and whether its category is taxable. A bill's day and month totals include
 * the person's bills on other claims in progress or decided and the other bills of this claim.
 */
export async function refreshFlags(
  s: ScopedSession,
  claim: ClaimRow,
): Promise<{ flags: Map<string, BillFlag[]>; versionIds: string[] }> {
  const bills = await s.tx
    .select()
    .from(expenseBills)
    .where(eq(expenseBills.claimId, claim.id))
    .orderBy(asc(expenseBills.lineNo));
  const today = await orgToday(s);
  const book = await policyBook(s);
  const window = readWindow(book, today);
  const months = [...new Set(bills.map((b) => b.billDate.slice(0, 7)))];
  const cats = [...new Set(bills.map((b) => b.categoryCode))];
  const prior =
    bills.length === 0
      ? []
      : await s.tx
          .select({
            date: expenseBills.billDate,
            category: expenseBills.categoryCode,
            amount: sql<string>`coalesce(${expenseBills.verifiedAmountPaise}, ${expenseBills.amountPaise})`,
          })
          .from(expenseBills)
          .innerJoin(expenseClaims, eq(expenseClaims.id, expenseBills.claimId))
          .where(
            and(
              eq(expenseBills.orgId, s.actor.orgId),
              eq(expenseBills.personId, claim.personId),
              ne(expenseBills.claimId, claim.id),
              inArray(expenseClaims.status, [...COUNTED]),
              ne(expenseBills.lineStatus, 'rejected'),
              inArray(expenseBills.categoryCode, cats),
              sql`to_char(${expenseBills.billDate}, 'YYYY-MM') in (${sql.join(
                months.map((m) => sql`${m}`),
                sql`, `,
              )})`,
            ),
          );
  const flags = new Map<string, BillFlag[]>();
  const versionIds = new Set<string>();
  for (const bill of bills) {
    const policy = readLinePolicy(book, {
      gradeCode: claim.gradeCode,
      categoryCode: bill.categoryCode,
      date: bill.billDate,
    });
    policy?.versionIds.forEach((v) => versionIds.add(v));
    const sameCat = (o: { category: string }) => o.category === bill.categoryCode;
    const others = bills
      .filter((o) => o.id !== bill.id && o.categoryCode === bill.categoryCode)
      .map((o) => ({
        date: o.billDate,
        category: o.categoryCode,
        amount: o.amountPaise.toString(),
      }));
    const pool = [...prior, ...others].filter(sameCat);
    const total = (match: (date: string) => boolean) =>
      pool.filter((o) => match(o.date)).reduce((acc, o) => acc + BigInt(o.amount), 0n);
    const found = evaluateBill({
      amount: bill.amountPaise,
      billDate: bill.billDate,
      today,
      emergency: claim.kind === 'emergency',
      hasFile: bill.documentId !== null,
      policy,
      window,
      sameDayOthers: total((d) => d === bill.billDate),
      sameMonthOthers: total((d) => d.slice(0, 7) === bill.billDate.slice(0, 7)),
    });
    flags.set(bill.id, found);
    await s.tx
      .update(expenseBills)
      .set({ flags: found, taxable: policy?.taxable ?? false })
      .where(eq(expenseBills.id, bill.id));
  }
  return { flags, versionIds: [...versionIds] };
}

// ---------------------------------------------------------------------------------------------
// Bill files

export interface BillUploadInput {
  fileName: string;
  mediaType: string;
  sizeBytes: number;
}

/** Step 1 of a browser upload of a bill's file: checks, then a signed PUT URL. */
export async function requestBillUpload(
  s: ScopedSession,
  billId: string,
  input: BillUploadInput,
  deps: DocumentDeps = {},
) {
  const bill = await ownBill(s, billId);
  const claim = await editableClaim(s, bill.claimId, false);
  await assertFileAllowed(s, claim);
  const ticket = await requestUpload(
    delegated(s, ['documents.document.upload']),
    {
      typeKey: BILL_DOCUMENT_TYPE,
      ownerEntityType: BILL_OWNER_TYPE,
      ownerEntityId: bill.id,
      subjectUserId: claim.personId,
      legalEntityId: claim.legalEntityId,
      departmentId: claim.departmentId,
      title: `Bill ${bill.lineNo} of ${claim.serial ?? 'a draft claim'}`,
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
      expiresOn: null,
      ...(bill.documentId ? { documentId: bill.documentId } : {}),
    },
    deps,
  );
  await s.audit({
    action: 'expenses.bill.upload_requested',
    entityType: AUDIT.bill,
    entityId: bill.id,
  });
  return ticket;
}

/** Editable claims take files; an emergency claim takes the files of its bills after it is submitted or paid. */
async function assertFileAllowed(s: ScopedSession, claim: ClaimRow): Promise<void> {
  if (EDITABLE.includes(claim.status as ClaimStatus)) return;
  if (claim.kind === 'emergency' && claim.billsPending && claim.status !== 'rejected') return;
  void s;
  throw new ConflictError('errors.expenses.notEditable');
}

/** Step 2: the server checks the uploaded object, creates the document version and links it to the bill. */
export async function completeBillUpload(
  s: ScopedSession,
  billId: string,
  intentId: string,
  deps: DocumentDeps = {},
  position: PositionInput = NO_POSITION,
): Promise<{ documentId: string; rejected?: undefined } | Refused> {
  const bill = await ownBill(s, billId);
  const claim = await editableClaim(s, bill.claimId);
  await assertFileAllowed(s, claim);
  const result = await commitBillPhoto(
    s,
    {
      intentId,
      owner: {
        ownerKind: 'expense_bill',
        ownerEntityType: BILL_OWNER_TYPE,
        ownerId: bill.id,
        claimId: claim.id,
        personId: claim.personId,
        legalEntityId: claim.legalEntityId,
      },
      documents: delegated(s, ['documents.document.upload']),
      position,
    },
    deps,
  );
  if (result.rejected !== undefined) return { rejected: result.rejected };
  const late = !EDITABLE.includes(claim.status as ClaimStatus);
  await s.tx
    .update(expenseBills)
    .set({
      documentId: result.documentId,
      // Asked again while the claim can still be written; a late file cannot take the reason away.
      ...(late ? {} : { duplicateReason: null }),
      late,
      updatedBy: s.actor.userId,
    })
    .where(eq(expenseBills.id, bill.id));
  await s.audit({
    action: 'expenses.bill.file_added',
    entityType: AUDIT.bill,
    entityId: bill.id,
    metadata: { claimId: claim.id, documentId: result.documentId },
  });
  if (late) {
    await recordEvent(s, claim, { action: 'bill_file_added', detail: { line: bill.lineNo } });
  }
  await refreshFlags(s, claim);
  return { documentId: result.documentId };
}

/** A short-lived download link for a bill's file, for anyone who may read the claim (audited by the store). */
export async function billFileDownload(s: ScopedSession, billId: string, deps: DocumentDeps = {}) {
  const [bill] = await s.tx
    .select()
    .from(expenseBills)
    .where(and(eq(expenseBills.orgId, s.actor.orgId), eq(expenseBills.id, billId)));
  if (!bill) throw new NotFoundError();
  const claim = await readableClaim(s, bill.claimId);
  if (!bill.documentId) throw new NotFoundError();
  await s.audit({
    action: 'expenses.bill.file_download',
    entityType: AUDIT.bill,
    entityId: bill.id,
    metadata: { claimId: claim.id, documentId: bill.documentId },
  });
  return requestDownload(trustedSession(s), bill.documentId, {}, deps);
}

// ---------------------------------------------------------------------------------------------
// Submit and withdraw

export interface SubmitResult {
  claim: ClaimRow;
  flags: { lineNo: number; flags: BillFlag[] }[];
}

/** Everything the claimant needs to see before submitting (the same checks, nothing written but the flags). */
export async function checkClaim(s: ScopedSession, claimId: string) {
  const claim = await editableClaim(s, claimId);
  const { flags } = await refreshFlags(s, claim);
  const bills = await s.tx
    .select()
    .from(expenseBills)
    .where(eq(expenseBills.claimId, claim.id))
    .orderBy(asc(expenseBills.lineNo));
  const lines = countLines(bills.map((b) => flags.get(b.id) ?? []));
  const matches = await claimDuplicates(s, claim, bills);
  return {
    billCount: bills.length,
    needingReason: bills.filter((b) => matches.has(b.id) && !b.duplicateReason).length,
    blocked: lines.blocked,
    exceptions: lines.exception,
    overLimit: lines.overLimit,
    needingFile: lines.needingFile,
    total: bills.reduce((acc, b) => acc + b.amountPaise, 0n),
  };
}

export async function submitClaim(
  s: ScopedSession,
  claimId: string,
  options: { now?: Date; fromTrip?: boolean; forClaimant?: boolean } = {},
): Promise<SubmitResult> {
  const at = options.now ?? clockNow();
  const claim = await claimForStep(s, claimId, options);
  if (!EDITABLE.includes(claim.status as ClaimStatus))
    throw new ConflictError('errors.expenses.notEditable');
  assertStepFromTrip(claim, options.fromTrip);
  const bills = await s.tx
    .select()
    .from(expenseBills)
    .where(eq(expenseBills.claimId, claim.id))
    .orderBy(asc(expenseBills.lineNo));
  if (bills.length === 0) throw new ValidationError('errors.expenses.noBills');
  const today = await orgToday(s, at);
  const { flags, versionIds } = await refreshFlags(s, claim);
  const all = bills.flatMap((b) => flags.get(b.id) ?? []);
  if (blocking(all).length > 0) throw new ValidationError('errors.expenses.blockedLines');
  await lockBillsForSubmit(s, bills);
  requireReasons(bills, await claimDuplicates(s, claim, bills));
  const total = bills.reduce((acc, b) => acc + b.amountPaise, 0n);
  let serial = claim.serial;
  if (!serial) {
    serial = (
      await nextNumber(s.tx, {
        orgId: s.actor.orgId,
        kind: SEQUENCE_KIND,
        legalEntityId: claim.legalEntityId,
        onDate: today,
      })
    ).formatted;
  }
  // A claim sent back and submitted again starts its checks again.
  await s.tx
    .update(expenseBills)
    .set({
      lineStatus: 'pending',
      verifiedAmountPaise: null,
      verifierNote: null,
      verifiedBy: null,
      verifiedAt: null,
    })
    .where(eq(expenseBills.claimId, claim.id));
  const [row] = await s.tx
    .update(expenseClaims)
    .set({
      status: 'submitted',
      serial,
      claimedPaise: total,
      verifiedPaise: null,
      approvedPaise: null,
      hasException: needsException(all),
      billsPending: claim.kind === 'emergency',
      policyVersionIds:
        versionIds.length > 0 ? versionIds : policyVersionIds(await policyBook(s), today),
      submittedAt: at,
      submittedOn: today,
      verifierId: null,
      verifiedAt: null,
      updatedBy: s.actor.userId,
    })
    .where(eq(expenseClaims.id, claim.id))
    .returning();
  await s.audit({
    action: 'expenses.claim.submit',
    entityType: AUDIT.claim,
    entityId: claim.id,
    after: { serial, bills: bills.length, kind: claim.kind },
  });
  await recordEvent(s, claim, {
    action: 'submitted',
    toStatus: 'submitted',
    detail: { bills: bills.length, exceptions: all.filter((f) => f.action === 'exception').length },
  });
  if (claim.kind === 'emergency') await startApproval(s, row!, total, at);
  return {
    claim: row!,
    flags: bills.map((b) => ({ lineNo: b.lineNo, flags: flags.get(b.id) ?? [] })),
  };
}

/** Starts the approval request of a claim at its amount: the workflow (data) decides who approves. */
export async function startApproval(
  s: ScopedSession,
  claim: ClaimRow,
  amount: bigint,
  at: Date,
): Promise<string> {
  const today = await orgToday(s, at);
  const thresholds = thresholdFacts(amount, readThresholds(await policyBook(s), today));
  const request = await submitForApproval(
    s,
    {
      entityType: claim.kind === 'emergency' ? EMERGENCY_ENTITY : CLAIM_ENTITY,
      entityId: claim.id,
      makerId: claim.claimantUserId ?? s.actor.userId!,
      title: `Expense claim ${claim.serial}`,
      facts: {
        subjectId: claim.personId,
        legalEntityId: claim.legalEntityId,
        ...(claim.departmentId ? { departmentId: claim.departmentId } : {}),
        amountPaise: amount,
        hasException: claim.hasException,
        needsFinance: thresholds.needsFinance,
        needsDirector: thresholds.needsDirector,
      },
    },
    { now: at },
  );
  await s.tx
    .update(expenseClaims)
    .set({ approvalRequestId: request.id })
    .where(eq(expenseClaims.id, claim.id));
  return request.id;
}

export async function withdrawClaim(
  s: ScopedSession,
  claimId: string,
  options: { fromTrip?: boolean; forClaimant?: boolean } = {},
): Promise<ClaimRow> {
  const claim = await claimForStep(s, claimId, options);
  assertStepFromTrip(claim, options.fromTrip);
  if (!['draft', 'sent_back', 'submitted', 'verified'].includes(claim.status)) {
    throw new ConflictError('errors.expenses.cannotWithdraw');
  }
  if (claim.status === 'verified' || (claim.status === 'submitted' && claim.kind === 'emergency')) {
    // The request is open with the approvers: withdrawing it ends the claim through the engine's handler.
    if (claim.approvalRequestId) {
      await withdrawRequest(s, claim.approvalRequestId, { comment: null });
      const [fresh] = await s.tx.select().from(expenseClaims).where(eq(expenseClaims.id, claim.id));
      return fresh!;
    }
  }
  const [row] = await s.tx
    .update(expenseClaims)
    .set({ status: 'withdrawn', updatedBy: s.actor.userId })
    .where(eq(expenseClaims.id, claim.id))
    .returning();
  await s.audit({ action: 'expenses.claim.withdraw', entityType: AUDIT.claim, entityId: claim.id });
  await recordEvent(s, claim, { action: 'withdrawn', toStatus: 'withdrawn' });
  return row!;
}

// ---------------------------------------------------------------------------------------------
// Reads

export interface BillView {
  id: string;
  lineNo: number;
  billDate: string;
  categoryCode: string;
  categoryName: string;
  vendor: string;
  billNumber: string | null;
  description: string;
  amountPaise: string;
  projectCode: string | null;
  projectName: string | null;
  costCentreCode: string | null;
  costCentreName: string | null;
  hasFile: boolean;
  fileLate: boolean;
  gstin: string | null;
  taxableValuePaise: string | null;
  cgstPaise: string | null;
  sgstPaise: string | null;
  igstPaise: string | null;
  cessPaise: string | null;
  fieldSources: BillRow['fieldSources'];
  flags: BillFlag[];
  lineStatus: string;
  verifiedAmountPaise: string | null;
  verifierNote: string | null;
  taxable: boolean | null;
  duplicateReason: string | null;
  /** What this bill matches among bills claimed or paid before (filled by `getClaim`). */
  duplicates: BillMatch[];
  /** What was read from the photo and, for those allowed, where it was captured (by `getClaim`). */
  photo: BillPhotoView | null;
}

const str = (v: bigint | null): string | null => (v === null ? null : v.toString());

async function billViews(
  s: ScopedSession,
  claim: ClaimRow,
  ids?: string[],
  withChecks = false,
): Promise<BillView[]> {
  const rows = await s.tx
    .select()
    .from(expenseBills)
    .where(and(eq(expenseBills.claimId, claim.id), ids ? inArray(expenseBills.id, ids) : undefined))
    .orderBy(asc(expenseBills.lineNo));
  const categories = await dimensionNames(s, 'category');
  const projects = await dimensionNames(s, 'project');
  const centres = await dimensionNames(s, 'cost_centre');
  const matches = withChecks ? await claimDuplicates(s, claim, rows) : new Map();
  const photos = withChecks
    ? await photoViews(s, claim, new Map(rows.map((b) => [b.id, confirmedValues(b)])))
    : new Map<string, BillPhotoView>();
  return rows.map((b) => ({
    id: b.id,
    lineNo: b.lineNo,
    billDate: b.billDate,
    categoryCode: b.categoryCode,
    categoryName: categories.get(b.categoryCode) ?? b.categoryCode,
    vendor: b.vendor,
    billNumber: b.billNumber,
    description: b.description,
    amountPaise: b.amountPaise.toString(),
    projectCode: b.projectCode,
    projectName: b.projectCode ? (projects.get(b.projectCode) ?? b.projectCode) : null,
    costCentreCode: b.costCentreCode,
    costCentreName: b.costCentreCode ? (centres.get(b.costCentreCode) ?? b.costCentreCode) : null,
    hasFile: b.documentId !== null,
    fileLate: b.late,
    gstin: b.gstin,
    taxableValuePaise: str(b.taxableValuePaise),
    cgstPaise: str(b.cgstPaise),
    sgstPaise: str(b.sgstPaise),
    igstPaise: str(b.igstPaise),
    cessPaise: str(b.cessPaise),
    fieldSources: b.fieldSources,
    flags: b.flags as BillFlag[],
    lineStatus: b.lineStatus,
    verifiedAmountPaise: str(b.verifiedAmountPaise),
    verifierNote: b.verifierNote,
    taxable: b.taxable,
    duplicateReason: b.duplicateReason,
    duplicates: matches.get(b.id) ?? [],
    photo: photos.get(b.id) ?? null,
  }));
}

export interface ClaimSummary {
  id: string;
  serial: string | null;
  kind: ClaimKind;
  status: ClaimStatus;
  purpose: string;
  personId: string;
  personName: string;
  onBehalf: boolean;
  submittedOn: string | null;
  claimedPaise: string;
  verifiedPaise: string | null;
  approvedPaise: string | null;
  paidPaise: string | null;
  route: string | null;
  billsPending: boolean;
  hasException: boolean;
  legalEntityId: string;
  taxablePaise: string | null;
  nonTaxablePaise: string | null;
  originalsRequired: boolean;
  originalsReceived: boolean;
  nextStep: string | null;
  billCount: number;
  overLimit: number;
  /** Paid with salary, but the person's pay is on hold: waits for the run that releases it. */
  payHold: boolean;
  /** The trip this claim settles, if any: its payment or recovery is the trip's settlement. */
  tripId: string | null;
}

export async function summariesOf(s: ScopedSession, rows: ClaimRow[]): Promise<ClaimSummary[]> {
  if (rows.length === 0) return [];
  const names = await personLines(
    s,
    rows.map((r) => r.personId),
  );
  const bills = await s.tx
    .select({
      claimId: expenseBills.claimId,
      flags: expenseBills.flags,
      amount: expenseBills.amountPaise,
    })
    .from(expenseBills)
    .where(
      inArray(
        expenseBills.claimId,
        rows.map((r) => r.id),
      ),
    );
  const counts = new Map<string, { n: number; over: number; sum: bigint }>();
  for (const b of bills) {
    const c = counts.get(b.claimId) ?? { n: 0, over: 0, sum: 0n };
    c.n += 1;
    c.sum += b.amount;
    if (isOverLimit(b.flags as BillFlag[])) c.over += 1;
    counts.set(b.claimId, c);
  }
  const held = await heldClaimIds(s, rows);
  return rows.map((r) => ({
    id: r.id,
    serial: r.serial,
    kind: r.kind as ClaimKind,
    status: r.status as ClaimStatus,
    purpose: r.purpose,
    personId: r.personId,
    personName: names.get(r.personId)?.fullName ?? '',
    onBehalf: r.onBehalf,
    submittedOn: r.submittedOn,
    // A draft has no claimed total yet: it shows what its bills add up to so far.
    claimedPaise: (r.status === 'draft' || r.status === 'sent_back'
      ? (counts.get(r.id)?.sum ?? 0n)
      : r.claimedPaise
    ).toString(),
    verifiedPaise: str(r.verifiedPaise),
    approvedPaise: str(r.approvedPaise),
    paidPaise: str(r.paidPaise),
    route: r.route,
    billsPending: r.billsPending,
    hasException: r.hasException,
    legalEntityId: r.legalEntityId,
    taxablePaise: str(r.taxablePaise),
    nonTaxablePaise: str(r.nonTaxablePaise),
    originalsRequired: r.originalsRequired,
    originalsReceived: r.originalsReceivedOn !== null,
    nextStep: nextStepOf(r.status as ClaimStatus, r.kind as ClaimKind),
    billCount: counts.get(r.id)?.n ?? 0,
    overLimit: counts.get(r.id)?.over ?? 0,
    payHold: held.has(r.id),
    tripId: r.tripId,
  }));
}

/** The caller's own claims (as claimant or as the person who raised them), newest first. */
export async function listMyClaims(s: ScopedSession): Promise<ClaimSummary[]> {
  if (!hasPermission(s.actor, p['expenses.claim.create']) || !s.actor.userId)
    throw new AccessDeniedError();
  const own = await ownPerson(s).catch(() => null);
  const me = s.actor.userId;
  const rows = await s.tx
    .select()
    .from(expenseClaims)
    .where(
      and(
        eq(expenseClaims.orgId, s.actor.orgId),
        own
          ? sql`(${expenseClaims.personId} = ${own.personId} or ${expenseClaims.raisedBy} = ${me})`
          : sql`${expenseClaims.raisedBy} = ${me}`,
      ),
    )
    .orderBy(desc(expenseClaims.createdAt))
    .limit(200);
  return summariesOf(s, rows);
}

/** Claims in the caller's read scope, newest first. */
export async function listClaims(
  s: ScopedSession,
  filter: {
    status?: ClaimStatus[] | undefined;
    personId?: string | undefined;
    limit?: number | undefined;
  } = {},
): Promise<ClaimSummary[]> {
  const scope = await s.where(claimsResource, p['expenses.claim.read']);
  const rows = await s.tx
    .select()
    .from(expenseClaims)
    .where(
      and(
        scope,
        filter.status ? inArray(expenseClaims.status, filter.status) : undefined,
        filter.personId ? eq(expenseClaims.personId, filter.personId) : undefined,
        ne(expenseClaims.status, 'draft'),
      ),
    )
    .orderBy(desc(expenseClaims.submittedAt), desc(expenseClaims.serial))
    .limit(filter.limit ?? 200);
  return summariesOf(s, rows);
}

export interface TrailEvent {
  id: string;
  at: string;
  /** The organisation's date and time of the step (never the browser's, never UTC). */
  on: string;
  time: string;
  action: string;
  actorName: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  detail: Record<string, string | number | boolean | null>;
}

export interface ApprovalView {
  id: string;
  status: string;
  steps: { name: string; status: string; approvers: string[] }[];
  /** The caller may decide it now (the screen shows the decision panel). */
  canDecide: boolean;
}

export interface ClaimDetail {
  claim: ClaimSummary & {
    emergencyNote: string | null;
    gradeCode: string | null;
    departmentName: string | null;
    employeeCode: string | null;
    raisedByName: string | null;
    paidOn: string | null;
    paidMode: string | null;
    paidReference: string | null;
    originalsReceivedOn: string | null;
    approvalRequestId: string | null;
    legalEntityId: string;
    verifierId: string | null;
    approverId: string | null;
  };
  bills: BillView[];
  events: TrailEvent[];
  approval: ApprovalView | null;
  can: {
    edit: boolean;
    withdraw: boolean;
    verify: boolean;
    pay: boolean;
    recordOriginals: boolean;
    /** The claimant, or whoever raised an emergency claim, may still add the files of its bills. */
    attach: boolean;
  };
}

/** One claim with its bills, trail and approval, for the claimant and for staff in scope. */
export async function getClaim(
  s: ScopedSession,
  id: string,
  at: Date = clockNow(),
): Promise<ClaimDetail> {
  let claim: ClaimRow;
  try {
    claim = await readableClaim(s, id);
  } catch (e) {
    // The person who raised a claim can read it even when the person's scope no longer covers them.
    if (!(e instanceof NotFoundError)) throw e;
    claim = await editableClaim(s, id, false);
  }
  const [summary] = await summariesOf(s, [claim]);
  const bills = await billViews(s, claim, undefined, true);
  const events = await s.tx
    .select()
    .from(expenseClaimEvents)
    .where(eq(expenseClaimEvents.claimId, claim.id))
    .orderBy(asc(expenseClaimEvents.at));
  const lines = await personLines(s, [claim.personId]);
  const raiser = await s.tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, claim.raisedBy)));
  const departments = await departmentNames(s, [claim.departmentId]);
  let approval: ApprovalView | null = null;
  if (claim.approvalRequestId) {
    try {
      const detail = await getRequestDetail(s, claim.approvalRequestId, at);
      const round = Math.max(...detail.steps.map((x) => x.round), 1);
      approval = {
        id: detail.request.id,
        status: detail.request.status,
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
        canDecide: detail.can.decide,
      };
    } catch {
      approval = null; // the caller may not read the approval: the claim's own trail still shows the steps
    }
  }
  const zone = await orgTimeZone(s);
  const timeFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const me = s.actor.userId;
  const editable = EDITABLE.includes(claim.status as ClaimStatus);
  const mine = me !== null && (claim.claimantUserId === me || claim.raisedBy === me);
  const canVerify =
    hasPermission(s.actor, p['expenses.claim.verify']) &&
    me !== claim.claimantUserId &&
    ((claim.kind === 'regular' && claim.status === 'submitted') ||
      (claim.kind === 'emergency' &&
        claim.billsPending &&
        ['submitted', 'approved', 'paid'].includes(claim.status)));
  return {
    claim: {
      ...summary!,
      emergencyNote: claim.emergencyNote,
      gradeCode: claim.gradeCode,
      departmentName: claim.departmentId ? (departments.get(claim.departmentId) ?? null) : null,
      employeeCode: lines.get(claim.personId)?.employeeCode ?? null,
      raisedByName: raiser[0]?.name ?? null,
      paidOn: claim.paidOn,
      paidMode: claim.paidMode,
      paidReference: claim.paidReference,
      originalsReceivedOn: claim.originalsReceivedOn,
      approvalRequestId: claim.approvalRequestId,
      verifierId: claim.verifierId,
      approverId: claim.approverId,
    },
    bills,
    events: events.map((e) => ({
      id: e.id,
      at: e.at.toISOString(),
      on: businessDate(zone, e.at),
      time: timeFormat.format(e.at),
      action: e.action,
      actorName: e.actorName,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      note: e.note,
      detail: e.detail,
    })),
    approval,
    can: {
      edit: mine && editable,
      withdraw:
        !claim.tripId &&
        mine &&
        (editable || claim.status === 'submitted' || claim.status === 'verified'),
      verify: canVerify,
      pay:
        hasPermission(s.actor, p['expenses.claim.pay']) &&
        claim.status === 'approved' &&
        me !== claim.claimantUserId &&
        me !== claim.approverId,
      attach: mine && !editable && claim.kind === 'emergency' && claim.billsPending,
      recordOriginals:
        hasPermission(s.actor, p['expenses.originals.record']) &&
        ['submitted', 'verified', 'approved', 'paid'].includes(claim.status),
    },
  };
}

export { addDaysTo, monthRange };

/** The people the caller may raise an emergency claim for (their team, or wider for HR), by name. */
export async function raisablePeople(
  s: ScopedSession,
): Promise<{ personId: string; name: string }[]> {
  if (!hasPermission(s.actor, p['expenses.claim.raise'])) throw new AccessDeniedError();
  const condition = await personCondition(s, p['expenses.claim.raise']);
  const own = await ownPerson(s).catch(() => null);
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(condition, eq(people.active, true), own ? ne(people.id, own.personId) : undefined))
    .orderBy(asc(people.fullName))
    .limit(300);
  return rows.map((r) => ({ personId: r.id, name: r.name }));
}

export interface LimitsView {
  allowed: boolean;
  perBillPaise: string;
  perDayPaise: string;
  perMonthPaise: string;
  action: 'block' | 'exception';
  fileRequiredOverPaise: string;
  windowDays: number;
}

/** The limits that apply to a category for the claim's grade on a date, so the claimant sees them while typing. */
export async function describeLimits(
  s: ScopedSession,
  claimId: string,
  categoryCode: string,
  billDate: string,
): Promise<LimitsView | null> {
  const claim = await editableClaim(s, claimId, false);
  if (!isDate(billDate)) throw new ValidationError('errors.expenses.badBillDate');
  const book = await policyBook(s);
  const policy = readLinePolicy(book, { gradeCode: claim.gradeCode, categoryCode, date: billDate });
  if (!policy) return null;
  const window = readWindow(book, await orgToday(s));
  return {
    allowed: policy.allowed,
    perBillPaise: policy.perBill.toString(),
    perDayPaise: policy.perDay.toString(),
    perMonthPaise: policy.perMonth.toString(),
    action: policy.overLimitAction,
    fileRequiredOverPaise: policy.fileRequiredOver.toString(),
    windowDays: window.days,
  };
}

export interface ClaimMatch {
  id: string;
  serial: string | null;
  purpose: string;
  personName: string;
  status: ClaimStatus;
  /** Claimed or raised by the viewer (it opens under "My claims"). */
  mine: boolean;
}

/**
 * Global search (UI-07): claims the viewer may open where the claim number, purpose and claimant's
 * name hold every word, newest first: their own (as `listMyClaims`) and, in their read scope,
 * anyone's except drafts (as `listClaims`). No amounts. One statement. `words` are lower case.
 */
export async function findClaims(
  s: ScopedSession,
  words: readonly string[],
  limit: number,
): Promise<ClaimMatch[]> {
  if (words.length === 0) return [];
  const me = s.actor.userId;
  const own =
    me && hasPermission(s.actor, p['expenses.claim.create'])
      ? sql`(${expenseClaims.raisedBy} = ${me} or ${expenseClaims.personId} in (select id from people where user_id = ${me} and org_id = ${s.actor.orgId}))`
      : null;
  const read = hasPermission(s.actor, p['expenses.claim.read'])
    ? and(
        await s.where(claimsResource, p['expenses.claim.read']),
        ne(expenseClaims.status, 'draft'),
      )
    : null;
  if (!own && !read) return [];
  const text = sql`lower(concat_ws(' ', ${expenseClaims.serial}, ${expenseClaims.purpose}, ${people.fullName}))`;
  const rows = await s.tx
    .select({
      id: expenseClaims.id,
      serial: expenseClaims.serial,
      purpose: expenseClaims.purpose,
      personName: people.fullName,
      status: expenseClaims.status,
      mine: own ? sql<boolean>`coalesce(${own}, false)` : sql<boolean>`false`,
    })
    .from(expenseClaims)
    .innerJoin(people, eq(people.id, expenseClaims.personId))
    .where(
      and(
        eq(expenseClaims.orgId, s.actor.orgId),
        or(...[own, read].filter((part) => part != null)),
        ...words.map((word) => sql`strpos(${text}, ${word}) > 0`),
      ),
    )
    .orderBy(desc(expenseClaims.createdAt), desc(expenseClaims.id))
    .limit(limit);
  return rows.map((row) => ({ ...row, status: row.status as ClaimStatus }));
}
