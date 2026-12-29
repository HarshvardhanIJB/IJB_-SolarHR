import { and, asc, desc, eq, gt, inArray } from '@solarhr/db/orm';
import {
  employmentDetails,
  employments,
  legalEntities,
  people,
  settlements,
  type Database,
  type SettlementRow,
  settlementOvertimeOwed,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  NotFoundError,
  ScopedSession,
  getFieldCipher,
  hasPermission,
  systemActor,
  withScope,
} from '@solarhr/core';
import {
  readDocument,
  requestDownload,
  storeDocument,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { getObjectStore } from '@solarhr/core/storage';
import { buildDocumentHtml, entityImages, type PdfRenderer } from '@solarhr/core/templates';
import {
  fullValuesFor,
  identifiersPermitted,
  layoutById,
  layoutInForce,
  OWN_REVEAL,
  previewPage,
  titlesFor,
} from '@solarhr/module-payroll-outputs';
import {
  loadSummaries,
  listBankAccounts,
  listIdentifiers,
  personCondition,
  readProfile,
} from '@solarhr/module-people';
import { lineWords } from '@solarhr/module-payroll-run';
import {
  defaultLayout,
  headerOf,
  pageOf,
  type SettlementLayout,
} from '@solarhr/module-payroll-outputs/pure';
import type { SettlementResult } from '@solarhr/payroll';
import { AUDIT, STATEMENT_DOC_TYPE, STATEMENT_FILE_ACCESS } from './constants';
import { delegated, trustedSession } from './context';
import { settlementPermissions as p } from './permissions';
import {
  dayLabel,
  statementDocumentBody,
  type StatementData,
  type StatementSheetFacts,
} from './pure';
import { loadFor, referenceOf, resultOf } from './settlements';

/*
 * The settlement statement (PDF) for the person: made by the worker once the settlement is paid
 * (or on request by payroll), stored as a restricted core document (a read permission nobody
 * holds), opened only through this module after its own checks, every download audited — the same
 * rules as a payslip. The person sees it under their payslips.
 */

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const dayWords = (iso: string) => `${Number(iso.slice(8, 10))} ${monthWords(iso)}`;

const monthWords = (iso: string) => {
  const [y, m] = iso.split('-') as [string, string];
  return `${MONTHS[Number(m) - 1]} ${y}`;
};
const REASONS: Record<string, string> = {
  resignation: 'Resignation',
  termination: 'Termination by the company',
  retrenchment: 'Retrenchment',
  dismissal: 'Dismissal',
  retirement: 'Retirement',
  end_of_contract: 'End of fixed-term contract',
  death: 'Death in service',
  disablement: 'Disablement',
  abandonment: 'Services ended for abandonment',
};

/** What the statement prints, from the sealed result. */
export async function statementData(
  s: ScopedSession,
  row: SettlementRow,
  result: SettlementResult,
): Promise<StatementData> {
  const t = trustedSession(s);
  const [person] = await t.tx
    .select({ name: people.fullName })
    .from(people)
    .where(eq(people.id, row.personId));
  const [job] = await t.tx
    .select({ start: employments.startDate, code: employmentDetails.employeeCode })
    .from(employments)
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(eq(employments.id, row.employmentId));
  const words = (l: SettlementResult['lines'][number]) =>
    l.code.includes('src.settlement.') || l.code.includes('src.')
      ? itemLabel(l)
      : lineWords(
          { code: l.code, labelKey: l.labelKey, labelParams: l.labelParams ?? {} },
          monthWords,
        );
  const earnings = result.lines
    .filter((l) => l.effect === 'earning' && l.amount !== 0n)
    .map((l) => ({ label: words(l), amount: l.amount, code: l.code }));
  const deductions = result.lines
    .filter((l) => l.effect === 'deduction' && l.amount !== 0n)
    .map((l) => ({ label: words(l), amount: l.amount, code: l.code }));
  const svc = result.service;
  const notes: string[] = [];
  if (result.gratuity && !result.gratuity.eligible)
    notes.push('No gratuity: the service is below the qualifying period.');
  if (result.heldSalary.length > 0)
    notes.push(
      'Pay held in earlier months is released by the same payroll run that pays this settlement, as it was computed in its month.',
    );
  if (result.totals.recoverable > 0n)
    notes.push(
      'The amount recoverable could not be deducted from what is paid to you (the deduction limit or the pay was not enough). It is not offset: it is due from you separately.',
    );
  // What the figures leave out is said in words: it is owed, not forgotten.
  const owed = await t.tx
    .select()
    .from(settlementOvertimeOwed)
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, t.actor.orgId),
        eq(settlementOvertimeOwed.settlementId, row.id),
      ),
    )
    .orderBy(settlementOvertimeOwed.periodFrom);
  // Planned minutes are not worked minutes: said as approved, and paid if worked. After a death
  // nothing goes through payroll.
  const then =
    row.reason === 'death'
      ? 'Payroll pays nothing after a death: any amount due is paid to whoever is entitled.'
      : 'It is paid after your last day, if worked, once that month is closed.';
  // Taken on again, they are paid nothing more after leaving: it is settled by adjustment.
  const [again] = owed.length
    ? await t.tx
        .select({ id: employments.id })
        .from(employments)
        .where(
          and(
            eq(employments.orgId, t.actor.orgId),
            eq(employments.personId, row.personId),
            gt(employments.startDate, row.lastWorkingDay),
          ),
        )
        .limit(1)
    : [];
  for (const o of owed) {
    const month = `the attendance month ${dayWords(o.periodFrom)} to ${dayWords(o.periodTo)}`;
    if (o.adjustedAt) {
      notes.push(
        o.paidRunId
          ? `What ${month} came to hold beyond what was paid after your last day was settled by adjustment (${o.adjustmentRef}).`
          : `The extra work of ${month} was settled by adjustment (${o.adjustmentRef}).`,
      );
      continue;
    }
    if (again && !o.paidAt) {
      notes.push(
        `The extra work of ${month} is not in these figures. It is owed, and will be settled by adjustment.`,
      );
      continue;
    }
    const what =
      o.days > 0
        ? `Approved extra work of ${Math.round((o.minutes / 60) * 100) / 100} hours on ${o.days} day(s), in ${month},`
        : `Extra hours that may fall in ${month}`;
    notes.push(`${what} ${o.days > 0 ? 'is' : 'are'} not in these figures. ${then}`);
  }
  return {
    reference: referenceOf(row),
    name: person?.name ?? '',
    employeeCode: job?.code ?? null,
    joiningDate: result.service.from ?? job?.start,
    lastWorkingDay: row.lastWorkingDay,
    reason: REASONS[row.reason] ?? row.reason,
    service: `${svc.completedYears} years ${svc.extraMonths} months ${svc.extraDays} days`,
    notice: `${result.notice.servedDays} of ${result.notice.requiredDays} days served`,
    earnings,
    deductions,
    held: result.heldSalary.map((h) => ({
      label: `Held pay of ${monthWords(h.periodFrom)}`,
      amount: h.net,
    })),
    gross: result.totals.gross,
    totalDeductions: result.totals.deductions,
    paidNow: result.totals.paidNow,
    payable: result.totals.payable,
    recoverable: result.totals.recoverable,
    net: result.totals.net,
    paidOn: row.paidOn,
    notes,
  };
}

