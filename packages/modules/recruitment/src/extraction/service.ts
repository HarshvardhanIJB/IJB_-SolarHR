import { z } from 'zod';
import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  extractionFieldDecisions,
  recruitmentSettings,
  resumeExtractions,
  type Database,
  type Executor,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  ConflictError,
  hasPermission,
  NotFoundError,
  systemActor,
  ValidationError,
  withScope,
} from '@solarhr/core';
import { readDocument, type DocumentDeps } from '@solarhr/core/documents';
import { applyProfileFields, profileView, type ProfileFields } from '../candidates/profile';
import { loadCandidate } from '../candidates/service';
import { recruitmentPermissions as p } from '../permissions';
import { applicationsCandidateResource, applicationsResource } from '../resources';
import {
  extractionConfigFrom,
  type ExtractionAvailability,
  type ExtractionConfig,
  type ResumeExtractor,
} from './extractor';
import {
  extractionFieldKeys,
  parseExtraction,
  parseFieldValue,
  type ExtractionFieldKey,
  type ExtractionResult,
} from './schema';

/*
 * REC-05 service side: the organisation switch, queueing a run, the worker's sweep, and the
 * confirmation of suggested fields. The sweep writes the suggestions to `resume_extractions` and
 * nothing else; a profile changes only in `decideExtractionFields`, by a person, with an audit entry.
 * Resume text and model output are never logged and never put in an audit entry.
 */

// ── the organisation switch ──────────────────────────────────────────────────────────────────────

export interface RecruitmentSettingsView {
  extractionEnabled: boolean;
  poolRetentionMonths: number | null;
}

export async function readSettings(ex: Executor, orgId: string): Promise<RecruitmentSettingsView> {
  const [row] = await ex
    .select()
    .from(recruitmentSettings)
    .where(eq(recruitmentSettings.orgId, orgId));
  return {
    extractionEnabled: row?.extractionEnabled ?? false,
    poolRetentionMonths: row?.poolRetentionMonths ?? null,
  };
}

/** Whether extraction can run now: needs the key in the environment and the switch on. */
export function availabilityOf(
  settings: RecruitmentSettingsView,
  config: ExtractionConfig,
): ExtractionAvailability {
  if (!config.apiKey) return 'not_configured';
  return settings.extractionEnabled ? 'ready' : 'disabled';
}

export interface ExtractionSettingsView extends RecruitmentSettingsView {
  availability: ExtractionAvailability;
  /** The model name from the environment (not a secret). */
  model: string;
  canManage: boolean;
}

export async function getExtractionSettings(
  s: ScopedSession,
  config: ExtractionConfig = extractionConfigFrom(process.env),
): Promise<ExtractionSettingsView> {
  if (!hasPermission(s.actor, p['recruitment.application.read'])) throw new NotFoundError();
  const settings = await readSettings(s.tx, s.actor.orgId);
  return {
    ...settings,
    availability: availabilityOf(settings, config),
    model: config.model,
    canManage: hasPermission(s.actor, p['recruitment.settings.manage']),
  };
}

export const settingsPatchSchema = z.object({
  extractionEnabled: z.boolean().optional(),
  poolRetentionMonths: z.number().int().min(1).max(240).nullable().optional(),
});

/** An HR administrator turns extraction on or off and sets the talent pool retention period. Audited. */
export async function updateRecruitmentSettings(
  s: ScopedSession,
  raw: z.input<typeof settingsPatchSchema>,
): Promise<RecruitmentSettingsView> {
  if (!hasPermission(s.actor, p['recruitment.settings.manage'])) throw new NotFoundError();
  const patch = settingsPatchSchema.parse(raw);
  const orgId = s.actor.orgId;
  const before = await readSettings(s.tx, orgId);
  const next = {
    extractionEnabled: patch.extractionEnabled ?? before.extractionEnabled,
    poolRetentionMonths:
      patch.poolRetentionMonths === undefined
        ? before.poolRetentionMonths
        : patch.poolRetentionMonths,
  };
  await s.tx
    .insert(recruitmentSettings)
    .values({
      orgId,
      ...next,
      extractionChangedBy: s.actor.userId,
      extractionChangedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: recruitmentSettings.orgId,
      set: {
        ...next,
        ...(next.extractionEnabled !== before.extractionEnabled
          ? { extractionChangedBy: s.actor.userId, extractionChangedAt: new Date() }
          : {}),
        updatedAt: new Date(),
      },
    });
  await s.audit({
    action: 'recruitment.settings.update',
    entityType: 'recruitment.settings',
    entityId: orgId,
    before: { ...before },
    after: { ...next },
  });
  return next;
}

