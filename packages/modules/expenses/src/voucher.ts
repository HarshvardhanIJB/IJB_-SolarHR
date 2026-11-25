import { and, asc, eq } from '@solarhr/db/orm';
import { expenseBills, expenseClaims, expenseVouchers, people, legalEntities } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  systemActor,
  withScope,
  type ScopedSession as Session,
} from '@solarhr/core';
import type { Database } from '@solarhr/db';
import { requestDownload, storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import { buildDocumentHtml, type PdfRenderer } from '@solarhr/core/templates';
import { AUDIT, VOUCHER_DOCUMENT_TYPE } from './constants';
import { readableClaim } from './claims';
import { departmentNames, personLines, trustedSession } from './person';
import { VOUCHER_LAYOUT_VERSION, claimVoucherBody, dayFirst, type VoucherData } from './pure';
import { dimensionNames } from './settings';

/*
 * The printable claim voucher (EXP-09): a PDF with the claim's serial and a QR that carries the
 * reference alone. Asked for from the claim, made by the worker (it renders with a browser), stored
 * as a core document, and made again when the claim changes. Anyone who may read the claim may
 * download it.
 */

export interface VoucherStatus {
  state: 'none' | 'queued' | 'ready' | 'failed';
  generatedAt: string | null;
  documentId: string | null;
}

export async function voucherStatus(s: Session, claimId: string): Promise<VoucherStatus> {
  await readableClaim(s, claimId);
  const [row] = await s.tx
    .select()
    .from(expenseVouchers)
    .where(and(eq(expenseVouchers.orgId, s.actor.orgId), eq(expenseVouchers.claimId, claimId)));
  if (!row) return { state: 'none', generatedAt: null, documentId: null };
  return {
    state: row.state as VoucherStatus['state'],
    generatedAt: row.generatedAt ? row.generatedAt.toISOString() : null,
    documentId: row.documentId,
  };
}

/** Asks for the voucher to be (re)made. A claim with no serial yet (a draft) has none. */
export async function requestVoucher(s: Session, claimId: string): Promise<VoucherStatus> {
  const claim = await readableClaim(s, claimId);
  if (!claim.serial) throw new ConflictError('errors.expenses.noSerial');
  await s.tx
    .insert(expenseVouchers)
    .values({
      orgId: s.actor.orgId,
      claimId: claim.id,
      personId: claim.personId,
      legalEntityId: claim.legalEntityId,
      departmentId: claim.departmentId,
      state: 'queued',
      requestedBy: s.actor.userId,
    })
    .onConflictDoUpdate({
      target: expenseVouchers.claimId,
      set: { state: 'queued', error: null, requestedBy: s.actor.userId },
    });
  await s.audit({
    action: 'expenses.voucher.request',
    entityType: AUDIT.voucher,
    entityId: claim.id,
  });
  return voucherStatus(s, claimId);
}

export async function voucherDownload(s: Session, claimId: string, deps: DocumentDeps = {}) {
  const claim = await readableClaim(s, claimId);
  const [row] = await s.tx
    .select()
    .from(expenseVouchers)
    .where(and(eq(expenseVouchers.orgId, s.actor.orgId), eq(expenseVouchers.claimId, claim.id)));
  if (!row?.documentId || row.state !== 'ready') throw new NotFoundError();
  await s.audit({
    action: 'expenses.voucher.download',
    entityType: AUDIT.voucher,
    entityId: claim.id,
    metadata: { documentId: row.documentId },
  });
  return requestDownload(trustedSession(s), row.documentId, {}, deps);
}

/** The voucher's content, as printed. */
export async function voucherData(s: Session, claimId: string): Promise<VoucherData> {
  const [claim] = await s.tx
    .select()
    .from(expenseClaims)
    .where(and(eq(expenseClaims.orgId, s.actor.orgId), eq(expenseClaims.id, claimId)));
  if (!claim || !claim.serial) throw new NotFoundError();
  const bills = await s.tx
    .select()
    .from(expenseBills)
    .where(eq(expenseBills.claimId, claim.id))
    .orderBy(asc(expenseBills.lineNo));
  const names = await dimensionNames(s, 'category');
  const lines = await personLines(s, [claim.personId]);
  const departments = await departmentNames(s, [claim.departmentId]);
  const who = async (userId: string | null): Promise<string | null> => {
    if (!userId) return null;
    const [row] = await s.tx
      .select({ name: people.fullName })
      .from(people)
      .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, userId)));
    return row?.name ?? null;
  };
  const accepted = (b: (typeof bills)[number]) =>
    claim.kind === 'emergency' && claim.approvedPaise !== null
      ? b.amountPaise
      : b.verifiedAmountPaise;
  return {
    serial: claim.serial,
    kind: claim.kind as 'regular' | 'emergency',
    status: claim.status,
    claimant: lines.get(claim.personId)?.fullName ?? '',
    employeeCode: lines.get(claim.personId)?.employeeCode ?? null,
    department: claim.departmentId ? (departments.get(claim.departmentId) ?? null) : null,
    purpose: claim.purpose,
    submittedOn: claim.submittedOn,
    bills: bills.map((b) => ({
      lineNo: b.lineNo,
      date: b.billDate,
      category: names.get(b.categoryCode) ?? b.categoryCode,
      vendor: b.vendor,
      billNumber: b.billNumber,
      description: b.description,
      claimed: b.amountPaise,
      accepted: accepted(b),
      status: b.lineStatus,
      flagged: b.flags.some((f) => f.action !== 'info'),
    })),
    claimed: claim.claimedPaise,
    approved: claim.approvedPaise,
    taxable: claim.taxablePaise,
    route: claim.route,
    paidOn: claim.paidOn,
    paidReference: claim.paidReference,
    originalsRequired: claim.originalsRequired,
    originalsReceivedOn: claim.originalsReceivedOn,
    originalsReceivedBy: await who(claim.originalsReceivedBy),
    verifiedBy: await who(claim.verifierId),
    approvedBy: await who(claim.approverId),
    billsPending: claim.billsPending,
  };
}