/** What only a company's own sheet prints, read when the statement is drawn. */
async function sheetFacts(
  s: ScopedSession,
  row: SettlementRow,
  result: SettlementResult,
  employer: string,
): Promise<StatementSheetFacts> {
  const [who] = await loadSummaries(s, await personCondition(s, 'people.profile.basic.read'), {
    ids: [row.personId],
  });
  const profile = await readProfile(s, row.personId);
  const addresses = profile.level === 'full' ? profile.addresses : [];
  const home = addresses.find((a) => a.kind === 'permanent') ?? addresses[0];
  const identifiers = await listIdentifiers(s, row.personId);
  const bank = (await listBankAccounts(s, row.personId)).current;
  // The days the settlement itself worked the final pay period on, so the sheet and the money agree.
  const time = result.engine.facts.time;
  const milli = (days: string | undefined) =>
    days === undefined ? null : Math.round(Number(days) * 1000);
  const title = (await titlesFor(s, [row.personId])).get(row.personId) ?? null;
  return {
    employer,
    address: home
      ? [home.line1, home.line2, `${home.city} ${home.pincode}`].filter(Boolean).join(', ')
      : null,
    designation: who?.title ?? null,
    department: who?.department ?? null,
    location: who?.location ?? null,
    title,
    finalDaysMilli: milli(time?.employedDays),
    paidDaysMilli: milli(time?.payableDays),
    leave: result.encashment.map((e) => ({
      code: e.code,
      milli: Math.round(Number(e.balanceDays) * 1000),
    })),
    noticeRecovery: result.lines
      .filter((l) => l.effect === 'deduction' && l.code.endsWith('.notice_recovery'))
      .reduce((sum, l) => sum + l.amount, 0n),
    pan: identifiers.kinds.pan.current?.masked ?? null,
    uan: identifiers.kinds.uan.current?.masked ?? null,
    esic: identifiers.kinds.esic.current?.masked ?? null,
    bankAccount: bank ? `${bank.bankName} ${bank.masked}` : null,
  };
}