// ── queueing ─────────────────────────────────────────────────────────────────────────────────────

/** A run in the database; the worker picks queued rows up. */
export async function queueExtraction(
  ex: Executor,
  orgId: string,
  input: { applicationId: string; candidateId: string | null; requestedBy: string | null },
  config: ExtractionConfig = extractionConfigFrom(process.env),
): Promise<{ queued: boolean; availability: ExtractionAvailability }> {
  const settings = await readSettings(ex, orgId);
  const availability = availabilityOf(settings, config);
  if (availability !== 'ready') return { queued: false, availability };
  const [open] = await ex
    .select({ id: resumeExtractions.id })
    .from(resumeExtractions)
    .where(
      and(
        eq(resumeExtractions.applicationId, input.applicationId),
        inArray(resumeExtractions.status, ['queued', 'running']),
      ),
    )
    .limit(1);
  if (open) return { queued: false, availability };
  await ex.insert(resumeExtractions).values({
    orgId,
    applicationId: input.applicationId,
    candidateId: input.candidateId,
    requestedBy: input.requestedBy,
  });
  return { queued: true, availability };
}

/** "Extract again" from the screen. */
export async function requestExtraction(
  s: ScopedSession,
  applicationId: string,
  config: ExtractionConfig = extractionConfigFrom(process.env),
) {
  const orgId = s.actor.orgId;
  const scope = await s.where(applicationsCandidateResource, p['recruitment.candidate.manage']);
  const [row] = await s.tx
    .select({ a: applications, candidateId: applicationPipeline.candidateId })
    .from(applications)
    .leftJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .where(and(scope, eq(applications.id, applicationId)))
    .for('update', { of: applications });
  if (!row) throw new NotFoundError();
  if (!row.a.resumeDocumentId) throw new ValidationError('errors.pipeline.noResume');
  const result = await queueExtraction(
    s.tx,
    orgId,
    { applicationId, candidateId: row.candidateId, requestedBy: s.actor.userId },
    config,
  );
  if (result.availability !== 'ready')
    throw new ConflictError(`errors.pipeline.extraction.${result.availability}`);
  if (!result.queued) throw new ConflictError('errors.pipeline.extraction.running');
  await s.audit({
    action: 'recruitment.extraction.request',
    entityType: 'recruitment.application',
    entityId: applicationId,
  });
  return { queued: true };
}

// ── the worker's sweep ───────────────────────────────────────────────────────────────────────────

export interface ExtractionSweepResult {
  done: number;
  failed: number;
  skipped: number;
}

/**
 * Runs queued extractions. Each run is claimed with a conditional update, the resume is read
 * through the document store, and only `resume_extractions` is written. Never throws for one bad
 * resume; the run is marked `failed` with a short code.
 */
