import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  statutoryRegisterFiles,
  statutoryRegisterTemplates,
  users,
  type Database,
} from '@solarhr/db';
import {
  ConflictError,
  legalEntitiesResource,
  NotFoundError,
  systemActor,
  ValidationError,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { readDocument, requestDownload, storeDocument } from '@solarhr/core/documents';
import { getObjectStore, type ObjectStore } from '@solarhr/core/storage';
import { buildDocumentHtml, entityImages, type LetterEntity } from '@solarhr/core/templates';
import { AUDIT, DOC_TYPES, FILE_ACCESS } from './constants';
import { delegated, orgDays, require_, type FileDeps } from './context';
import { sha256 } from './hash';
import { runMusterSweep } from './muster';
import { registerData } from './register-data';
import { calendarEntitiesResource } from './resources';
import {
  REGISTER_KINDS,
  inr,
  layoutTable,
  monthBounds,
  monthLabel,
  registerTemplateSchema,
  validateTemplate,
  type RegisterKind,
  type RegisterTable,
  type RegisterTemplate,
} from './pure';

/*
 * The statutory registers: wage, attendance (muster), deductions and advances, leave. Each register is
 * made for one legal entity and one month from a template stored as data; adding a state's format is
 * adding a template (a data change). Excel is made at once; a PDF is queued and drawn by the worker.
 * The files hold wages and attendance, so they are restricted documents opened only through this
 * module, and every download is audited.
 */

const OOXML = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface TemplateRow {
  id: string;
  key: string;
  kind: RegisterKind;
  name: string;
  stateCode: string | null;
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  verified: boolean;
  active: boolean;
  definition: RegisterTemplate;
}

const toTemplate = (r: typeof statutoryRegisterTemplates.$inferSelect): TemplateRow => ({
  id: r.id,
  key: r.key,
  kind: r.kind as RegisterKind,
  name: r.name,
  stateCode: r.stateCode,
  version: r.version,
  effectiveFrom: r.effectiveFrom,
  effectiveTo: r.effectiveTo,
  verified: r.verified,
  active: r.active,
  definition: registerTemplateSchema.parse(r.definition),
});

/** Every register template version. Needs `statutory.register.read`. */
export async function listRegisterTemplates(s: ScopedSession): Promise<TemplateRow[]> {
  require_(s, 'statutory.register.read');
  const rows = await s.tx
    .select()
    .from(statutoryRegisterTemplates)
    .where(eq(statutoryRegisterTemplates.orgId, s.actor.orgId))
    .orderBy(
      asc(statutoryRegisterTemplates.kind),
      asc(statutoryRegisterTemplates.key),
      desc(statutoryRegisterTemplates.version),
    );
  return rows.map(toTemplate);
}

/** Adds a register format or a new version of one (a data change, no code). Needs `statutory.settings.manage`. */
export async function saveRegisterTemplate(
  s: ScopedSession,
  input: {
    key: string;
    name: string;
    stateCode: string | null;
    effectiveFrom: string;
    definition: unknown;
    verified?: boolean | undefined;
  },
): Promise<TemplateRow> {
  require_(s, 'statutory.settings.manage');
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(input.key))
    throw new ValidationError('errors.statutory.layoutKey');
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) throw new ValidationError('errors.statutory.layoutName');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom))
    throw new ValidationError('errors.core.badDate');
  const parsed = registerTemplateSchema.safeParse(input.definition);
  if (!parsed.success || validateTemplate(parsed.data).length > 0)
    throw new ValidationError('errors.statutory.layoutInvalid');
  const [latest] = await s.tx
    .select()
    .from(statutoryRegisterTemplates)
    .where(
      and(
        eq(statutoryRegisterTemplates.orgId, s.actor.orgId),
        eq(statutoryRegisterTemplates.key, input.key),
      ),
    )
    .orderBy(desc(statutoryRegisterTemplates.version))
    .limit(1);
  if (latest && latest.kind !== parsed.data.kind)
    throw new ConflictError('errors.statutory.layoutKind');
  if (latest && input.effectiveFrom <= latest.effectiveFrom)
    throw new ConflictError('errors.statutory.layoutDate');
  if (latest && latest.effectiveTo === null) {
    const d = new Date(`${input.effectiveFrom}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    await s.tx
      .update(statutoryRegisterTemplates)
      .set({ effectiveTo: d.toISOString().slice(0, 10), updatedBy: s.actor.userId })
      .where(eq(statutoryRegisterTemplates.id, latest.id));
  }
  const [row] = await s.tx
    .insert(statutoryRegisterTemplates)
    .values({
      orgId: s.actor.orgId,
      key: input.key,
      kind: parsed.data.kind,
      name,
      stateCode: input.stateCode,
      version: (latest?.version ?? 0) + 1,
      definition: parsed.data as unknown as Record<string, unknown>,
      effectiveFrom: input.effectiveFrom,
      verified: input.verified === true,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: latest ? 'statutory.register_template.changed' : 'statutory.register_template.added',
    entityType: AUDIT.registerTemplate,
    entityId: row!.id,
    metadata: { key: row!.key, version: row!.version, verified: row!.verified },
  });
  return toTemplate(row!);
}

async function templateFor(
  s: ScopedSession,
  input: { kind: RegisterKind; month: string; templateId?: string | undefined },
): Promise<TemplateRow> {
  const { to } = monthBounds(input.month);
  const rows = await s.tx
    .select()
    .from(statutoryRegisterTemplates)
    .where(
      and(
        eq(statutoryRegisterTemplates.orgId, s.actor.orgId),
        eq(statutoryRegisterTemplates.kind, input.kind),
        eq(statutoryRegisterTemplates.active, true),
        lte(statutoryRegisterTemplates.effectiveFrom, to),
        or(
          isNull(statutoryRegisterTemplates.effectiveTo),
          sql`${statutoryRegisterTemplates.effectiveTo} >= ${to}`,
        ),
        input.templateId ? eq(statutoryRegisterTemplates.id, input.templateId) : undefined,
      ),
    )
    .orderBy(desc(statutoryRegisterTemplates.version));
  const hit = rows.find((r) => r.stateCode === null) ?? rows[0];
  if (!hit) throw new NotFoundError();
  return toTemplate(hit);
}

// ---------------------------------------------------------------------------------------------

export interface BuiltRegister {
  table: RegisterTable;
  template: TemplateRow;
  rowCount: number;
  entityName: string;
  runs: number;
}

/** Builds the register's table from stored data. Does no permission check beyond the scoped entity read: callers check theirs. */
export async function buildRegister(
  s: ScopedSession,
  input: {
    legalEntityId: string;
    month: string;
    kind: RegisterKind;
    templateId?: string | undefined;
  },
): Promise<BuiltRegister> {
  const entity = await s.get(calendarEntitiesResource, input.legalEntityId);
  const template = await templateFor(s, input);
  const data = await registerData(s, input);
  const table = layoutTable(
    template.definition,
    [entity.legalName, monthLabel(input.month), ...(data.note ? [data.note] : [])].join(' · '),
    data.rows,
    data.dayColumns,
  );
  return {
    table,
    template,
    rowCount: data.rows.length,
    entityName: entity.legalName,
    runs: data.runs,
  };
}

const cellText = (value: unknown, money: boolean): string => {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'bigint') return money ? inr(value) : value.toString();
  return String(value);
};

const esc = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The register as an HTML body for the PDF renderer. */
export function registerBodyHtml(built: BuiltRegister): string {
  const t = built.table;
  const head = t.headings.map((h, i) => `<th class="${t.aligns[i]}">${esc(h)}</th>`).join('');
  const body = t.rows
    .map(
      (r) =>
        `<tr>${r.map((c, i) => `<td class="${t.aligns[i]}${t.money[i] ? ' amount' : ''}">${esc(cellText(c, t.money[i]!))}</td>`).join('')}</tr>`,
    )
    .join('');
  const foot = t.totals
    ? `<tr>${t.totals.map((c, i) => `<th class="${t.aligns[i]}${t.money[i] ? ' amount' : ''}">${esc(cellText(c, t.money[i]!))}</th>`).join('')}</tr>`
    : '';
  return `<style>.reg{font-size:7.5pt} .reg th,.reg td{padding:2px 4px} .reg .right{text-align:right} .reg .center{text-align:center}</style>
<div class="reg"><h1>${esc(t.title)}</h1><p>${esc(t.subtitle)}</p>
<table><tr>${head}</tr>${body}${foot}</table>
<p>${built.template.verified ? '' : 'Format not yet confirmed by a consultant. '}Made from the payroll, attendance and leave records of ${esc(built.entityName)}.</p></div>`;
}

async function workbookOf(built: BuiltRegister): Promise<Buffer> {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(built.table.title.slice(0, 31));
  const t = built.table;
  sheet.addRow([t.title]);
  sheet.addRow([t.subtitle]);
  sheet.addRow([]);
  sheet.addRow(t.headings).font = { bold: true };
  const asCell = (v: unknown, money: boolean) =>
    typeof v === 'bigint' ? (money ? Number(v) / 100 : Number(v)) : (v ?? '');
  for (const r of t.rows) {
    const row = sheet.addRow(r.map((c, i) => asCell(c, t.money[i]!)));
    t.money.forEach((m, i) => {
      if (m) row.getCell(i + 1).numFmt = '#,##0.00';
    });
  }
  if (t.totals) {
    const row = sheet.addRow(t.totals.map((c, i) => asCell(c, t.money[i]!)));
    row.font = { bold: true };
    t.money.forEach((m, i) => {
      if (m) row.getCell(i + 1).numFmt = '#,##0.00';
    });
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

export interface RegisterFileView {
  id: string;
  legalEntityId: string;
  kind: RegisterKind;
  month: string;
  format: 'xlsx' | 'pdf';
  status: 'queued' | 'ready' | 'failed';
  rows: number | null;
  templateVersion: number;
  madeBy: string | null;
  /** The organisation's date it was asked for. */
  madeOn: string;
}

async function viewsOf(
  s: ScopedSession,
  rows: (typeof statutoryRegisterFiles.$inferSelect)[],
): Promise<RegisterFileView[]> {
  const dayOf = await orgDays(s);
  const ids = [...new Set(rows.map((r) => r.madeBy))];
  const names = ids.length
    ? new Map(
        (
          await s.tx
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, ids)))
        ).map((u) => [u.id, u.name]),
      )
    : new Map<string, string>();
  return rows.map((r) => ({
    id: r.id,
    legalEntityId: r.legalEntityId,
    kind: r.kind as RegisterKind,
    month: r.month,
    format: r.format as 'xlsx' | 'pdf',
    status: r.status as RegisterFileView['status'],
    rows: r.rowCount,
    templateVersion: r.templateVersion,
    madeBy: names.get(r.madeBy) ?? null,
    madeOn: dayOf(r.madeAt) ?? '',
  }));
}

/**
 * Asks for a register. Excel is made now; a PDF is queued for the worker. A register with no run
 * locked for the month is refused (there is nothing stored to make it from). Needs `statutory.register.read`.
 */
export async function requestRegister(
  s: ScopedSession,
  input: {
    legalEntityId: string;
    month: string;
    kind: RegisterKind;
    format: 'xlsx' | 'pdf';
    templateId?: string | undefined;
  },
  deps: FileDeps = {},
): Promise<RegisterFileView> {
  require_(s, 'statutory.register.read');
  if (!/^\d{4}-\d{2}-01$/.test(input.month)) throw new ValidationError('errors.core.badDate');
  if (!REGISTER_KINDS.includes(input.kind))
    throw new ValidationError('errors.statutory.registerKind');
  const built = await buildRegister(s, input);
  if (built.runs === 0) throw new ConflictError('errors.statutory.noRuns');
  const base = {
    orgId: s.actor.orgId,
    legalEntityId: input.legalEntityId,
    kind: input.kind,
    month: input.month,
    templateId: built.template.id,
    templateVersion: built.template.version,
    format: input.format,
    madeBy: s.actor.userId!,
  };
  if (input.format === 'pdf') {
    const [row] = await s.tx
      .insert(statutoryRegisterFiles)
      .values({ ...base, status: 'queued' })
      .returning();
    await s.audit({
      action: 'statutory.register.requested',
      entityType: AUDIT.register,
      entityId: row!.id,
      metadata: { kind: input.kind, month: input.month, format: 'pdf' },
    });
    return (await viewsOf(s, [row!]))[0]!;
  }
  const bytes = await workbookOf(built);
  const fileName = `${input.kind}-register-${input.month.slice(0, 7)}.xlsx`;
  const stored = await storeDocument(
    delegated(s, [FILE_ACCESS.register, 'documents.document.upload', 'documents.sensitive.read']),
    {
      typeKey: DOC_TYPES.register,
      ownerEntityType: AUDIT.register,
      ownerEntityId: input.legalEntityId,
      legalEntityId: input.legalEntityId,
      title: `${built.table.title} ${monthLabel(input.month)}`,
      fileName,
      mediaType: OOXML,
      bytes,
      source: 'generated',
    },
    deps,
  );
  const [row] = await s.tx
    .insert(statutoryRegisterFiles)
    .values({
      ...base,
      status: 'ready',
      documentId: stored.document.id,
      fileSha256: sha256(bytes),
      rowCount: built.rowCount,
      readyAt: new Date(),
    })
    .returning();
  await s.audit({
    action: 'statutory.register.generated',
    entityType: AUDIT.register,
    entityId: row!.id,
    metadata: {
      kind: input.kind,
      month: input.month,
      format: 'xlsx',
      rows: built.rowCount,
      templateVersion: built.template.version,
      verified: built.template.verified,
      sha256: row!.fileSha256,
    },
  });
  return (await viewsOf(s, [row!]))[0]!;
}

/** The entity's pictures on a register, only where its template chooses them. */
export async function registerImages(
  template: Pick<RegisterTemplate, 'letterhead'>,
  entity: { logoFileKey: string | null; letterheadFileKey: string | null },
  store: ObjectStore,
): Promise<{ logo: string | null; letterhead: string | null }> {
  return template.letterhead ? entityImages(entity, store) : { logo: null, letterhead: null };
}

/** Draws the queued register PDFs (the worker's pass; safe to repeat). */
export async function runRegisterSweep(
  db: Database,
  options: { deps: FileDeps },
): Promise<{ rendered: number; failed: number }> {
  const renderer = options.deps.renderer;
  const out = { rendered: 0, failed: 0 };
  if (!renderer) return out;
  // The company muster's PDFs are drawn on the same pass.
  const muster = await runMusterSweep(db, options);
  out.rendered += muster.rendered;
  out.failed += muster.failed;
  const queued = await db
    .select()
    .from(statutoryRegisterFiles)
    .where(eq(statutoryRegisterFiles.status, 'queued'))
    .orderBy(asc(statutoryRegisterFiles.madeAt))
    .limit(20);
  for (const row of queued) {
    const claimed = await db
      .update(statutoryRegisterFiles)
      .set({ errorCode: null })
      .where(
        and(eq(statutoryRegisterFiles.id, row.id), eq(statutoryRegisterFiles.status, 'queued')),
      )
      .returning({ id: statutoryRegisterFiles.id });
    if (claimed.length === 0) continue;
    try {
      await withScope(db, systemActor(row.orgId), async (s) => {
        const built = await buildRegister(s, {
          legalEntityId: row.legalEntityId,
          month: row.month,
          kind: row.kind as RegisterKind,
        });
        const entity = await delegated(s, ['core.entity.read']).get(
          legalEntitiesResource,
          row.legalEntityId,
        );
        const letter: LetterEntity = {
          legalName: entity.legalName,
          tradeName: entity.tradeName,
          cin: entity.cin,
          addressLines: [
            entity.addressLine1,
            entity.addressLine2,
            `${entity.city} ${entity.pincode}`,
          ].filter((l): l is string => Boolean(l)),
        };
        const images = await registerImages(
          built.template.definition,
          entity,
          options.deps.store ?? getObjectStore(),
        );
        // The template says how wide its table needs the page to be (landscape by default).
        const page = { size: 'A4', orientation: built.template.definition.orientation } as const;
        const html = buildDocumentHtml({
          title: built.table.title,
          bodyHtml: registerBodyHtml(built),
          entity: letter,
          logoDataUri: images.logo,
          letterheadDataUri: images.letterhead,
          fontCss: renderer.fontCss,
          page,
        });
        const bytes = Buffer.from(
          await renderer.render({
            html,
            footerLeft: `${entity.legalName} · ${built.table.title}`,
            page,
          }),
        );
        const stored = await storeDocument(
          delegated(s, [
            FILE_ACCESS.register,
            'documents.document.upload',
            'documents.sensitive.read',
          ]),
          {
            typeKey: DOC_TYPES.register,
            ownerEntityType: AUDIT.register,
            ownerEntityId: row.legalEntityId,
            legalEntityId: row.legalEntityId,
            title: `${built.table.title} ${monthLabel(row.month)} (PDF)`,
            fileName: `${row.kind}-register-${row.month.slice(0, 7)}.pdf`,
            mediaType: 'application/pdf',
            bytes,
            source: 'generated',
          },
          options.deps,
        );
        await s.tx
          .update(statutoryRegisterFiles)
          .set({
            status: 'ready',
            documentId: stored.document.id,
            fileSha256: sha256(bytes),
            rowCount: built.rowCount,
            readyAt: new Date(),
          })
          .where(eq(statutoryRegisterFiles.id, row.id));
        await s.audit({
          action: 'statutory.register.generated',
          entityType: AUDIT.register,
          entityId: row.id,
          metadata: { kind: row.kind, month: row.month, format: 'pdf', rows: built.rowCount },
        });
      });
      out.rendered += 1;
    } catch {
      await db
        .update(statutoryRegisterFiles)
        .set({ status: 'failed', errorCode: 'RENDER_FAILED' })
        .where(eq(statutoryRegisterFiles.id, row.id));
      out.failed += 1;
    }
  }
  return out;
}

/** The registers made for an entity (newest first). Needs `statutory.register.read`. */
export async function listRegisterFiles(
  s: ScopedSession,
  input: { legalEntityId: string; month?: string | undefined },
): Promise<RegisterFileView[]> {
  require_(s, 'statutory.register.read');
  await s.get(calendarEntitiesResource, input.legalEntityId);
  const rows = await s.tx
    .select()
    .from(statutoryRegisterFiles)
    .where(
      and(
        eq(statutoryRegisterFiles.orgId, s.actor.orgId),
        eq(statutoryRegisterFiles.legalEntityId, input.legalEntityId),
        input.month ? eq(statutoryRegisterFiles.month, input.month) : undefined,
      ),
    )
    .orderBy(desc(statutoryRegisterFiles.madeAt))
    .limit(60);
  return viewsOf(s, rows);
}

/** A short-lived link to a ready register. Needs `statutory.register.read`; audited. */
export async function downloadRegister(
  s: ScopedSession,
  input: { fileId: string },
  deps: FileDeps = {},
): Promise<{ url: string; fileName: string }> {
  require_(s, 'statutory.register.read');
  const [row] = await s.tx
    .select()
    .from(statutoryRegisterFiles)
    .where(
      and(
        eq(statutoryRegisterFiles.orgId, s.actor.orgId),
        eq(statutoryRegisterFiles.id, input.fileId),
      ),
    );
  if (!row) throw new NotFoundError();
  await s.get(calendarEntitiesResource, row.legalEntityId);
  if (row.status !== 'ready' || !row.documentId)
    throw new ConflictError('errors.statutory.notReady');
  const access = delegated(s, [
    FILE_ACCESS.register,
    'documents.document.read',
    'documents.sensitive.read',
  ]);
  const { bytes } = await readDocument(access, row.documentId, {}, deps);
  if (sha256(bytes) !== row.fileSha256) throw new ConflictError('errors.statutory.fileChanged');
  const link = await requestDownload(access, row.documentId, {}, deps);
  await s.audit({
    action: 'statutory.register.downloaded',
    entityType: AUDIT.register,
    entityId: row.id,
    metadata: { kind: row.kind, month: row.month, format: row.format, rows: row.rowCount },
  });
  return { url: link.url, fileName: link.fileName };
}
