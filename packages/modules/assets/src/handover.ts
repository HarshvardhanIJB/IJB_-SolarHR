import { z } from 'zod';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from '@solarhr/db/orm';
import {
  assetClearanceLines,
  assetClearances,
  assetHandovers,
  assetHoldings,
  assets,
  assetTypes,
  people,
  signingRequests,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { requestDownload, storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import { createSigningRequest, requestSigningDownload, signDocument } from '@solarhr/core/esign';
import { simplePdf } from '@solarhr/module-joining';
import { listKits } from './catalog';
import { AUDIT, DOCUMENT_TYPES } from './constants';
import {
  assetsResource,
  coversPerson,
  delegated,
  handoversResource,
  myPersonId,
  orgToday,
  requireUser,
  seatOfPerson,
  SIGNING_GRANTS,
  trustedSession,
  type PersonSeat,
} from './context';
import { assetEvents, notifyQuietly } from './notify';
import { assetsPermissions as p } from './permissions';
import { policyBook, signingWindowDays } from './policy';
import { CONDITIONS } from './pure/constants';
import { openClearanceOf } from './recovery-figure';
import { recordAssetEvent, stockScope } from './register';

/*
 * Issue and return. A handover lists what a person was given; the person confirms it by signing on
 * their own account (the second person of the issue). Nobody issues to or takes back from
 * themselves.
 */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const handoverInput = z.object({
  personId: z.uuid(),
  issuedOn: date.optional(),
  note: z.string().trim().max(500).nullish(),
  kitId: z.uuid().nullish(),
  items: z
    .array(
      z.object({
        typeId: z.uuid(),
        assetId: z.uuid().nullish(),
        quantity: z.number().int().min(1).max(50).default(1),
        size: z.string().trim().max(12).nullish(),
        accessLevel: z.string().trim().max(40).nullish(),
        condition: z.enum(CONDITIONS).default('good'),
        note: z.string().trim().max(300).nullish(),
      }),
    )
    .min(1)
    .max(30),
});
export type HandoverInput = z.input<typeof handoverInput>;

const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The seat of a person the actor may hand things to or take them back from. */
async function requireHolderInScope(
  s: ScopedSession,
  personId: string,
  today: string,
): Promise<PersonSeat> {
  if (!hasPermission(s.actor, p['assets.register.manage'])) throw new AccessDeniedError();
  const seat = await seatOfPerson(s, personId, today);
  if (!(await coversPerson(s, p['assets.register.manage'], seat))) throw new NotFoundError();
  if (seat.userId && seat.userId === s.actor.userId)
    throw new ConflictError('errors.assets.ownItems');
  return seat;
}

/**
 * Whether one piece of equipment can be put on the account of someone who has left, on a day they
 * still worked. Not when someone else has held it since (it did come back), nor when its value was
 * already recovered from this person. The asset's row is locked by the caller, so what is read here
 * cannot change before the handover commits.
 */
async function refuseLateAsset(
  s: ScopedSession,
  input: { assetId: string; personId: string; issuedOn: string },
): Promise<void> {
  const t = trustedSession(s);
  const [since] = await t.tx
    .select({ id: assetHoldings.id })
    .from(assetHoldings)
    .where(
      and(
        eq(assetHoldings.orgId, s.actor.orgId),
        eq(assetHoldings.assetId, input.assetId),
        ne(assetHoldings.personId, input.personId),
        ne(assetHoldings.outcome, 'cancelled'),
        or(isNull(assetHoldings.returnedOn), gt(assetHoldings.returnedOn, input.issuedOn)),
      ),
    )
    .limit(1);
  if (since) throw new ConflictError('errors.assets.heldSince');
  const [recovered] = await t.tx
    .select({ id: assetClearanceLines.id })
    .from(assetClearanceLines)
    .innerJoin(assetClearances, eq(assetClearances.id, assetClearanceLines.clearanceId))
    .innerJoin(assetHoldings, eq(assetHoldings.id, assetClearanceLines.holdingId))
    .where(
      and(
        eq(assetClearances.orgId, s.actor.orgId),
        eq(assetClearances.personId, input.personId),
        eq(assetClearances.status, 'approved'),
        eq(assetHoldings.assetId, input.assetId),
        gt(assetClearanceLines.finalPaise, 0n),
      ),
    )
    .limit(1);
  if (recovered) throw new ConflictError('errors.assets.alreadyRecovered');
}

/**
 * Hands things to a person. Someone who has left is given nothing more, but what they already had
 * and nobody recorded (or recorded as returned by mistake) can still be put on their account: dated
 * on or before their last day, with a written reason. It is then held, so a clearance can be opened
 * for it, and a second person approves what is recovered. They are not asked to sign: it is the
 * company's own late record, not their receipt.
 */
export async function issueHandover(
  s: ScopedSession,
  raw: HandoverInput,
  deps: DocumentDeps = {},
): Promise<{ id: string; acknowledgement: 'requested' | 'no_login' | 'not_asked' }> {
  const parsed = handoverInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.assets.invalid');
  const input = parsed.data;
  const userId = requireUser(s);
  const orgId = s.actor.orgId;
  const today = await orgToday(s.tx, orgId, deps.now?.());
  const issuedOn = input.issuedOn ?? today;
  if (issuedOn > today) throw new ValidationError('errors.assets.futureDate');
  const seat = await requireHolderInScope(s, input.personId, today);
  if (!seat.employmentId) throw new ConflictError('errors.assets.noEmployment');
  const leftOn = seat.exitDate && seat.exitDate < today ? seat.exitDate : null;
  const reason = input.note?.trim() ?? '';
  if (leftOn) {
    if (!input.issuedOn || issuedOn > leftOn) throw new ConflictError('errors.assets.hasLeft');
    if (reason.length < 5) throw new ValidationError('errors.assets.reasonRequired');
  }
  // Anything issued now would be in no line of that clearance and never be recovered.
  if (await openClearanceOf(trustedSession(s), input.personId))
    throw new ConflictError('errors.assets.clearanceOpen');

  const types = await s.tx
    .select()
    .from(assetTypes)
    .where(
      and(
        eq(assetTypes.orgId, orgId),
        inArray(
          assetTypes.id,
          input.items.map((i) => i.typeId),
        ),
      ),
    );
  const assetIds = input.items.map((i) => i.assetId).filter((id): id is string => Boolean(id));
  if (new Set(assetIds).size !== assetIds.length) throw new ValidationError('errors.assets.twice');

  const scope = { legalEntityId: seat.legalEntityId, departmentId: seat.departmentId };
  const [handover] = await s.tx
    .insert(assetHandovers)
    .values({
      orgId,
      personId: input.personId,
      issuedOn,
      note: input.note ?? null,
      kitId: input.kitId ?? null,
      ...scope,
      createdBy: userId,
      updatedBy: userId,
    })
    .returning({ id: assetHandovers.id });

  const lines: string[] = [];
  for (const item of input.items) {
    const type = types.find((t) => t.id === item.typeId);
    if (!type || !type.active) throw new ValidationError('errors.assets.unknownType');
    if (type.sizes.length > 0 && !(item.size && type.sizes.includes(item.size)))
      throw new ValidationError('errors.assets.sizeRequired');
    if (type.family === 'access' && !item.accessLevel)
      throw new ValidationError('errors.assets.levelRequired');
    let asset: typeof assets.$inferSelect | undefined;
    if (type.family === 'equipment') {
      if (!item.assetId) throw new ValidationError('errors.assets.pickAsset');
      [asset] = await s.tx
        .select()
        .from(assets)
        .where(
          and(
            await s.where(assetsResource, p['assets.register.manage']),
            eq(assets.id, item.assetId),
          ),
        )
        .for('update');
      if (!asset || asset.typeId !== type.id) throw new NotFoundError();
      if (asset.status !== 'in_stock') throw new ConflictError('errors.assets.notInStock');
      if (leftOn)
        await refuseLateAsset(s, { assetId: asset.id, personId: input.personId, issuedOn });
    }
    const quantity = type.family === 'consumable' ? item.quantity : 1;
    await s.tx.insert(assetHoldings).values({
      orgId,
      handoverId: handover!.id,
      personId: input.personId,
      typeId: type.id,
      family: type.family,
      assetId: asset?.id ?? null,
      quantity,
      size: type.sizes.length > 0 ? item.size! : null,
      systemName: type.family === 'access' ? type.systemName : null,
      accessLevel: type.family === 'access' ? item.accessLevel! : null,
      issuedOn,
      issueCondition: type.family === 'access' ? 'new' : item.condition,
      issueNote: item.note ?? null,
      // Nothing is replaced for someone who has left.
      replacementDueOn:
        type.replacementDays && !leftOn ? addDays(issuedOn, type.replacementDays) : null,
      ...scope,
      createdBy: userId,
      updatedBy: userId,
    });
    if (asset) {
      await s.tx
        .update(assets)
        .set({ status: 'issued', custodianPersonId: input.personId, ...scope, updatedBy: userId })
        .where(eq(assets.id, asset.id));
      await recordAssetEvent(s, {
        assetId: asset.id,
        kind: 'issued',
        onDate: issuedOn,
        personId: input.personId,
        detail: {
          condition: item.condition,
          handoverId: handover!.id,
          fromDepartmentId: asset.departmentId,
          fromLegalEntityId: asset.legalEntityId,
          ...(leftOn ? { recordedAfterExit: true } : {}),
        },
      });
    }
    lines.push(
      describeItem({
        typeName: type.name,
        family: type.family,
        tag: asset?.tag ?? null,
        serialNo: asset?.serialNo ?? null,
        assetName: asset?.name ?? null,
        quantity,
        size: type.sizes.length > 0 ? item.size! : null,
        systemName: type.systemName,
        accessLevel: item.accessLevel ?? null,
      }) + (type.family === 'access' ? '' : ` — condition: ${item.condition}`),
    );
  }
  await s.audit({
    action: leftOn ? 'assets.handover.record_after_exit' : 'assets.handover.issue',
    entityType: AUDIT.handover,
    entityId: handover!.id,
    after: {
      personId: input.personId,
      items: input.items.length,
      issuedOn,
      ...(leftOn ? { lastDay: leftOn, reason } : {}),
    },
  });
  if (leftOn) return { id: handover!.id, acknowledgement: 'not_asked' };
  const acknowledgement = seat.userId
    ? await prepareSignature(s, handover!.id, seat, lines, issuedOn, deps)
    : false;
  if (acknowledgement) {
    await notifyQuietly(
      s,
      assetEvents.handover,
      [seat.userId],
      { count: String(input.items.length) },
      '/staff/me/assets',
    );
  }
  return { id: handover!.id, acknowledgement: acknowledgement ? 'requested' : 'no_login' };
}

export function describeItem(item: {
  typeName: string;
  family: string;
  tag: string | null;
  serialNo: string | null;
  assetName: string | null;
  quantity: number;
  size: string | null;
  systemName: string | null;
  accessLevel: string | null;
}): string {
  if (item.family === 'equipment')
    return `${item.typeName}: ${item.assetName} (${item.tag}${item.serialNo ? `, serial ${item.serialNo}` : ''})`;
  if (item.family === 'access') return `${item.systemName} (${item.accessLevel} access)`;
  return `${item.typeName}${item.size ? `, size ${item.size}` : ''} × ${item.quantity}`;
}

/** Makes the paper the person signs and opens the signing request. */
async function prepareSignature(
  s: ScopedSession,
  handoverId: string,
  seat: PersonSeat,
  lines: string[],
  issuedOn: string,
  deps: DocumentDeps,
): Promise<boolean> {
  const orgId = s.actor.orgId;
  const w = delegated(s, SIGNING_GRANTS);
  const day = issuedOn.split('-').reverse().join('-');
  const title = `Items received on ${day}`;
  const bytes = simplePdf(title, [
    `Received by: ${seat.fullName}${seat.employeeCode ? ` (${seat.employeeCode})` : ''}`,
    lines.map((line, i) => `${i + 1}. ${line}`).join('\n'),
    'I confirm that I received the items and access listed above. I will take care of them, use them for company work, and return them when asked or when I leave. Loss or damage may be recovered under the company asset policy.',
  ]);
  const stored = await storeDocument(
    w,
    {
      typeKey: DOCUMENT_TYPES.handover,
      ownerEntityType: 'people.person',
      ownerEntityId: seat.personId,
      subjectUserId: seat.personId,
      legalEntityId: seat.legalEntityId,
      departmentId: seat.departmentId,
      title,
      fileName: `handover-${issuedOn}.pdf`,
      mediaType: 'application/pdf',
      bytes,
      // Drawn by the system; the person signs it, they do not replace it.
      source: 'generated',
    },
    deps,
  );
  const now = (deps.now ?? (() => new Date()))();
  const days = signingWindowDays(await policyBook(s), await orgToday(s.tx, orgId, now));
  const request = await createSigningRequest(
    w,
    {
      documentId: stored.document.id,
      signers: [{ userId: seat.userId!, roleLabel: 'Employee' }],
      expiresAt: new Date(now.getTime() + days * 86_400_000),
      title,
    },
    deps,
  );
  await trustedSession(s)
    .tx.update(assetHandovers)
    .set({ documentId: stored.document.id, signingRequestId: request.id })
    .where(eq(assetHandovers.id, handoverId));
  return true;
}

/** For a handover made before the person had a login, or whose signing window ran out. */
export async function requestAcknowledgementAgain(
  s: ScopedSession,
  handoverId: string,
  deps: DocumentDeps = {},
): Promise<void> {
  const today = await orgToday(s.tx, s.actor.orgId, deps.now?.());
  const [handover] = await s.tx
    .select()
    .from(assetHandovers)
    .where(
      and(
        await s.where(handoversResource, p['assets.register.manage']),
        eq(assetHandovers.id, handoverId),
      ),
    )
    .for('update');
  if (!handover) throw new NotFoundError();
  if (handover.status !== 'issued') throw new ConflictError('errors.assets.alreadySigned');
  const seat = await requireHolderInScope(s, handover.personId, today);
  if (!seat.userId) throw new ConflictError('errors.assets.noLogin');
  if (handover.signingRequestId) {
    const [open] = await s.tx
      .select({ status: signingRequests.status })
      .from(signingRequests)
      .where(eq(signingRequests.id, handover.signingRequestId));
    if (open?.status === 'pending') throw new ConflictError('errors.assets.requestOpen');
  }
  const items = await holdingViews(s, eq(assetHoldings.handoverId, handoverId));
  await prepareSignature(
    s,
    handoverId,
    seat,
    items.map((i) => i.description),
    handover.issuedOn,
    deps,
  );
  await notifyQuietly(
    s,
    assetEvents.handover,
    [seat.userId],
    { count: String(items.length) },
    '/staff/me/assets',
  );
}

/** The signed-in person confirms their own handover. */
export async function signHandover(
  s: ScopedSession,
  input: {
    handoverId: string;
    method: 'typed' | 'drawn';
    typedName?: string | null;
    drawnPng?: string | null;
  },
  deps: DocumentDeps = {},
): Promise<void> {
  const personId = await myPersonId(s);
  if (!personId) throw new NotFoundError();
  const t = trustedSession(s);
  const [handover] = await t.tx
    .select()
    .from(assetHandovers)
    .where(and(eq(assetHandovers.id, input.handoverId), eq(assetHandovers.personId, personId)))
    .for('update');
  if (!handover) throw new NotFoundError();
  if (handover.status !== 'issued' || !handover.signingRequestId)
    throw new ConflictError('errors.assets.nothingToSign');
  await signDocument(
    s,
    {
      requestId: handover.signingRequestId,
      method: input.method,
      ...(input.typedName ? { typedName: input.typedName } : {}),
      ...(input.drawnPng
        ? { drawnPng: Uint8Array.from(Buffer.from(input.drawnPng, 'base64')) }
        : {}),
      consentAccepted: true,
    },
    deps,
  );
  await t.tx
    .update(assetHandovers)
    .set({ status: 'acknowledged', acknowledgedAt: new Date(), updatedBy: s.actor.userId })
    .where(eq(assetHandovers.id, handover.id));
  await s.audit({
    action: 'assets.handover.acknowledge',
    entityType: AUDIT.handover,
    entityId: handover.id,
    after: { status: 'acknowledged', method: input.method },
  });
}

/** The handover paper: for the person it is about, or for asset staff in scope. */
export async function handoverDocumentLink(
  s: ScopedSession,
  handoverId: string,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const t = trustedSession(s);
  const [handover] = await t.tx
    .select()
    .from(assetHandovers)
    .where(eq(assetHandovers.id, handoverId));
  if (!handover?.signingRequestId) throw new NotFoundError();
  const own = (await myPersonId(s)) === handover.personId;
  if (own) {
    const link = await requestSigningDownload(
      delegated(s, SIGNING_GRANTS),
      handover.signingRequestId,
      deps,
    );
    return { url: link.url, fileName: link.fileName };
  }
  if (!(await s.allows(handoversResource, p['assets.register.read'], handover)))
    throw new NotFoundError();
  const link = await requestDownload(delegated(s, SIGNING_GRANTS), handover.documentId!, {}, deps);
  return { url: link.url, fileName: link.fileName };
}

export const returnInput = z.object({
  holdingId: z.uuid(),
  returnedOn: date.optional(),
  condition: z.enum(CONDITIONS).default('good'),
  note: z.string().trim().max(300).nullish(),
});

/** Something comes back (or access is removed) while the person stays on. */
export async function returnHolding(
  s: ScopedSession,
  raw: z.input<typeof returnInput>,
): Promise<void> {
  const parsed = returnInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.assets.invalid');
  const input = parsed.data;
  const userId = requireUser(s);
  const today = await orgToday(s.tx, s.actor.orgId);
  const returnedOn = input.returnedOn ?? today;
  if (returnedOn > today) throw new ValidationError('errors.assets.futureDate');
  const t = trustedSession(s);
  const [holding] = await t.tx
    .select()
    .from(assetHoldings)
    .where(and(eq(assetHoldings.orgId, s.actor.orgId), eq(assetHoldings.id, input.holdingId)))
    .for('update');
  if (!holding) throw new NotFoundError();
  await requireHolderInScope(s, holding.personId, today);
  if (holding.outcome !== 'held') throw new ConflictError('errors.assets.alreadyReturned');
  if (returnedOn < holding.issuedOn) throw new ValidationError('errors.assets.beforeIssue');
  const damaged = input.condition === 'damaged';
  await s.tx
    .update(assetHoldings)
    .set({
      outcome: damaged ? 'returned_damaged' : 'returned',
      returnedOn,
      returnCondition: holding.family === 'access' ? null : input.condition,
      returnNote: input.note ?? null,
      updatedBy: userId,
    })
    .where(eq(assetHoldings.id, holding.id));
  // A draft clearance lists what is held; a pending one is checked again when it is approved.
  const open = await openClearanceOf(t, holding.personId);
  if (open?.status === 'draft')
    await t.tx
      .delete(assetClearanceLines)
      .where(
        and(
          eq(assetClearanceLines.clearanceId, open.id),
          eq(assetClearanceLines.holdingId, holding.id),
        ),
      );
  if (holding.assetId) {
    await t.tx
      .update(assets)
      .set({
        status: damaged ? 'under_repair' : 'in_stock',
        custodianPersonId: null,
        ...(await stockScope(t, holding.assetId)),
        updatedBy: userId,
      })
      .where(eq(assets.id, holding.assetId));
    await recordAssetEvent(s, {
      assetId: holding.assetId,
      kind: 'returned',
      onDate: returnedOn,
      personId: holding.personId,
      detail: { condition: input.condition },
    });
  }
  await s.audit({
    action: 'assets.holding.return',
    entityType: AUDIT.holding,
    entityId: holding.id,
    before: { outcome: 'held' },
    after: { outcome: damaged ? 'returned_damaged' : 'returned', returnedOn },
  });
}

export interface HoldingView {
  id: string;
  handoverId: string;
  personId: string;
  assetId: string | null;
  typeId: string;
  typeCode: string;
  typeName: string;
  family: 'equipment' | 'consumable' | 'access';
  /** The thing in one line. */
  description: string;
  tag: string | null;
  quantity: number;
  issuedOn: string;
  issueCondition: string;
  outcome: string;
  returnedOn: string | null;
  returnCondition: string | null;
  replacementDueOn: string | null;
}

/** Holdings matching a condition. No permission check: callers decide who may ask. */
export async function holdingViews(
  s: ScopedSession,
  where: ReturnType<typeof eq> | ReturnType<typeof and>,
): Promise<HoldingView[]> {
  const rows = await s.tx
    .select({
      holding: assetHoldings,
      type: assetTypes,
      tag: assets.tag,
      serialNo: assets.serialNo,
      assetName: assets.name,
    })
    .from(assetHoldings)
    .innerJoin(assetTypes, eq(assetTypes.id, assetHoldings.typeId))
    .leftJoin(assets, eq(assets.id, assetHoldings.assetId))
    .where(and(eq(assetHoldings.orgId, s.actor.orgId), where))
    .orderBy(asc(assetHoldings.issuedOn), asc(assetTypes.name), asc(assetHoldings.id));
  return rows.map(({ holding, type, tag, serialNo, assetName }) => ({
    id: holding.id,
    handoverId: holding.handoverId,
    personId: holding.personId,
    assetId: holding.assetId,
    typeId: holding.typeId,
    typeCode: type.code,
    typeName: type.name,
    family: holding.family,
    description: describeItem({
      typeName: type.name,
      family: holding.family,
      tag,
      serialNo,
      assetName,
      quantity: holding.quantity,
      size: holding.size,
      systemName: holding.systemName,
      accessLevel: holding.accessLevel,
    }),
    tag,
    quantity: holding.quantity,
    issuedOn: holding.issuedOn,
    issueCondition: holding.issueCondition,
    outcome: holding.outcome,
    returnedOn: holding.returnedOn,
    returnCondition: holding.returnCondition,
    replacementDueOn: holding.replacementDueOn,
  }));
}

export interface HandoverView {
  id: string;
  personId: string;
  personName: string;
  issuedOn: string;
  status: 'issued' | 'acknowledged' | 'cancelled';
  /** Whether a signature can be given now. */
  signing: 'pending' | 'signed' | 'unavailable';
  items: HoldingView[];
}

export async function handoverViews(
  s: ScopedSession,
  where: ReturnType<typeof eq> | ReturnType<typeof and>,
): Promise<HandoverView[]> {
  const rows = await s.tx
    .select({
      handover: assetHandovers,
      personName: people.fullName,
      signing: signingRequests.status,
    })
    .from(assetHandovers)
    .innerJoin(people, eq(people.id, assetHandovers.personId))
    .leftJoin(signingRequests, eq(signingRequests.id, assetHandovers.signingRequestId))
    .where(and(eq(assetHandovers.orgId, s.actor.orgId), where))
    .orderBy(desc(assetHandovers.issuedOn), desc(assetHandovers.createdAt))
    .limit(200);
  if (rows.length === 0) return [];
  const items = await holdingViews(
    s,
    inArray(
      assetHoldings.handoverId,
      rows.map((r) => r.handover.id),
    ),
  );
  return rows.map(({ handover, personName, signing }) => ({
    id: handover.id,
    personId: handover.personId,
    personName,
    issuedOn: handover.issuedOn,
    status: handover.status as HandoverView['status'],
    signing:
      handover.status === 'acknowledged'
        ? 'signed'
        : signing === 'pending'
          ? 'pending'
          : 'unavailable',
    items: items.filter((i) => i.handoverId === handover.id),
  }));
}

export async function listHandovers(
  s: ScopedSession,
  input: { personId?: string | undefined; waiting?: boolean | undefined } = {},
): Promise<HandoverView[]> {
  const scope = await s.where(handoversResource, p['assets.register.read']);
  return handoverViews(
    s,
    and(
      scope,
      input.personId ? eq(assetHandovers.personId, input.personId) : undefined,
      input.waiting ? eq(assetHandovers.status, 'issued') : undefined,
    ),
  );
}

/** People the actor may hand things to, with the standard kit that fits their seat. */
export async function handoverCandidates(s: ScopedSession, q: string) {
  if (!hasPermission(s.actor, p['assets.register.manage'])) throw new AccessDeniedError();
  const like = `%${q.trim().replace(/[\\%_]/g, '\\$&')}%`;
  const today = await orgToday(s.tx, s.actor.orgId);
  const found = await s.tx.execute<{ id: string }>(sql`
    select p.id from people p
     where p.org_id = ${s.actor.orgId}::uuid and p.active and p.full_name ilike ${like}
       and exists (select 1 from employments e where e.person_id = p.id
                    and (e.end_date is null or e.end_date >= ${today}::date))
     order by p.full_name limit 20`);
  const out: { personId: string; name: string; title: string | null; department: string | null }[] =
    [];
  for (const { id } of found.rows) {
    const seat = await seatOfPerson(s, id, today);
    if (seat.userId === s.actor.userId) continue;
    if (!(await coversPerson(s, p['assets.register.manage'], seat))) continue;
    out.push({
      personId: id,
      name: seat.fullName,
      title: seat.title,
      department: seat.departmentName,
    });
  }
  return out;
}

export interface SuggestedKit {
  today: string;
  person: { personId: string; name: string; title: string | null; department: string | null };
  /** Their last day, when they have left: only what they had by then can be recorded, with a reason. */
  leftOn: string | null;
  kits: { id: string; name: string; suggested: boolean }[];
  /** The lines of the chosen kit, with a free asset picked for each piece of equipment. */
  items: {
    typeId: string;
    typeName: string;
    family: 'equipment' | 'consumable' | 'access';
    quantity: number;
    accessLevel: string | null;
    assetId: string | null;
  }[];
  stock: { id: string; typeId: string; tag: string; name: string }[];
}

/** What to prefill when handing things to a person: the kit for their designation or grade. */
export async function prepareHandover(
  s: ScopedSession,
  input: { personId: string; kitId?: string | null | undefined },
): Promise<SuggestedKit> {
  const today = await orgToday(s.tx, s.actor.orgId);
  const seat = await requireHolderInScope(s, input.personId, today);
  const kits = (await listKits(s)).filter((k) => k.active);
  // The most exact fit first: designation and grade, then designation, then grade.
  const fit = (k: (typeof kits)[number]) => {
    if (k.designationId && k.designationId !== seat.designationId) return 0;
    if (k.gradeId && k.gradeId !== seat.gradeId) return 0;
    return (k.designationId ? 2 : 0) + (k.gradeId ? 1 : 0);
  };
  const best = [...kits].sort((a, b) => fit(b) - fit(a)).find((k) => fit(k) > 0);
  const leftOn = seat.exitDate && seat.exitDate < today ? seat.exitDate : null;
  // Someone who has left is not given a kit: only the missing item is recorded.
  const chosen = input.kitId ? kits.find((k) => k.id === input.kitId) : leftOn ? undefined : best;
  const stock = await s.tx
    .select({ id: assets.id, typeId: assets.typeId, tag: assets.tag, name: assets.name })
    .from(assets)
    .where(
      and(
        await s.where(assetsResource, p['assets.register.manage']),
        eq(assets.status, 'in_stock'),
      ),
    )
    .orderBy(asc(assets.tag));
  const used = new Set<string>();
  const items: SuggestedKit['items'] = [];
  for (const line of chosen?.items ?? []) {
    const times = line.family === 'equipment' ? line.quantity : 1;
    for (let i = 0; i < times; i++) {
      const free =
        line.family === 'equipment'
          ? stock.find((a) => a.typeId === line.typeId && !used.has(a.id))
          : undefined;
      if (free) used.add(free.id);
      items.push({
        typeId: line.typeId,
        typeName: line.typeName,
        family: line.family,
        quantity: line.family === 'consumable' ? line.quantity : 1,
        accessLevel: line.accessLevel,
        assetId: free?.id ?? null,
      });
    }
  }
  return {
    today,
    person: {
      personId: seat.personId,
      name: seat.fullName,
      title: seat.title,
      department: seat.departmentName,
    },
    leftOn,
    kits: kits.map((k) => ({ id: k.id, name: k.name, suggested: !leftOn && k.id === best?.id })),
    items,
    stock,
  };
}