export async function runExtractionSweep(
  db: Database,
  options: {
    extractor: ResumeExtractor | null;
    config?: ExtractionConfig;
    now?: () => Date;
    limit?: number;
    documents?: DocumentDeps;
  },
): Promise<ExtractionSweepResult> {
  const now = options.now ?? (() => new Date());
  const result: ExtractionSweepResult = { done: 0, failed: 0, skipped: 0 };
  const claimed = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(resumeExtractions)
      .where(eq(resumeExtractions.status, 'queued'))
      .orderBy(asc(resumeExtractions.requestedAt))
      .limit(options.limit ?? 10)
      .for('update', { skipLocked: true });
    if (rows.length > 0) {
      await tx
        .update(resumeExtractions)
        .set({ status: 'running', model: options.extractor?.model ?? null })
        .where(
          inArray(
            resumeExtractions.id,
            rows.map((r) => r.id),
          ),
        );
    }
    return rows;
  });

  for (const run of claimed) {
    const finish = (
      status: 'done' | 'failed' | 'skipped',
      patch: { errorCode?: string; result?: ExtractionResult },
    ) =>
      withScope(db, systemActor(run.orgId), async (s) => {
        await s.tx
          .update(resumeExtractions)
          .set({
            status,
            errorCode: patch.errorCode ?? null,
            result: (patch.result as Record<string, unknown> | undefined) ?? null,
            finishedAt: now(),
          })
          .where(eq(resumeExtractions.id, run.id));
        await s.audit({
          action: `recruitment.extraction.${status}`,
          entityType: 'recruitment.application',
          entityId: run.applicationId,
          // Counts and codes only: never resume text or model output.
          after: {
            ...(patch.result
              ? {
                  fields: Object.keys(patch.result.fields).length,
                  dropped: patch.result.dropped.length,
                }
              : {}),
            ...(patch.errorCode ? { code: patch.errorCode } : {}),
          },
        });
      });
    if (!options.extractor) {
      await finish('skipped', { errorCode: 'not_configured' });
      result.skipped += 1;
      continue;
    }
    try {
      const resume = await withScope(db, systemActor(run.orgId), async (s) => {
        const [app] = await s.tx
          .select({ documentId: applications.resumeDocumentId })
          .from(applications)
          .where(eq(applications.id, run.applicationId));
        if (!app?.documentId) return null;
        const doc = await readDocument(s, app.documentId, {}, options.documents ?? {});
        return {
          fileName: doc.version.fileName,
          mediaType: doc.version.mediaType,
          bytes: new Uint8Array(doc.bytes),
        };
      });
      if (!resume) {
        await finish('failed', { errorCode: 'no_resume' });
        result.failed += 1;
        continue;
      }
      const raw = await options.extractor.extract(resume);
      const cleaned = parseExtraction(raw);
      if (Object.keys(cleaned.fields).length === 0) {
        await finish('failed', { errorCode: 'nothing_usable', result: cleaned });
        result.failed += 1;
      } else {
        await finish('done', { result: cleaned });
        result.done += 1;
      }
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code.slice(0, 40)
          : 'extractor_error';
      await finish('failed', { errorCode: code });
      result.failed += 1;
    }
  }
  return result;
}

// ── reading and confirming ───────────────────────────────────────────────────────────────────────

export type FieldDecision = 'pending' | 'accepted' | 'edited' | 'rejected';

export interface SuggestionView {
  key: ExtractionFieldKey;
  value: unknown;
  confidence: number;
  snippet: string;
  decision: FieldDecision;
  /** The value that went to the profile (for `edited`). */
  decidedValue: unknown;
}

export interface ExtractionView {
  availability: ExtractionAvailability;
  run: {
    id: string;
    status: string;
    errorCode: string | null;
    model: string | null;
    requestedAt: string;
    finishedAt: string | null;
  } | null;
  suggestions: SuggestionView[];
  droppedCount: number;
  canConfirm: boolean;
  hasResume: boolean;
}

export async function getExtraction(
  s: ScopedSession,
  applicationId: string,
  config: ExtractionConfig = extractionConfigFrom(process.env),
): Promise<ExtractionView> {
  const orgId = s.actor.orgId;
  const scope = await s.where(applicationsResource, p['recruitment.application.read']);
  const [app] = await s.tx
    .select({ resume: applications.resumeDocumentId })
    .from(applications)
    .where(and(scope, eq(applications.id, applicationId)));
  if (!app) throw new NotFoundError();
  const settings = await readSettings(s.tx, orgId);
  const [run] = await s.tx
    .select()
    .from(resumeExtractions)
    .where(
      and(eq(resumeExtractions.orgId, orgId), eq(resumeExtractions.applicationId, applicationId)),
    )
    .orderBy(desc(resumeExtractions.requestedAt))
    .limit(1);
  const decisions = run
    ? await s.tx
        .select()
        .from(extractionFieldDecisions)
        .where(eq(extractionFieldDecisions.extractionId, run.id))
    : [];
  const result = (run?.result ?? null) as ExtractionResult | null;
  const suggestions: SuggestionView[] = [];
  if (result?.fields) {
    for (const key of extractionFieldKeys) {
      const field = result.fields[key];
      if (!field) continue;
      const d = decisions.find((x) => x.fieldKey === key);
      suggestions.push({
        key,
        value: field.value,
        confidence: field.confidence,
        snippet: field.snippet,
        decision: (d?.decision as FieldDecision | undefined) ?? 'pending',
        decidedValue: d?.value ?? null,
      });
    }
  }
  return {
    availability: availabilityOf(settings, config),
    run: run
      ? {
          id: run.id,
          status: run.status,
          errorCode: run.errorCode,
          model: run.model,
          requestedAt: run.requestedAt.toISOString(),
          finishedAt: run.finishedAt?.toISOString() ?? null,
        }
      : null,
    suggestions,
    droppedCount: result?.dropped?.length ?? 0,
    canConfirm: hasPermission(s.actor, p['recruitment.candidate.manage']),
    hasResume: app.resume !== null,
  };
}