const PART: Record<string, string> = { exempt: ' (exempt)', taxable: ' (taxable part)', all: '' };
function itemLabel(l: {
  labelKey: string;
  labelParams?: Readonly<Record<string, string>>;
}): string {
  const q = l.labelParams ?? {};
  const part = q['part'] ? (PART[q['part']] ?? '') : '';
  switch (l.labelKey) {
    case 'settlement.item.encashment':
      return `Leave encashment: ${q['leave']}, ${q['days']} days${part}`;
    case 'settlement.item.noticePay':
      return `Notice pay: ${q['days']} days`;
    case 'settlement.item.noticeRecovery':
      return `Notice not served: ${q['days']} days`;
    case 'settlement.item.gratuity':
      return `Gratuity: ${q['years']} years${part}`;
    case 'settlement.item.bonus':
      return `Statutory bonus (pro rata) at ${q['rate']}%`;
    case 'settlement.item.exGratia':
      return 'Ex-gratia';
    case 'settlement.item.paidAfterLeaving':
      return 'Already paid beyond what was due';
    case 'settlement.item.shortPaidBefore':
      return 'Owed from the month already paid';
    case 'settlement.item.recovery':
      return `Recovery: ${q['what']}`;
    default:
      return l.labelKey;
  }
}

/** Queues the statement to be made (again). Payroll; the settlement must be approved or paid. */
export async function requestStatement(
  s: ScopedSession,
  input: { id: string },
): Promise<SettlementRow> {
  const row = await loadFor(s, input.id, p['settlements.settlement.figures']);
  if (row.status !== 'approved' && row.status !== 'paid')
    throw new ConflictError('errors.settlements.notApproved');
  const [updated] = await trustedSession(s)
    .tx.update(settlements)
    .set({ statementState: 'queued', statementError: null })
    .where(eq(settlements.id, row.id))
    .returning();
  await s.audit({
    action: 'settlements.statement.requested',
    entityType: AUDIT.statement,
    entityId: row.id,
  });
  return updated!;
}