/** Makes every queued voucher (the worker's job). Returns how many were made and how many failed. */
export async function renderQueuedVouchers(
  db: Database,
  orgId: string,
  deps: DocumentDeps & { renderer: PdfRenderer },
  limit = 20,
): Promise<{ rendered: number; failed: number }> {
  let rendered = 0;
  let failed = 0;
  const queued = await withScope(db, systemActor(orgId), (s) =>
    s.tx
      .select({ id: expenseVouchers.id, claimId: expenseVouchers.claimId })
      .from(expenseVouchers)
      .where(and(eq(expenseVouchers.orgId, orgId), eq(expenseVouchers.state, 'queued')))
      .orderBy(asc(expenseVouchers.updatedAt))
      .limit(limit),
  );
  for (const item of queued) {
    try {
      await withScope(db, systemActor(orgId), (s) => renderOne(s, item.id, item.claimId, deps));
      rendered += 1;
    } catch (error) {
      if (process.env.EXPENSES_DEBUG) console.error(error);
      failed += 1;
      await withScope(db, systemActor(orgId), (s) =>
        s.tx
          .update(expenseVouchers)
          .set({ state: 'failed', error: 'RENDER_FAILED' })
          .where(eq(expenseVouchers.id, item.id)),
      );
    }
  }
  return { rendered, failed };
}

async function renderOne(
  s: Session,
  voucherId: string,
  claimId: string,
  deps: DocumentDeps & { renderer: PdfRenderer },
): Promise<void> {
  const data = await voucherData(s, claimId);
  const [claim] = await s.tx.select().from(expenseClaims).where(eq(expenseClaims.id, claimId));
  const [voucher] = await s.tx
    .select()
    .from(expenseVouchers)
    .where(eq(expenseVouchers.id, voucherId));
  const [entity] = await s.tx
    .select()
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.id, claim!.legalEntityId)));
  const title = `Expense claim voucher ${data.serial}`;
  const html = buildDocumentHtml({
    title,
    bodyHtml: claimVoucherBody(data),
    entity: {
      legalName: entity!.legalName,
      tradeName: entity!.tradeName,
      cin: entity!.cin,
      addressLines: [
        entity!.addressLine1,
        entity!.addressLine2,
        `${entity!.city} ${entity!.pincode}`,
      ].filter((line): line is string => Boolean(line)),
    },
    letterNumber: data.serial,
    issueDateText: data.submittedOn ? dayFirst(data.submittedOn) : null,
    fontCss: deps.renderer.fontCss,
  });
  const pdf = await deps.renderer.render({
    html,
    footerLeft: `${entity!.tradeName || entity!.legalName} · ${data.serial}`,
  });
  const stored = await storeDocument(
    s,
    {
      typeKey: VOUCHER_DOCUMENT_TYPE,
      ...(voucher!.documentId ? { documentId: voucher!.documentId } : {}),
      ownerEntityType: AUDIT.voucher,
      ownerEntityId: claim!.id,
      subjectUserId: claim!.personId,
      legalEntityId: claim!.legalEntityId,
      departmentId: claim!.departmentId,
      title,
      fileName: `${data.serial.replace(/[^\w-]/g, '_')}.pdf`,
      mediaType: 'application/pdf',
      bytes: pdf,
      source: 'generated',
    },
    deps,
  );
  await s.tx
    .update(expenseVouchers)
    .set({
      state: 'ready',
      documentId: stored.document.id,
      generatedAt: new Date(),
      error: null,
    })
    .where(eq(expenseVouchers.id, voucherId));
  await s.audit({
    action: 'expenses.voucher.generated',
    entityType: AUDIT.voucher,
    entityId: claim!.id,
    metadata: { layout: VOUCHER_LAYOUT_VERSION },
  });
}
