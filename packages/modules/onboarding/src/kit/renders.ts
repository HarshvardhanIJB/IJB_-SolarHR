import { and, asc, eq, isNull, lt, sql } from '@solarhr/db/orm';
import {
  legalEntities,
  onboardingCases,
  onboardingKitForms,
  onboardingKitRenders,
  onboardingKits,
  type Database,
} from '@solarhr/db';
import {
  DomainError,
  getFieldCipher,
  NotFoundError,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { storeDocument } from '@solarhr/core/documents';
import { createSigningRequest } from '@solarhr/core/esign';
import type { FormDeps, FormOutcome } from '../forms-service';
import { CASE_OWNER_TYPE, DOCUMENT_TYPES } from '../permissions';
import { loadSettings } from '../settings';
import { sessionToday } from '../context';
import { loadKit, type LoadedKit } from './definitions';
import { measureCover, measureForm, sectionPages } from './fit';
import type { Branding } from './render';
import { brandingOf, FONT_PLACEHOLDER, KIT_PURPOSE_HTML } from './service';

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
    // The page is drawn holding no lock: the joiner's and HR's saves do not wait for a PDF.
    const html = await getFieldCipher().decrypt(claimed.htmlEnc, {
      orgId,
      purpose: KIT_PURPOSE_HTML,
    });
    const page = html.replace(FONT_PLACEHOLDER, () => deps.renderer.fontCss);
    const pdf = await deps.renderer.render({ html: page, footerLeft: claimed.footer });
    const pageCounts = await sectionPages(deps.renderer, page, pdf, claimed.footer);
    await withScope(db, systemActor(orgId), async (s) => {
      // Now the case is held, and what may have happened meanwhile is looked at again.
      const [row] = await s.tx
        .select()
        .from(onboardingCases)
        .where(eq(onboardingCases.id, claimed.caseId))
        .for('update');
      if (!row || !row.legalEntityId) throw new NotFoundError('errors.onboarding.noLegalEntity');
      const [fresh] = await s.tx
        .select({ superseded: onboardingKitRenders.superseded })
        .from(onboardingKitRenders)
        .where(eq(onboardingKitRenders.id, claimed.id));
      // Taken back since it was asked for: no file, and above all no request to sign it.
      if (row.status === 'cancelled' || fresh?.superseded !== false) {
        await s.tx
          .update(onboardingKitRenders)
          .set({ renderState: 'failed' })
          .where(eq(onboardingKitRenders.id, claimed.id));
        return;
      }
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
        .set({ renderState: 'ready', documentId: stored.document.id, signingRequestId, pageCounts })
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

/**
 * Counts the pages of each form that states how many it fills and has not been counted since it last
 * changed. Measured with the tallest header the company has: a letterhead, where one is set.
 */
export async function runFitSweep(
  db: Database,
  deps: FormDeps,
  options: { limit?: number } = {},
): Promise<number> {
  const limit = options.limit ?? 5;
  const forms = await db
    .select()
    .from(onboardingKitForms)
    .where(
      and(
        isNull(onboardingKitForms.fit),
        isNull(onboardingKitForms.effectiveTo),
        sql`${onboardingKitForms.definition} -> 'layout' ->> 'pages' is not null`,
      ),
    )
    .limit(limit);
  const covers = await db
    .select()
    .from(onboardingKits)
    .where(
      and(
        isNull(onboardingKits.fit),
        isNull(onboardingKits.effectiveTo),
        sql`${onboardingKits.definition} -> 'cover' -> 'layout' ->> 'pages' is not null`,
      ),
    )
    .limit(limit);
  let measured = 0;
  const count = async (
    orgId: string,
    work: (kit: LoadedKit, header: Branding, s: ScopedSession) => Promise<void>,
  ) => {
    try {
      await withScope(db, systemActor(orgId), async (s) => {
        const kit = await loadKit(s.tx, orgId, await sessionToday(s));
        const entities = await s.tx
          .select()
          .from(legalEntities)
          .where(eq(legalEntities.orgId, orgId));
        const tallest = entities.find((e) => e.letterheadFileKey) ?? entities[0];
        if (!kit || !tallest) return;
        await work(kit, await brandingOf(tallest, deps), s);
        measured += 1;
      });
    } catch (error) {
      console.warn(`[onboarding] page count failed: ${(error as Error).name}`);
    }
  };
  for (const row of forms) {
    await count(row.orgId, async (kit, header, s) => {
      const form = kit.forms.find((f) => f.code === row.code);
      if (!form) return;
      const fit = await measureForm(deps.renderer, kit.kit, header, form);
      // Saved again while being counted: the new one is counted on the next pass.
      await s.tx
        .update(onboardingKitForms)
        .set({ fit })
        .where(
          and(
            eq(onboardingKitForms.id, row.id),
            sql`${onboardingKitForms.definition} = ${JSON.stringify(row.definition)}::jsonb`,
          ),
        );
    });
  }
  for (const row of covers) {
    await count(row.orgId, async (kit, header, s) => {
      const fit = await measureCover(deps.renderer, kit.kit, header, kit.forms);
      await s.tx
        .update(onboardingKits)
        .set({ fit })
        .where(
          and(
            eq(onboardingKits.id, row.id),
            sql`${onboardingKits.definition} = ${JSON.stringify(row.definition)}::jsonb`,
          ),
        );
    });
  }
  return measured;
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
  await runFitSweep(db, deps);
  const result = { ready: 0, failed: 0 };
  for (const { id } of queued) {
    const outcome = await processKitRender(db, id, deps);
    if (outcome === 'ready') result.ready += 1;
    if (outcome === 'failed') result.failed += 1;
  }
  return result;
}
