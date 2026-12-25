import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { documentTemplates, documentTemplateVersions } from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { defineApprovalEntity } from '../approvals/registry';
import { submitForApproval } from '../approvals/engine';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { findSensitiveValue } from '../notifications/guard';
import { TemplateError, type MergeData, type MergeField } from './fields';
import { buildDocumentHtml, pageSpecSchema, type PageSpec } from './layout';
import { checkMergeData, mergeTemplate, parseFields, validateTemplateDefinition } from './merge';
import { templatesResource } from './permissions';

/*
 * Template catalogue and version life cycle (CORE-09):
 *   draft → pending_approval → published → retired
 * Publishing goes through the approval engine (entity `templates.template_version`); the creator of
 * a version cannot approve it. A version that left draft is frozen by a database trigger.
 */

export const TEMPLATE_APPROVAL_ENTITY = 'templates.template_version';

export type TemplateRow = typeof documentTemplates.$inferSelect;
export type TemplateVersionRow = typeof documentTemplateVersions.$inferSelect;

export interface TemplateContent {
  subject?: string | null | undefined;
  bodyHtml: string;
  fields: MergeField[];
  options?: { letterhead?: boolean | undefined; page?: PageSpec | undefined } | undefined;
}

export interface CreateTemplateInput extends TemplateContent {
  key: string;
  kind: TemplateRow['kind'];
  name: string;
  description?: string | null | undefined;
  numberKind?: string | null | undefined;
  documentTypeKey?: string | null | undefined;
}

const versionAudit = 'templates.template_version';

async function setVersionStatus(
  tx: ScopedSession['tx'],
  versionId: string,
  patch: Partial<typeof documentTemplateVersions.$inferInsert>,
) {
  await tx
    .update(documentTemplateVersions)
    .set(patch)
    .where(eq(documentTemplateVersions.id, versionId));
}

// The approval engine calls these inside the decision's transaction. They run with the system
// session because approvers hold no template permission; the decision itself is attributed to the
// person in the approval trail and the audit entries below.
defineApprovalEntity({
  entityType: TEMPLATE_APPROVAL_ENTITY,
  subject: 'none',
  noSubjectReason: 'A document template is not about any one person.',
  onApproved: async ({ session, trusted, request, comment }) => {
    const [version] = await trusted.tx
      .select()
      .from(documentTemplateVersions)
      .where(eq(documentTemplateVersions.id, request.entityId))
      .for('update');
    if (!version || version.status !== 'pending_approval') {
      throw new ConflictError('errors.templates.notPending');
    }
    const now = new Date();
    // Retire the version that was in force; publish this one.
    await trusted.tx
      .update(documentTemplateVersions)
      .set({ status: 'retired', retiredAt: now })
      .where(
        and(
          eq(documentTemplateVersions.templateId, version.templateId),
          eq(documentTemplateVersions.status, 'published'),
        ),
      );
    await setVersionStatus(trusted.tx, version.id, {
      status: 'published',
      publishedAt: now,
      publishedBy: session.actor.userId,
    });
    await session.audit({
      action: 'template.version.publish',
      entityType: versionAudit,
      entityId: version.id,
      before: { status: 'pending_approval' },
      after: { status: 'published' },
      metadata: {
        templateId: version.templateId,
        versionNo: version.versionNo,
        requestId: request.id,
        comment,
      },
    });
  },
  onRejected: async ({ session, trusted, request, comment }) => {
    await setVersionStatus(trusted.tx, request.entityId, { status: 'draft' });
    await session.audit({
      action: 'template.version.reject',
      entityType: versionAudit,
      entityId: request.entityId,
      before: { status: 'pending_approval' },
      after: { status: 'draft' },
      metadata: { requestId: request.id, comment },
    });
  },
  onSentBack: async ({ session, trusted, request, comment }) => {
    await setVersionStatus(trusted.tx, request.entityId, { status: 'draft' });
    await session.audit({
      action: 'template.version.send_back',
      entityType: versionAudit,
      entityId: request.entityId,
      before: { status: 'pending_approval' },
      after: { status: 'draft' },
      metadata: { requestId: request.id, comment },
    });
  },
  onWithdrawn: async ({ session, trusted, request }) => {
    await setVersionStatus(trusted.tx, request.entityId, { status: 'draft' });
    await session.audit({
      action: 'template.version.withdraw',
      entityType: versionAudit,
      entityId: request.entityId,
      before: { status: 'pending_approval' },
      after: { status: 'draft' },
      metadata: { requestId: request.id },
    });
  },
});

function checkContent(content: TemplateContent): MergeField[] {
  const fields = parseFields(content.fields);
  validateTemplateDefinition({ ...content, fields });
  if (
    content.options?.page !== undefined &&
    !pageSpecSchema.safeParse(content.options.page).success
  ) {
    throw new TemplateError('errors.templates.badPage');
  }
  return fields;
}