export const decisionsSchema = z.object({
  extractionId: z.uuid(),
  decisions: z
    .array(
      z.object({
        key: z.enum(extractionFieldKeys),
        decision: z.enum(['accepted', 'edited', 'rejected']),
        /** The typed value, required for `edited`. */
        value: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(extractionFieldKeys.length),
});

/**
 * A person accepts, edits or rejects suggested fields. Accepted and edited values go to the
 * candidate's profile; rejected ones are only recorded. One audit entry lists the fields and the
 * decision on each (never the values).
 */
export async function decideExtractionFields(
  s: ScopedSession,
  raw: z.input<typeof decisionsSchema>,
): Promise<{ applied: ExtractionFieldKey[] }> {
  const input = decisionsSchema.parse(raw);
  const orgId = s.actor.orgId;
  const [run] = await s.tx
    .select()
    .from(resumeExtractions)
    .where(and(eq(resumeExtractions.orgId, orgId), eq(resumeExtractions.id, input.extractionId)))
    .for('update');
  if (!run || run.status !== 'done') throw new NotFoundError();
  const scope = await s.where(applicationsCandidateResource, p['recruitment.candidate.manage']);
  const [app] = await s.tx
    .select({ candidateId: applicationPipeline.candidateId })
    .from(applications)
    .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .where(and(scope, eq(applications.id, run.applicationId)));
  if (!app) throw new NotFoundError();
  const { row: candidate } = await loadCandidate(
    s,
    app.candidateId,
    p['recruitment.candidate.manage'],
  );
  const suggested = (run.result as ExtractionResult | null)?.fields ?? {};

  const fields: ProfileFields = {};
  const rows: (typeof extractionFieldDecisions.$inferInsert)[] = [];
  for (const d of input.decisions) {
    const suggestion = suggested[d.key];
    if (!suggestion) throw new ValidationError('errors.pipeline.unknownField');
    if (d.decision === 'rejected') {
      rows.push({
        extractionId: run.id,
        fieldKey: d.key,
        orgId,
        decision: 'rejected',
        value: null,
        decidedBy: s.actor.userId!,
      });
      continue;
    }
    const value = d.decision === 'accepted' ? suggestion.value : d.value;
    const parsed = parseFieldValue(d.key, value);
    if (!parsed.ok) throw new ValidationError('errors.pipeline.badProfile');
    (fields as Record<string, unknown>)[d.key] = parsed.value;
    rows.push({
      extractionId: run.id,
      fieldKey: d.key,
      orgId,
      decision: d.decision,
      value: parsed.value as never,
      decidedBy: s.actor.userId!,
    });
  }
  for (const row of rows) {
    await s.tx
      .insert(extractionFieldDecisions)
      .values(row)
      .onConflictDoUpdate({
        target: [extractionFieldDecisions.extractionId, extractionFieldDecisions.fieldKey],
        set: {
          decision: row.decision,
          value: row.value,
          decidedBy: row.decidedBy,
          decidedAt: new Date(),
        },
      });
  }
  const before = profileView(candidate);
  if (Object.keys(fields).length > 0) await applyProfileFields(s.tx, candidate, fields);
  await s.audit({
    action: 'recruitment.extraction.confirm',
    entityType: 'recruitment.candidate',
    entityId: candidate.id,
    before: { profileUpdatedAt: before.updatedAt },
    after: {
      applicationId: run.applicationId,
      decisions: Object.fromEntries(rows.map((r) => [r.fieldKey, r.decision])),
    },
  });
  return { applied: Object.keys(fields) as ExtractionFieldKey[] };
}