/** Renders every queued statement of one organisation (the worker; tests call it with a fake renderer). */
export async function renderQueuedStatements(
  db: Database,
  orgId: string,
  deps: DocumentDeps & { renderer: PdfRenderer },
): Promise<{ rendered: number; failed: number }> {
  return withScope(db, systemActor(orgId), async (s) => {
    const rows = await s.tx
      .select()
      .from(settlements)
      .where(and(eq(settlements.orgId, orgId), eq(settlements.statementState, 'queued')))
      .orderBy(asc(settlements.updatedAt))
      .limit(50);
    let rendered = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        const stored = await s.tx.transaction(async (inner) => {
          const session = new ScopedSession(inner, s.actor, getFieldCipher());
          return renderOne(session, row, deps);
        });
        if (stored) rendered += 1;
      } catch (error) {
        if (process.env.SETTLEMENTS_DEBUG) console.error(error);
        failed += 1;
        await s.tx
          .update(settlements)
          .set({ statementState: 'failed', statementError: 'RENDER_FAILED' })
          .where(eq(settlements.id, row.id));
      }
    }
    return { rendered, failed };
  });
}

/** The worker's sweep over every organisation with a statement waiting. */
export async function runStatementSweep(
  db: Database,
  deps: DocumentDeps & { renderer: PdfRenderer },
): Promise<{ rendered: number; failed: number }> {
  const orgs = await db
    .selectDistinct({ orgId: settlements.orgId })
    .from(settlements)
    .where(eq(settlements.statementState, 'queued'));
  let rendered = 0;
  let failed = 0;
  for (const { orgId } of orgs) {
    const r = await renderQueuedStatements(db, orgId, deps);
    rendered += r.rendered;
    failed += r.failed;
  }
  return { rendered, failed };
}

const letterEntityOf = (entity: typeof legalEntities.$inferSelect | undefined) => ({
  legalName: entity?.legalName ?? '',
  tradeName: entity?.tradeName ?? null,
  cin: entity?.cin ?? null,
  addressLines: [
    entity?.addressLine1,
    entity?.addressLine2,
    entity ? `${entity.city} ${entity.pincode}` : null,
  ].filter((l): l is string => Boolean(l)),
});

/** A statement is of approved figures only. */
const approvedFigures = (row: SettlementRow) =>
  (row.status === 'approved' || row.status === 'paid') && row.approvedDigest !== null;

/** A queued drawing that no longer has approved figures to draw is not made at all. */
async function dropDrawing(s: ScopedSession, row: SettlementRow): Promise<void> {
  await s.tx
    .update(settlements)
    .set({ statementState: 'none' })
    .where(and(eq(settlements.id, row.id), eq(settlements.statementState, 'queued')));
}

/** Draws and stores one queued statement; false where nothing was stored. */
async function renderOne(
  s: ScopedSession,
  row: SettlementRow,
  deps: DocumentDeps & { renderer: PdfRenderer },
): Promise<boolean> {
  if (!approvedFigures(row)) {
    await dropDrawing(s, row);
    return false;
  }
  const result = await resultOf(s, row);
  if (!result) throw new Error('no result');
  const data = await statementData(s, row, result);
  const [entity] = await s.tx
    .select()
    .from(legalEntities)
    .where(eq(legalEntities.id, row.legalEntityId));
  const title = `Full and final settlement ${data.reference}`;
  const { id: layoutId, layout } = await layoutInForce(
    s,
    'settlement',
    row.legalEntityId,
    row.lastWorkingDay,
  );
  if (layout.design === 'sheet')
    data.sheet = await sheetFacts(s, row, result, entity?.legalName ?? '');
  const images = entity
    ? await entityImages(entity, deps.store ?? getObjectStore())
    : { logo: null, letterhead: null };
  const html = buildDocumentHtml({
    title,
    // The stored copy is always masked; a full copy is drawn on request and kept nowhere.
    bodyHtml: statementDocumentBody(data, layout),
    frame: layout.frame,
    ...pageOf(layout),
    entity: letterEntityOf(entity),
    logoDataUri: images.logo,
    letterheadDataUri: images.letterhead,
    letterNumber: data.reference,
    issueDateText: row.paidOn ? dayLabel(row.paidOn) : null,
    fontCss: deps.renderer.fontCss,
  });
  const pdf = await deps.renderer.render({
    html,
    footerLeft: title,
    ...pageOf(layout),
    ...headerOf(layout),
  });
  // The settlement may have been reopened while this was drawn: lock it and ask again before
  // anything is stored. Approved again with other figures, it stays queued and is drawn afresh.
  const [now] = await s.tx
    .select()
    .from(settlements)
    .where(eq(settlements.id, row.id))
    .for('update');
  if (!now || !approvedFigures(now)) {
    if (now) await dropDrawing(s, now);
    return false;
  }
  if (now.approvedDigest !== row.approvedDigest) return false;
  const stored = await storeDocument(
    delegated(s, [STATEMENT_FILE_ACCESS, 'documents.document.upload', 'documents.sensitive.read']),
    {
      typeKey: STATEMENT_DOC_TYPE,
      documentId: now.statementDocumentId ?? undefined,
      ownerEntityType: AUDIT.settlement,
      ownerEntityId: row.id,
      subjectUserId: row.personUserId,
      legalEntityId: row.legalEntityId,
      title,
      fileName: `final-settlement-${row.lastWorkingDay}.pdf`,
      mediaType: 'application/pdf',
      bytes: pdf,
      source: 'generated',
    },
    deps,
  );
  await s.tx
    .update(settlements)
    .set({
      statementState: 'ready',
      statementDocumentId: stored.document.id,
      statementLayoutId: layoutId,
      statementDigest: row.approvedDigest,
      statementError: null,
    })
    .where(eq(settlements.id, row.id));
  await s.audit({
    action: 'settlements.statement.generated',
    entityType: AUDIT.statement,
    entityId: row.id,
    metadata: { documentLayoutId: layoutId },
  });
  return true;
}