/** Creates a template with its first draft version. Needs `templates.template.manage`. */
export async function createTemplate(
  s: ScopedSession,
  input: CreateTemplateInput,
): Promise<{ template: TemplateRow; version: TemplateVersionRow }> {
  if (!/^[a-z][a-z0-9_]*$/.test(input.key)) throw new ValidationError('errors.templates.badKey');
  const fields = checkContent(input);
  const template = await s.create(templatesResource, {
    key: input.key,
    kind: input.kind,
    name: input.name,
    description: input.description ?? null,
    numberKind: input.numberKind ?? null,
    documentTypeKey: input.documentTypeKey ?? null,
    active: true,
  });
  const [version] = await s.tx
    .insert(documentTemplateVersions)
    .values({
      orgId: s.actor.orgId,
      templateId: template.id,
      versionNo: 1,
      status: 'draft',
      subject: input.subject ?? null,
      bodyHtml: input.bodyHtml,
      fields,
      options: input.options ?? {},
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'template.version.create',
    entityType: versionAudit,
    entityId: version!.id,
    metadata: { templateId: template.id, versionNo: 1 },
  });
  return { template, version: version! };
}

async function loadVersion(s: ScopedSession, versionId: string, lock = false) {
  // Reads go through the template resource, so the template permissions apply.
  const query = s.tx
    .select({ version: documentTemplateVersions, template: documentTemplates })
    .from(documentTemplateVersions)
    .innerJoin(documentTemplates, eq(documentTemplates.id, documentTemplateVersions.templateId))
    .where(
      and(
        eq(documentTemplateVersions.orgId, s.actor.orgId),
        eq(documentTemplateVersions.id, versionId),
        await s.where(templatesResource, templatesResource.permissions.read, { orgWide: true }),
      ),
    );
  const [row] = await (lock ? query.for('update', { of: documentTemplateVersions }) : query);
  if (!row) throw new NotFoundError();
  return row;
}

/** Starts a new draft from the latest version of a template. One open draft at a time. */
export async function createDraftVersion(
  s: ScopedSession,
  templateId: string,
): Promise<TemplateVersionRow> {
  const template = await s.get(templatesResource, templateId);
  await s.where(templatesResource, templatesResource.permissions.update); // permission check
  const versions = await s.tx
    .select()
    .from(documentTemplateVersions)
    .where(
      and(
        eq(documentTemplateVersions.orgId, s.actor.orgId),
        eq(documentTemplateVersions.templateId, template.id),
      ),
    )
    .orderBy(desc(documentTemplateVersions.versionNo));
  if (versions.some((v) => v.status === 'draft' || v.status === 'pending_approval')) {
    throw new ConflictError('errors.templates.openVersionExists');
  }
  const latest = versions[0];
  if (!latest) throw new NotFoundError();
  const [version] = await s.tx
    .insert(documentTemplateVersions)
    .values({
      orgId: s.actor.orgId,
      templateId: template.id,
      versionNo: latest.versionNo + 1,
      status: 'draft',
      subject: latest.subject,
      bodyHtml: latest.bodyHtml,
      fields: latest.fields,
      options: latest.options,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'template.version.create',
    entityType: versionAudit,
    entityId: version!.id,
    metadata: { templateId: template.id, versionNo: version!.versionNo, copiedFrom: latest.id },
  });
  return version!;
}

/** Edits a draft version. Published or pending versions are frozen. */
export async function saveDraft(
  s: ScopedSession,
  versionId: string,
  content: TemplateContent,
): Promise<TemplateVersionRow> {
  await s.where(templatesResource, templatesResource.permissions.update);
  const { version } = await loadVersion(s, versionId, true);
  if (version.status !== 'draft') throw new ConflictError('errors.templates.notDraft');
  const fields = checkContent(content);
  const [after] = await s.tx
    .update(documentTemplateVersions)
    .set({
      subject: content.subject ?? null,
      bodyHtml: content.bodyHtml,
      fields,
      options: content.options ?? {},
      updatedBy: s.actor.userId,
    })
    .where(eq(documentTemplateVersions.id, version.id))
    .returning();
  await s.audit({
    action: 'template.version.update',
    entityType: versionAudit,
    entityId: version.id,
    metadata: { templateId: version.templateId, versionNo: version.versionNo },
  });
  return after!;
}

/**
 * Submits a draft for publishing through the approval engine. The version's creator is the maker
 * and can never approve it; the submitter cannot either.
 */
