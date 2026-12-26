import {
  AccessDeniedError,
  ConflictError,
  defineResource,
  NotFoundError,
  type ScopedSession,
} from '@solarhr/core';
import {
  documentsResource,
  readDocument,
  requestDownload,
  type DocumentDeps,
  type DocumentRow,
  type DocumentTypeRow,
} from '@solarhr/core/documents';
import { eq, and } from '@solarhr/db/orm';
import { onboardingKitRenders, payrollPayslips, people, settlements, taxProofs } from '@solarhr/db';
import { getCaseKitFile } from '@solarhr/module-onboarding';
import { personCondition } from '@solarhr/module-people';
import { downloadPayslip, readPayslipFile } from '@solarhr/module-payroll-outputs';
import { downloadStatement, readStatementFile } from '@solarhr/module-settlements';
import { openProof, PROOF_ACCESS } from '@solarhr/module-tax-declarations';
import { can, coversEntity, delegated } from './context';

/*
 * Who may open one held document. A module that keeps its files closed to the generic document
 * routes (payslips, settlement statements, tax proofs) decides here by its own rule, through its
 * own read; everything else goes by the document store's rule. The vault adds no right of its own.
 */

export interface Held {
  document: DocumentRow;
  type: DocumentTypeRow;
}

interface Opener {
  /** Whether the module would let this viewer open it; the read below checks again. */
  mayOpen(s: ScopedSession, personId: string, held: Held): Promise<boolean>;
  /** A link for the screen. */
  link(
    s: ScopedSession,
    held: Held,
    reason: string | undefined,
    deps: DocumentDeps,
  ): Promise<{ url: string; fileName: string }>;
  /** The bytes for a bundle, where the module hands them over itself. */
  read?(
    s: ScopedSession,
    held: Held,
    reason: string,
    deps: DocumentDeps,
  ): Promise<{ bytes: Buffer; fileName: string }>;
  /**
   * Or: runs the module's check and returns a session that may read the stored file, so every
   * version and signature is read as for any other document.
   */
  unlock?(s: ScopedSession, held: Held, deps: DocumentDeps): Promise<ScopedSession>;
  /** Staff must say why before the module shows it. */
  needsReason: boolean;
}

/** The payroll module's own rule: the three rights, and the run's legal entity in scope. */
async function seesSlip(s: ScopedSession, held: Held): Promise<boolean> {
  if (!can(s, 'payroll.payslip.read') || !can(s, 'payroll.result.read')) return false;
  const [slip] = await s.tx
    .select({ legalEntityId: payrollPayslips.legalEntityId })
    .from(payrollPayslips)
    .where(
      and(
        eq(payrollPayslips.orgId, s.actor.orgId),
        eq(payrollPayslips.id, held.document.ownerEntityId),
      ),
    );
  return !!slip && coversEntity(s, 'payroll.run.read', slip.legalEntityId);
}

const payslip: Opener = {
  needsReason: false,
  mayOpen: (s, _personId, held) => seesSlip(s, held),
  link: (s, held, _reason, deps) =>
    downloadPayslip(s, { slipId: held.document.ownerEntityId }, deps),
  read: async (s, held, _reason, deps) => ({
    bytes: await readPayslipFile(s, { slipId: held.document.ownerEntityId }, deps),
    fileName: `${held.document.title}.pdf`,
  }),
};

/** How the settlements module places a settlement in a viewer's scope. */
const settlementScope = defineResource({
  type: 'vault.settlement_scope',
  table: settlements,
  permissions: {
    read: 'settlements.settlement.figures',
    create: 'settlements.settlement.figures',
    update: 'settlements.settlement.figures',
    delete: 'settlements.settlement.figures',
  },
  scope: {
    entity: settlements.legalEntityId,
    department: settlements.departmentId,
    subject: settlements.personId,
  },
});

async function seesStatement(s: ScopedSession, held: Held): Promise<boolean> {
  const [row] = await s.tx
    .select()
    .from(settlements)
    .where(
      and(eq(settlements.orgId, s.actor.orgId), eq(settlements.id, held.document.ownerEntityId)),
    );
  return !!row && (await s.allows(settlementScope, 'settlements.settlement.figures', row));
}