/**
 * The statement is the signed-in person's own: the person's record names this sign-in now. The one
 * saved when the settlement was opened no longer counts (a sign-in since unlinked from the leaver,
 * or given to someone else, is not them).
 */
async function ownStatement(s: ScopedSession, row: { personId: string }): Promise<boolean> {
  if (!s.actor.userId) return false;
  const [person] = await trustedSession(s)
    .tx.select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, row.personId)));
  return person?.userId === s.actor.userId;
}

/** The person themself (own statement) or payroll with figure rights within scope. */
async function openable(
  s: ScopedSession,
  id: string,
): Promise<{ row: SettlementRow; own: boolean }> {
  const t = trustedSession(s);
  const [row] = await t.tx
    .select()
    .from(settlements)
    .where(and(eq(settlements.orgId, s.actor.orgId), eq(settlements.id, id)));
  if (!row) throw new NotFoundError();
  const own = await ownStatement(s, row);
  if (own) {
    if (!hasPermission(s.actor, p['settlements.statement.own'])) throw new AccessDeniedError();
    if (row.status !== 'paid') throw new NotFoundError();
    return { row, own };
  }
  return { row: await loadFor(s, id, p['settlements.settlement.figures']), own };
}

/**
 * The leaver opens their own statement without a reason: it is their own pay, as a payslip is.
 * Staff open someone else's statement only with a reason (3 to 200 characters), logged with the
 * download, the same rule as revealing the figures on screen.
 */
function staffReason(own: boolean, reason?: string) {
  if (own) return null;
  const text = reason?.trim() ?? '';
  if (text.length < 3 || text.length > 200)
    throw new ValidationError('errors.settlements.revealReason');
  return text;
}

/** Drawn of figures since approved differently: not to be served as the settlement's statement. */
const superseded = (row: SettlementRow) =>
  row.approvedDigest !== null &&
  row.statementDigest !== null &&
  row.statementDigest !== row.approvedDigest;

export async function downloadStatement(
  s: ScopedSession,
  input: { id: string; reason?: string | undefined },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const { row, own } = await openable(s, input.id);
  const reason = staffReason(own, input.reason);
  if (!row.statementDocumentId || row.statementState !== 'ready' || superseded(row))
    throw new ConflictError('errors.settlements.statementNotReady');
  const link = await requestDownload(
    delegated(s, [STATEMENT_FILE_ACCESS, 'documents.document.read', 'documents.sensitive.read']),
    row.statementDocumentId,
    {},
    deps,
  );
  await s.audit({
    action: 'settlements.statement.downloaded',
    entityType: AUDIT.statement,
    entityId: row.id,
    metadata: {
      own: reason === null,
      documentLayoutId: row.statementLayoutId,
      ...(reason ? { reason } : {}),
    },
  });
  return { url: link.url, fileName: link.fileName };
}

