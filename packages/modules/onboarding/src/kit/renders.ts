import { and, asc, eq, lt, sql } from '@solarhr/db/orm';
import { onboardingCases, onboardingKitRenders, type Database } from '@solarhr/db';
import { DomainError, getFieldCipher, NotFoundError, systemActor, withScope } from '@solarhr/core';
import { storeDocument } from '@solarhr/core/documents';
import { createSigningRequest } from '@solarhr/core/esign';
import type { FormDeps, FormOutcome } from '../forms-service';
import { CASE_OWNER_TYPE, DOCUMENT_TYPES } from '../permissions';
import { loadSettings } from '../settings';
import { FONT_PLACEHOLDER, KIT_PURPOSE_HTML } from './service';

/*
 * The worker's part of the kit: the PDF of each page queued for printing or signing. The claim is
 * atomic, so a render is made once; a signing request is opened in the same transaction, with the
 * one signer the page was made for.
 */

const MAX_ATTEMPTS = 3;

export async function processKitRender(
  db: Database,
  renderId: string,
  deps: FormDeps,
): Promise<FormOutcome> {
  const [claimed] = await db
    .update(onboardingKitRenders)
    .set({
      renderState: 'rendering',
      renderAttempts: sql`${onboardingKitRenders.renderAttempts} + 1`,
    })
    .where(
      and(eq(onboardingKitRenders.id, renderId), eq(onboardingKitRenders.renderState, 'queued')),
    )
    .returning();
  if (!claimed?.htmlEnc) return 'skipped';
  const orgId = claimed.orgId;
  try {
    await withScope(db, systemActor(orgId), async (s) => {
      const [row] = await s.tx
        .select()
        .from(onboardingCases)
        .where(eq(onboardingCases.id, claimed.caseId));
      if (!row || !row.legalEntityId) throw new NotFoundError('errors.onboarding.noLegalEntity');
      const html = await getFieldCipher().decrypt(claimed.htmlEnc!, {
        orgId,
        purpose: KIT_PURPOSE_HTML,
      });
      const pdf = await deps.renderer.render({
        html: html.replace(FONT_PLACEHOLDER, () => deps.renderer.fontCss),
        footerLeft: claimed.footer,
      });
      const stored = await storeDocument(
        s,
        {
          // A page with values in full is filed under the type no role can open directly.
          typeKey:
            claimed.inFull.length > 0 ? DOCUMENT_TYPES.identityForm : DOCUMENT_TYPES.generatedForm,
          ownerEntityType: CASE_OWNER_TYPE,
          ownerEntityId: row.id,
          subjectUserId: row.candidateUserId,
          legalEntityId: row.legalEntityId,
          departmentId: row.departmentId,
          title: claimed.title,
          fileName: `joining-${claimed.formCode ?? 'kit'}`.replace(/[^\w.-]+/g, '-') + '.pdf',
          mediaType: 'application/pdf',
          bytes: pdf,
          source: 'generated',
        },
        deps,
      );
      let signingRequestId: string | null = null;
      if (claimed.purpose === 'sign') {
        const settings = await loadSettings(s.tx, orgId);
        const now = (deps.now ?? (() => new Date()))();
        const expiresAt = new Date(
          Date.parse(`${row.joiningDate}T00:00:00Z`) + (settings.toFollowDays + 1) * 86_400_000,
        );
        const request = await createSigningRequest(
          s,
          {
            documentId: stored.document.id,
            signers: [{ userId: claimed.signerUserId!, roleLabel: claimed.party ?? 'joiner' }],
            expiresAt: expiresAt > now ? expiresAt : new Date(now.getTime() + 7 * 86_400_000),
            title: claimed.title,
            // The form has its own signature boxes; the evidence goes on a page of its own.
            blockPlacement: 'own_page',
          },
          deps,
        );
        signingRequestId = request.id;
      }
      await s.tx
        .update(onboardingKitRenders)
        .set({ renderState: 'ready', documentId: stored.document.id, signingRequestId })
        .where(eq(onboardingKitRenders.id, claimed.id));
    });
    return 'ready';
  } catch (error) {
    const giveUp = error instanceof DomainError || claimed.renderAttempts >= MAX_ATTEMPTS;
    await db
      .update(onboardingKitRenders)
      .set({ renderState: giveUp ? 'failed' : 'queued' })
      .where(eq(onboardingKitRenders.id, claimed.id));
    // The class of failure only: the page holds personal details.
    console.warn(`[onboarding] kit page ${claimed.id} failed: ${(error as Error).name}`);
    return giveUp ? 'failed' : 'retry';
  }
}

/** Makes every queued page, oldest first. A page left "rendering" by a crashed worker is retried. */
export async function runKitSweep(
  db: Database,
  deps: FormDeps,
  options: { limit?: number } = {},
): Promise<{ ready: number; failed: number }> {
  const now = (deps.now ?? (() => new Date()))();
  await db
    .update(onboardingKitRenders)
    .set({ renderState: 'queued' })
    .where(
      and(
        eq(onboardingKitRenders.renderState, 'rendering'),
        lt(onboardingKitRenders.updatedAt, new Date(now.getTime() - 10 * 60 * 1000)),
      ),
    );
  const queued = await db
    .select({ id: onboardingKitRenders.id })
    .from(onboardingKitRenders)
    .where(
      and(
        eq(onboardingKitRenders.renderState, 'queued'),
        eq(onboardingKitRenders.superseded, false),
      ),
    )
    .orderBy(asc(onboardingKitRenders.updatedAt))
    .limit(options.limit ?? 20);
  const result = { ready: 0, failed: 0 };
  for (const { id } of queued) {
    const outcome = await processKitRender(db, id, deps);
    if (outcome === 'ready') result.ready += 1;
    if (outcome === 'failed') result.failed += 1;
  }
  return result;
}
