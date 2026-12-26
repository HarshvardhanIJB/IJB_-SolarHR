import { and, asc, eq, inArray, isNull, like } from '@solarhr/db/orm';
import {
  approvalRequests,
  onboardingCases,
  onboardingForms,
  onboardingKitForms,
  onboardingKitReveals,
  onboardingKits,
  onboardingSettings,
  signingRequests,
  type Executor,
} from '@solarhr/db';
import { cancelSigningRequest } from '@solarhr/core/esign';
import { hashMergeData, type MergeData } from '@solarhr/core/templates';
import {
  ConflictError,
  defineApprovalEntity,
  submitForApproval,
  withdrawRequestAsSystem,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { trustedSession } from '../context';
import { FORM_TITLES } from '../forms';
import { KIT_REVEAL_ENTITY, type FORM_TEMPLATES } from '../permissions';
import { answerInfo, fullAskedBy } from './answers';
import { kitDefinition, type AnswerDef, type FormDefinition } from './model';

/*
 * Which sealed values (identity numbers, the bank account, declared tax amounts) a joining form prints
 * in full. Saving a form that asks for more than has
 * been approved opens a request another person decides; until then those numbers print masked. A
 * form that asks for less is in force at once. Every step is audited.
 */

const AUDIT = 'onboarding.kit';

export interface RevealStanding {
  approved: string[];
  waiting: string[] | null;
}

/**
 * What an approval is for: one form through its versions, at one revision. A form retired and made
 * again under the same code, or given a new revision, asks again.
 */
export interface FormIdentity {
  lineage: string;
  revision: string;
}

export const identitiesOf = (kit: {
  forms: readonly FormDefinition[];
  lineage: Readonly<Record<string, string>>;
}): Map<string, FormIdentity> =>
  new Map(
    kit.forms.map((f) => [f.code, { lineage: kit.lineage[f.code]!, revision: contentOf(f) }]),
  );

/**
 * What the approval saw: the form's content, its revision among it. A form changed and then set
 * back to an earlier revision number is not the form that was approved. How densely it prints is
 * not part of it.
 */
const contentOf = (form: FormDefinition) =>
  hashMergeData({ form: JSON.stringify({ ...form, layout: undefined }, inOrder) } as MergeData);

/** Keys in one order: the database does not keep the order a form was written in. */
const inOrder = (_key: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
    : value;

async function rows(ex: Executor, orgId: string) {
  return ex
    .select()
    .from(onboardingKitReveals)
    .where(eq(onboardingKitReveals.orgId, orgId))
    .orderBy(asc(onboardingKitReveals.decidedAt), asc(onboardingKitReveals.createdAt));
}

/** Per form code: what may print in full now, and what waits for its second person. No permission check. */
export async function revealStandings(
  ex: Executor,
  orgId: string,
  identities: ReadonlyMap<string, FormIdentity>,
): Promise<Map<string, RevealStanding>> {
  const out = new Map<string, RevealStanding>();
  for (const row of await rows(ex, orgId)) {
    const form = identities.get(row.formCode);
    if (form?.lineage !== row.lineage || form.revision !== row.revision) continue;
    const standing = out.get(row.formCode) ?? { approved: [], waiting: null };
    if (row.status === 'approved') standing.approved = row.identifiers;
    if (row.status === 'pending') standing.waiting = row.identifiers;
    out.set(row.formCode, standing);
  }
  return out;
}

export async function approvedFullOf(
  ex: Executor,
  orgId: string,
  identities: ReadonlyMap<string, FormIdentity>,
): Promise<Map<string, ReadonlySet<string>>> {
  const standings = await revealStandings(ex, orgId, identities);
  return new Map([...standings].map(([code, s]) => [code, new Set(s.approved)]));
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

const words = (refs: readonly string[], answers: readonly AnswerDef[]) =>
  refs
    .map((ref) =>
      ref === 'tax.heads' ? 'declared deductions' : (answerInfo(ref, answers)?.label ?? ref),
    )
    .join(', ');

/** The approval's title names what is asked; a long list is counted, the request shows it all. */
function titleOf(code: string, named: string, count: number): string {
  const title = `Joining form ${code}: print ${named} in full`;
  return title.length <= 200 ? title : `Joining form ${code}: print ${count} sealed values in full`;
}

/** Requests that are not about one form carry no form's identity. */
const NO_FORM = { lineage: '00000000-0000-0000-0000-000000000000', revision: '' };
/** `answer:<key>`: stop sealing a company question. `layout:<kind>`: a statutory layout is right. */
const ANSWER = 'answer:';
const LAYOUT = 'layout:';

async function propose(s: ScopedSession, subject: string, refs: string[], title: string) {
  const orgId = s.actor.orgId;
  const [waiting] = await s.tx
    .select({ id: onboardingKitReveals.id })
    .from(onboardingKitReveals)
    .where(
      and(
        eq(onboardingKitReveals.orgId, orgId),
        eq(onboardingKitReveals.formCode, subject),
        eq(onboardingKitReveals.status, 'pending'),
      ),
    );
  if (waiting) return;
  const [row] = await s.tx
    .insert(onboardingKitReveals)
    .values({
      orgId,
      formCode: subject,
      ...NO_FORM,
      identifiers: refs,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await submitForApproval(s, {
    entityType: KIT_REVEAL_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: title.slice(0, 200),
    facts: {},
  });
  await s.audit({
    action: 'onboarding.kit.reveal.proposed',
    entityType: AUDIT,
    entityId: row!.id,
    metadata: { subject },
  });
}

export async function proposeUnsealing(
  s: ScopedSession,
  answers: readonly Pick<AnswerDef, 'key' | 'label'>[],
): Promise<void> {
  for (const answer of answers) {
    await propose(
      s,
      `${ANSWER}${answer.key}`,
      [`own.${answer.key}`],
      `Joining forms: stop sealing the answer “${answer.label}”`,
    );
  }
}

export async function proposeConfirmation(
  s: ScopedSession,
  kinds: readonly (keyof typeof FORM_TEMPLATES)[],
): Promise<void> {
  for (const kind of kinds) {
    await propose(
      s,
      `${LAYOUT}${kind}`,
      [kind],
      `Confirm that our layout matches the statute: ${FORM_TITLES[kind]}`,
    );
  }
}

/**
 * The pages nobody has signed yet, on cases still being worked, are made again: they were drawn
 * under the old setting. A signature that arrives while this runs wins: the request is closed
 * first, which waits for a signer who holds it, and the row is changed only while still unsigned.
 */
export async function redrawUnsigned(
  s: ScopedSession,
  kinds: readonly (keyof typeof FORM_TEMPLATES)[],
): Promise<void> {
  if (kinds.length === 0) return;
  const trusted = trustedSession(s);
  const unsigned = and(
    eq(onboardingForms.signState, 'unsigned'),
    eq(onboardingForms.superseded, false),
  );
  const rows = await trusted.tx
    .select({ id: onboardingForms.id, signingRequestId: onboardingForms.signingRequestId })
    .from(onboardingForms)
    .innerJoin(onboardingCases, eq(onboardingCases.id, onboardingForms.caseId))
    .where(
      and(
        eq(onboardingForms.orgId, s.actor.orgId),
        inArray(onboardingForms.kind, [...kinds]),
        inArray(onboardingCases.status, ['open', 'in_review']),
        unsigned,
      ),
    );
  const redrawn: string[] = [];
  for (const row of rows) {
    if (row.signingRequestId) {
      try {
        await cancelSigningRequest(trusted, {
          requestId: row.signingRequestId,
          reason: 'The layout’s standing changed.',
        });
      } catch {
        // Declined, run out or already taken back; a completed one is signed and stays.
        const [request] = await trusted.tx
          .select({ status: signingRequests.status })
          .from(signingRequests)
          .where(eq(signingRequests.id, row.signingRequestId));
        if (request?.status === 'completed') continue;
      }
    }
    const [changed] = await trusted.tx
      .update(onboardingForms)
      .set({ renderState: 'queued', renderAttempts: 0, signingRequestId: null, documentId: null })
      .where(and(eq(onboardingForms.id, row.id), unsigned))
      .returning({ id: onboardingForms.id });
    if (changed) redrawn.push(changed.id);
  }
  if (redrawn.length === 0) return;
  await s.audit({
    action: 'onboarding.form.redraw',
    entityType: AUDIT,
    entityId: s.actor.orgId,
    metadata: { kinds: [...kinds], forms: redrawn },
  });
}

/** Unticking a layout takes back what was still waiting for a second person. */
export async function withdrawConfirmations(
  s: ScopedSession,
  keep: readonly (keyof typeof FORM_TEMPLATES)[],
): Promise<void> {
  const trusted = trustedSession(s);
  const waiting = await trusted.tx
    .select({ id: onboardingKitReveals.id, subject: onboardingKitReveals.formCode })
    .from(onboardingKitReveals)
    .where(
      and(
        eq(onboardingKitReveals.orgId, s.actor.orgId),
        eq(onboardingKitReveals.status, 'pending'),
        like(onboardingKitReveals.formCode, `${LAYOUT}%`),
      ),
    );
  for (const row of waiting) {
    if ((keep as readonly string[]).includes(row.subject.slice(LAYOUT.length))) continue;
    const [request] = await trusted.tx
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, s.actor.orgId),
          eq(approvalRequests.entityType, KIT_REVEAL_ENTITY),
          eq(approvalRequests.entityId, row.id),
          // One sent back to its maker is still open, and would still confirm if sent again.
          inArray(approvalRequests.status, ['pending', 'sent_back']),
        ),
      );
    if (!request) continue;
    await withdrawRequestAsSystem(trusted, request.id, {
      comment: 'The layout’s tick was taken back.',
      causedBy: { entityType: 'onboarding_settings', entityId: s.actor.orgId },
      closedBy: 'hr',
    });
  }
}

/** What an approved request that is not about a form changes. */
async function apply(session: ScopedSession, trusted: ScopedSession, subject: string) {
  const orgId = trusted.actor.orgId;
  if (subject.startsWith(ANSWER)) {
    const key = subject.slice(ANSWER.length);
    const [kit] = await trusted.tx
      .select()
      .from(onboardingKits)
      .where(and(eq(onboardingKits.orgId, orgId), isNull(onboardingKits.effectiveTo)))
      .for('update');
    if (!kit) return;
    const definition = kitDefinition.parse(kit.definition);
    const seals = { ...definition.seals };
    delete seals[key];
    await trusted.tx
      .update(onboardingKits)
      .set({
        definition: {
          ...definition,
          seals,
          answers: definition.answers.map((a) =>
            a.key === key ? { ...a, secret: 'none' as const } : a,
          ),
        },
      })
      .where(eq(onboardingKits.id, kit.id));
    return;
  }
  const kind = subject.slice(LAYOUT.length) as keyof typeof FORM_TEMPLATES;
  const [settings] = await trusted.tx
    .select()
    .from(onboardingSettings)
    .where(eq(onboardingSettings.orgId, orgId))
    .for('update');
  if (!settings) return;
  const before = settings.confirmedForms;
  const after = [...new Set([...before, kind])];
  await trusted.tx
    .update(onboardingSettings)
    .set({ confirmedForms: after })
    .where(eq(onboardingSettings.orgId, orgId));
  await session.audit({
    action: 'onboarding.settings.confirm_layout',
    entityType: AUDIT,
    entityId: orgId,
    before: { confirmedForms: before },
    after: { confirmedForms: after },
  });
  await redrawUnsigned(session, [kind]);
}

/** Called with the forms just saved, on the saver's own session (their permission was checked). */
export async function proposeReveals(
  s: ScopedSession,
  forms: readonly FormDefinition[],
  answers: readonly AnswerDef[],
): Promise<void> {
  const orgId = s.actor.orgId;
  const open = await s.tx
    .select({ code: onboardingKitForms.code, lineage: onboardingKitForms.lineage })
    .from(onboardingKitForms)
    .where(and(eq(onboardingKitForms.orgId, orgId), isNull(onboardingKitForms.effectiveTo)));
  const identities = identitiesOf({
    forms,
    lineage: Object.fromEntries(open.map((f) => [f.code, f.lineage])),
  });
  const standings = await revealStandings(s.tx, orgId, identities);
  for (const form of forms) {
    const asked = fullAskedBy(form).sort();
    const standing = standings.get(form.code) ?? { approved: [], waiting: null };
    const added = asked.filter((ref) => !standing.approved.includes(ref));
    if (added.length === 0) {
      if (same(asked, standing.approved)) continue;
      // Less than before shows less, so it needs nobody else.
      await s.tx.insert(onboardingKitReveals).values({
        orgId,
        formCode: form.code,
        ...identities.get(form.code)!,
        identifiers: asked,
        status: 'approved',
        decidedBy: s.actor.userId,
        decidedAt: new Date(),
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      });
      await s.audit({
        action: 'onboarding.kit.reveal.reduced',
        entityType: AUDIT,
        entityId: orgId,
        metadata: { form: form.code, inFull: asked },
      });
      continue;
    }
    if (standing.waiting) {
      if (same(asked, standing.waiting)) continue;
      throw new ConflictError('errors.onboarding.kit.revealWaiting', form.code);
    }
    const [row] = await s.tx
      .insert(onboardingKitReveals)
      .values({
        orgId,
        formCode: form.code,
        ...identities.get(form.code)!,
        identifiers: asked,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .returning();
    await submitForApproval(s, {
      entityType: KIT_REVEAL_ENTITY,
      entityId: row!.id,
      makerId: s.actor.userId!,
      title: titleOf(form.code, words(added, answers), added.length),
      facts: {},
    });
    await s.audit({
      action: 'onboarding.kit.reveal.proposed',
      entityType: AUDIT,
      entityId: row!.id,
      metadata: { form: form.code, inFull: asked },
    });
  }
}

async function decide(
  { session, trusted, request }: ApprovalOutcomeContext,
  status: 'approved' | 'rejected' | 'withdrawn',
) {
  const [row] = await trusted.tx
    .select()
    .from(onboardingKitReveals)
    .where(
      and(
        eq(onboardingKitReveals.orgId, trusted.actor.orgId),
        eq(onboardingKitReveals.id, request.entityId),
      ),
    )
    .for('update');
  if (!row || row.status !== 'pending')
    throw new ConflictError('errors.onboarding.kit.revealNotWaiting');
  if (status === 'approved' && row.createdBy === session.actor.userId)
    throw new ConflictError('errors.onboarding.kit.revealOwnApproval');
  await trusted.tx
    .update(onboardingKitReveals)
    .set({ status, decidedBy: session.actor.userId, decidedAt: new Date() })
    .where(eq(onboardingKitReveals.id, row.id));
  if (status === 'approved' && (row.formCode.startsWith(ANSWER) || row.formCode.startsWith(LAYOUT)))
    await apply(session, trusted, row.formCode);
  await session.audit({
    action: `onboarding.kit.reveal.${status}`,
    entityType: AUDIT,
    entityId: row.id,
    metadata: { form: row.formCode, inFull: row.identifiers },
  });
}

let registered = false;
export function registerKitRevealApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: KIT_REVEAL_ENTITY,
    subject: 'none',
    // A confirmation whose tick was taken back falls away without its maker.
    systemWithdrawable: true,
    noSubjectReason:
      'Which numbers a company form prints is how the paper looks, not anything about one person.',
    readPermission: 'onboarding.settings.manage',
    onApproved: (context) => decide(context, 'approved'),
    onRejected: (context) => decide(context, 'rejected'),
    onWithdrawn: (context) => decide(context, 'withdrawn'),
  });
}