/** The PDF's bytes (tests and a print route; same checks and audit as a download). */
export async function readStatementFile(
  s: ScopedSession,
  input: { id: string; reason?: string | undefined },
  deps: DocumentDeps = {},
): Promise<Buffer> {
  const { row, own } = await openable(s, input.id);
  const reason = staffReason(own, input.reason);
  if (!row.statementDocumentId || row.statementState !== 'ready' || superseded(row))
    throw new ConflictError('errors.settlements.statementNotReady');
  const file = await readDocument(
    delegated(s, [STATEMENT_FILE_ACCESS, 'documents.document.read', 'documents.sensitive.read']),
    row.statementDocumentId,
    {},
    deps,
  );
  await s.audit({
    action: 'settlements.statement.downloaded',
    entityType: AUDIT.statement,
    entityId: row.id,
    metadata: { own: reason === null, ...(reason ? { reason } : {}) },
  });
  return file.bytes;
}

/** Said on a full copy: it is drawn now, under today's letterhead and record. */
const TODAYS_LETTERHEAD =
  // eslint-disable-next-line solarhr-design/no-raw-design-values -- printed paper has no theme.
  '<p style="font-size:8pt;color:#6E6E73;margin:8px 0 0">Printed now: the logo, company address and personal details shown are today’s.</p>';

/** The identifiers a sheet layout prints in full and actually shows. */
function wantedInFull(layout: SettlementLayout) {
  if (layout.design !== 'sheet') return [];
  const printed = new Set(layout.header.flat().map((f) => f.source));
  return layout.fullIdentifiers.filter((id) =>
    id === 'bank' ? printed.has('bankAccount') : printed.has(id),
  );
}

/**
 * The paper of a full copy: the one the stored statement was drawn as, printing in full what is
 * permitted today, which is not tied to the leaving date.
 */
async function fullCopyPaper(s: ScopedSession, row: SettlementRow) {
  const id = row.statementLayoutId;
  const drawn = id ? await layoutById(s, 'settlement', id) : defaultLayout('settlement');
  const fullIdentifiers = await identifiersPermitted(s, 'settlement', row.legalEntityId);
  const layout: SettlementLayout = { ...drawn, fullIdentifiers };
  return { id, layout, wanted: wantedInFull(layout) };
}

/**
 * The stored statement is of the settlement as approved now: drawn, the settlement approved or paid,
 * and drawn of this approval's figures. A full copy is offered for nothing else, so it is never a
 * draft recalculation, nor figures the stored statement does not show.
 */
const hasStatement = (row: SettlementRow) =>
  row.statementState === 'ready' &&
  (row.status === 'approved' || row.status === 'paid') &&
  row.approvedDigest !== null &&
  row.statementDigest === row.approvedDigest;

/** Whether to offer the full copy to this reader: the layout has one and they may see it. */
export async function fullStatementOffered(
  s: ScopedSession,
  input: { id: string },
): Promise<boolean> {
  const { row, own } = await openable(s, input.id);
  if (!hasStatement(row)) return false;
  const { wanted } = await fullCopyPaper(s, row);
  if (wanted.length === 0) return false;
  return (
    own ||
    wanted.every((id) =>
      hasPermission(s.actor, `sensitive.${id === 'bank' ? 'bank_account' : id}.reveal`),
    )
  );
}

/**
 * The statement with the identifiers its layout prints in full, drawn now and stored nowhere: for
 * the person themself, or for payroll who may open it, gives a reason and holds the right to reveal
 * every one of those identifiers. Audited, as is each value revealed.
 */