export async function submitVersionForPublish(
  s: ScopedSession,
  versionId: string,
): Promise<{ requestId: string }> {
  await s.where(templatesResource, templatesResource.permissions.update);
  const { version, template } = await loadVersion(s, versionId, true);
  if (version.status !== 'draft') throw new ConflictError('errors.templates.notDraft');
  checkContent({
    subject: version.subject,
    bodyHtml: version.bodyHtml,
    fields: version.fields as MergeField[],
  });
  await setVersionStatus(s.tx, version.id, {
    status: 'pending_approval',
    updatedBy: s.actor.userId,
  });
  const request = await submitForApproval(s, {
    entityType: TEMPLATE_APPROVAL_ENTITY,
    entityId: version.id,
    makerId: version.createdBy ?? s.actor.userId!,
    // The template name is typed by people; keep a long number in it from blocking the request.
    title: findSensitiveValue(template.name)
      ? `Publish template v${version.versionNo}`
      : `Publish template: ${template.name} v${version.versionNo}`,
    facts: {},
  });
  await s.audit({
    action: 'template.version.submit',
    entityType: versionAudit,
    entityId: version.id,
    before: { status: 'draft' },
    after: { status: 'pending_approval' },
    metadata: { requestId: request.id },
  });
  return { requestId: request.id };
}

export async function listTemplates(
  s: ScopedSession,
): Promise<(TemplateRow & { publishedVersionNo: number | null })[]> {
  const templates = await s.list(templatesResource, { orderBy: [documentTemplates.name] });
  if (templates.length === 0) return [];
  const published = await s.tx
    .select({
      templateId: documentTemplateVersions.templateId,
      versionNo: documentTemplateVersions.versionNo,
    })
    .from(documentTemplateVersions)
    .where(
      and(
        eq(documentTemplateVersions.orgId, s.actor.orgId),
        eq(documentTemplateVersions.status, 'published'),
        inArray(
          documentTemplateVersions.templateId,
          templates.map((t) => t.id),
        ),
      ),
    );
  const byTemplate = new Map(published.map((row) => [row.templateId, row.versionNo]));
  return templates.map((template) => ({
    ...template,
    publishedVersionNo: byTemplate.get(template.id) ?? null,
  }));
}

export async function getTemplate(
  s: ScopedSession,
  templateId: string,
): Promise<{ template: TemplateRow; versions: TemplateVersionRow[] }> {
  const template = await s.get(templatesResource, templateId);
  const versions = await s.tx
    .select()
    .from(documentTemplateVersions)
    .where(
      and(
        eq(documentTemplateVersions.orgId, s.actor.orgId),
        eq(documentTemplateVersions.templateId, template.id),
      ),
    )
    .orderBy(desc(documentTemplateVersions.versionNo));
  return { template, versions };
}

/** The published version of a template (by key), or NotFound when none is published. */
export async function getPublishedVersion(
  s: ScopedSession,
  templateKey: string,
): Promise<{ template: TemplateRow; version: TemplateVersionRow }> {
  const [template] = await s.list(templatesResource, {
    where: eq(documentTemplates.key, templateKey),
    limit: 1,
  });
  if (!template || !template.active) throw new NotFoundError('errors.templates.unknown');
  const [version] = await s.tx
    .select()
    .from(documentTemplateVersions)
    .where(
      and(
        eq(documentTemplateVersions.orgId, s.actor.orgId),
        eq(documentTemplateVersions.templateId, template.id),
        eq(documentTemplateVersions.status, 'published'),
      ),
    );
  if (!version) throw new NotFoundError('errors.templates.notPublished');
  return { template, version };
}

/**
 * A version that has been in force: published now, or retired since. For printing what was frozen
 * against it earlier; a draft or a version waiting for approval is never printed.
 */
export async function getPrintableVersion(
  s: ScopedSession,
  templateKey: string,
  versionId: string,
): Promise<{ template: TemplateRow; version: TemplateVersionRow }> {
  const [template] = await s.list(templatesResource, {
    where: eq(documentTemplates.key, templateKey),
    limit: 1,
  });
  if (!template) throw new NotFoundError('errors.templates.unknown');
  const [version] = await s.tx
    .select()
    .from(documentTemplateVersions)
    .where(
      and(
        eq(documentTemplateVersions.orgId, s.actor.orgId),
        eq(documentTemplateVersions.templateId, template.id),
        eq(documentTemplateVersions.id, versionId),
        inArray(documentTemplateVersions.status, ['published', 'retired']),
      ),
    );
  if (!version) throw new NotFoundError('errors.templates.notPublished');
  return { template, version };
}

/**
 * Preview of a version with sample or real data: a complete HTML document (layout, CSP, no
 * fonts) to show in a sandboxed frame. Sensitive fields stay masked.
 */
export async function previewVersion(
  s: ScopedSession,
  versionId: string,
  data: MergeData,
): Promise<{ html: string }> {
  const { version, template } = await loadVersion(s, versionId);
  const fields = parseFields(version.fields);
  checkMergeData(fields, data);
  const merged = mergeTemplate(
    { subject: version.subject, bodyHtml: version.bodyHtml, fields },
    data,
    { reveal: false, system: { letterNumber: 'PREVIEW', issueDate: '' } },
  );
  return {
    html: buildDocumentHtml({
      title: template.name,
      bodyHtml: merged.bodyHtml,
      entity: { legalName: 'Preview', addressLines: [] },
      letterNumber: 'PREVIEW',
      fontCss: '',
    }),
  };
}