const statement: Opener = {
  needsReason: true,
  mayOpen: (s, _personId, held) => seesStatement(s, held),
  link: (s, held, reason, deps) =>
    downloadStatement(s, { id: held.document.ownerEntityId, reason }, deps),
  read: async (s, held, reason, deps) => ({
    bytes: await readStatementFile(s, { id: held.document.ownerEntityId, reason }, deps),
    fileName: `${held.document.title}.pdf`,
  }),
};

async function seesProofs(s: ScopedSession, personId: string): Promise<boolean> {
  if (!can(s, 'tax.declaration.verify')) return false;
  const [seen] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(await personCondition(s, 'tax.declaration.verify'), eq(people.id, personId)));
  return seen !== undefined;
}

const taxProof: Opener = {
  needsReason: false,
  mayOpen: (s, personId) => seesProofs(s, personId),
  link: async (s, held, _reason, deps) => {
    const [proof] = await s.tx
      .select({ id: taxProofs.id })
      .from(taxProofs)
      .where(and(eq(taxProofs.orgId, s.actor.orgId), eq(taxProofs.documentId, held.document.id)));
    if (!proof) throw new AccessDeniedError();
    return openProof(s, { proofId: proof.id }, deps);
  },
  read: async (s, held, _reason, deps) => {
    if (!(await seesProofs(s, held.document.ownerEntityId))) throw new AccessDeniedError();
    const file = await readDocument(
      delegated(s, [PROOF_ACCESS, 'documents.document.read', 'documents.sensitive.read']),
      held.document.id,
      {},
      deps,
    );
    return { bytes: file.bytes, fileName: file.version.fileName };
  },
};

/** A joining form filed with identity numbers in full: a type no role opens directly. */
const IDENTITY_FORM_TYPE = 'onboarding_identity_form';

async function kitFile(s: ScopedSession, held: Held, deps: DocumentDeps) {
  const [render] = await s.tx
    .select({ id: onboardingKitRenders.id, caseId: onboardingKitRenders.caseId })
    .from(onboardingKitRenders)
    .where(
      and(
        eq(onboardingKitRenders.orgId, s.actor.orgId),
        eq(onboardingKitRenders.documentId, held.document.id),
      ),
    )
    .limit(1);
  if (!render) throw new NotFoundError();
  // Onboarding's own rule: the case in scope and every number on the page one they may reveal.
  const file = await getCaseKitFile(s, render.caseId, render.id, deps);
  if (file.state !== 'ready') throw new ConflictError('errors.vault.notReady');
  return { url: file.url, fileName: file.fileName };
}

const identityForm: Opener = {
  needsReason: false,
  // Listed for who sees the case's forms; opening asks the kit, which may still refuse.
  mayOpen: async (s, _personId, held) =>
    can(s, 'onboarding.case.read') &&
    coversEntity(s, 'onboarding.document.read', held.document.legalEntityId ?? ''),
  link: (s, held, _reason, deps) => kitFile(s, held, deps),
  unlock: async (s, held, deps) => {
    await kitFile(s, held, deps);
    return delegated(s, [
      'onboarding.identity_form.file_access',
      'documents.document.read',
      'documents.sensitive.read',
    ]);
  },
};

const OPENERS: Record<string, Opener> = {
  'payroll.payslip': payslip,
  'settlements.settlement': statement,
  'tax.declaration': taxProof,
};

export const openerOf = (held: Held): Opener | undefined =>
  held.type.key === IDENTITY_FORM_TYPE ? identityForm : OPENERS[held.document.ownerEntityType];

/** The same decision the source module makes, without reading the file. */
export async function mayOpen(s: ScopedSession, personId: string, held: Held): Promise<boolean> {
  const opener = openerOf(held);
  if (opener) return opener.mayOpen(s, personId, held);
  const { document, type } = held;
  const allows = (permission: string) => s.allows(documentsResource, permission, document);
  if (!(await allows('documents.document.read'))) return false;
  if (type.sensitive && !(await allows('documents.sensitive.read'))) return false;
  return !type.readPermission || allows(type.readPermission);
}

/** A link to one held document for the screen, through whichever read its module has. */
export function linkTo(
  s: ScopedSession,
  held: Held,
  reason: string | undefined,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const opener = openerOf(held);
  if (opener) return opener.link(s, held, reason, deps);
  return requestDownload(s, held.document.id, {}, deps);
}