export async function fullStatement(
  s: ScopedSession,
  input: { id: string; reason?: string | undefined },
  deps: DocumentDeps = {},
): Promise<{ html: string; title: string }> {
  const { row, own } = await openable(s, input.id);
  const reason = staffReason(own, input.reason);
  if (!hasStatement(row)) throw new ConflictError('errors.settlements.statementNotReady');
  const { id: layoutId, layout, wanted } = await fullCopyPaper(s, row);
  if (wanted.length === 0) throw new ConflictError('errors.settlements.nothingInFull');
  // Anyone but the person themself holds the right to reveal every number the paper prints in
  // full, whether or not one is on file.
  if (
    reason !== null &&
    !wanted.every((id) =>
      hasPermission(s.actor, `sensitive.${id === 'bank' ? 'bank_account' : id}.reveal`),
    )
  )
    throw new AccessDeniedError();
  const trusted = trustedSession(s);
  const result = await resultOf(trusted, row);
  if (!result) throw new ConflictError('errors.settlements.statementNotReady');
  const data = await statementData(trusted, row, result);
  const [entity] = await trusted.tx
    .select()
    .from(legalEntities)
    .where(eq(legalEntities.id, row.legalEntityId));
  const sheet = await sheetFacts(trusted, row, result, entity?.legalName ?? '');
  data.sheet = sheet;
  // The reveal is the reader's own: their permission, their name in the audit.
  const full = await fullValuesFor(
    reason === null ? delegated(s, OWN_REVEAL) : s,
    row.personId,
    wanted,
    { pan: sheet.pan, uan: sheet.uan, esic: sheet.esic, bank: sheet.bankAccount },
    reason ?? 'Full copy of one’s own settlement statement',
  );
  const title = `Full and final settlement ${data.reference}`;
  const images = entity
    ? await entityImages(entity, deps.store ?? getObjectStore())
    : { logo: null, letterhead: null };
  const html = previewPage(
    buildDocumentHtml({
      title,
      bodyHtml: statementDocumentBody(data, layout, full) + TODAYS_LETTERHEAD,
      frame: layout.frame,
      ...pageOf(layout),
      entity: letterEntityOf(entity),
      logoDataUri: images.logo,
      letterheadDataUri: images.letterhead,
      letterNumber: data.reference,
      issueDateText: row.paidOn ? dayLabel(row.paidOn) : null,
      fontCss: '',
    }),
    layout,
  );
  await s.audit({
    action: 'settlements.statement.downloaded_in_full',
    entityType: AUDIT.statement,
    entityId: row.id,
    metadata: {
      // Who opened it is the entry's actor; this is whose it is.
      personId: row.personId,
      own: reason === null,
      identifiers: Object.keys(full).sort(),
      documentLayoutId: layoutId,
      ...(reason ? { reason } : {}),
    },
  });
  return { html, title };
}

/** The signed-in person's own statements (paid settlements), for the payslips page. No amount. */
export async function myStatements(
  s: ScopedSession,
): Promise<{ id: string; lastWorkingDay: string; paidOn: string | null; ready: boolean }[]> {
  if (!s.actor.userId || !hasPermission(s.actor, p['settlements.statement.own'])) return [];
  const rows = await trustedSession(s)
    .tx.select({
      id: settlements.id,
      lastWorkingDay: settlements.lastWorkingDay,
      paidOn: settlements.paidOn,
      statementState: settlements.statementState,
    })
    .from(settlements)
    // Whose it is now, by the person's record.
    .innerJoin(people, eq(people.id, settlements.personId))
    .where(
      and(
        eq(settlements.orgId, s.actor.orgId),
        eq(people.userId, s.actor.userId),
        inArray(settlements.status, ['paid']),
      ),
    )
    .orderBy(desc(settlements.lastWorkingDay));
  return rows.map((r) => ({
    id: r.id,
    lastWorkingDay: r.lastWorkingDay,
    paidOn: r.paidOn,
    ready: r.statementState === 'ready',
  }));
}
