import { and, asc, desc, eq } from '@solarhr/db/orm';
import {
  legalEntities,
  people as peopleTable,
  statutoryMusterFiles,
  statutoryMusterLayouts,
  statutoryMusterNotes,
  users,
  type Database,
} from '@solarhr/db';
import {
  ConflictError,
  grantsFor,
  hasPermission,
  legalEntitiesResource,
  NotFoundError,
  systemActor,
  ValidationError,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { readDocument, requestDownload, storeDocument } from '@solarhr/core/documents';
import { DEFAULT_DAY_CODES, codeSetOn } from '@solarhr/module-attendance';
import { loadSummaries, personCondition } from '@solarhr/module-people';
import {
  periodCloseToday,
  periodsFor,
  getPeriod,
  trustedSession,
} from '@solarhr/module-period-close';
import { AUDIT, DOC_TYPES, FILE_ACCESS } from './constants';
import { delegated, orgDays, require_, type FileDeps } from './context';
import { sha256 } from './hash';
import { musterData, type MusterPeriod } from './muster-data';
import { musterHeaderLines, musterHtml, musterPage, musterWorkbook } from './muster-render';
import {
  addDaysIso,
  buildMuster,
  musterLayoutSchema,
  unknownCodes,
  validateMusterLayout,
  type MusterDocument,
  type MusterLayout,
} from './pure';

/*
 * The company's monthly muster: a grid for one legal entity and one attendance cycle, from a layout
 * the company edits (data, versioned). It is made for everyone employed in the cycle, before or
 * after the period closes; until it closes it says it is provisional. It holds only the people the
 * caller may see. A file holds what was asked for at that moment; it is a restricted document of the
 * system's, opened only through this module and only by someone who may see everyone in it.
 */

const OOXML = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface MusterLayoutRow {
  id: string;
  key: string;
  version: number;
  name: string;
  definition: MusterLayout;
  /** The newest version of its key: the one musters are made from. */
  current: boolean;
}

/** Every version of every muster layout, newest first. Needs `statutory.muster.read`. */
export async function listMusterLayouts(s: ScopedSession): Promise<MusterLayoutRow[]> {
  require_(s, 'statutory.muster.read');
  const rows = await s.tx
    .select()
    .from(statutoryMusterLayouts)
    .where(eq(statutoryMusterLayouts.orgId, s.actor.orgId))
    .orderBy(asc(statutoryMusterLayouts.key), desc(statutoryMusterLayouts.version));
  const seen = new Set<string>();
  return rows.map((r) => {
    const current = !seen.has(r.key);
    seen.add(r.key);
    return {
      id: r.id,
      key: r.key,
      version: r.version,
      name: r.name,
      definition: musterLayoutSchema.parse(r.definition),
      current,
    };
  });
}

function checkLayout(definition: unknown): MusterLayout {
  const parsed = musterLayoutSchema.safeParse(definition);
  if (!parsed.success || validateMusterLayout(parsed.data).length > 0)
    throw new ValidationError('errors.statutory.musterInvalid');
  return parsed.data;
}

/** Saves a new muster layout, or a new version of one. Needs `statutory.muster_layout.manage`. */
export async function saveMusterLayout(
  s: ScopedSession,
  input: { key: string; name: string; definition: unknown },
): Promise<{ id: string; version: number }> {
  require_(s, 'statutory.muster_layout.manage');
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(input.key))
    throw new ValidationError('errors.statutory.layoutKey');
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) throw new ValidationError('errors.statutory.layoutName');
  const definition = checkLayout(input.definition);
  const [latest] = await s.tx
    .select({ version: statutoryMusterLayouts.version })
    .from(statutoryMusterLayouts)
    .where(
      and(
        eq(statutoryMusterLayouts.orgId, s.actor.orgId),
        eq(statutoryMusterLayouts.key, input.key),
      ),
    )
    .orderBy(desc(statutoryMusterLayouts.version))
    .limit(1);
  const [row] = await s.tx
    .insert(statutoryMusterLayouts)
    .values({
      orgId: s.actor.orgId,
      key: input.key,
      version: (latest?.version ?? 0) + 1,
      name,
      definition: definition as unknown as Record<string, unknown>,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: latest ? 'statutory.muster_layout.changed' : 'statutory.muster_layout.added',
    entityType: AUDIT.musterLayout,
    entityId: row!.id,
    metadata: { key: row!.key, version: row!.version },
  });
  return { id: row!.id, version: row!.version };
}

async function currentLayout(s: ScopedSession, key: string) {
  const [row] = await s.tx
    .select()
    .from(statutoryMusterLayouts)
    .where(
      and(eq(statutoryMusterLayouts.orgId, s.actor.orgId), eq(statutoryMusterLayouts.key, key)),
    )
    .orderBy(desc(statutoryMusterLayouts.version))
    .limit(1);
  if (!row) throw new NotFoundError();
  return { row, definition: musterLayoutSchema.parse(row.definition) };
}

/** The people whose muster rows the caller may see. */
async function visiblePeople(s: ScopedSession): Promise<Set<string>> {
  const rows = await s.tx
    .select({ id: peopleTable.id })
    .from(peopleTable)
    .where(await personCondition(s, 'statutory.muster.read'));
  return new Set(rows.map((r) => r.id));
}

/** The people whose days paid out the caller may see: leave's own right, in its own scope. */
async function encashmentPeople(s: ScopedSession): Promise<Set<string>> {
  if (!hasPermission(s.actor, 'leave.encashment.read')) return new Set();
  const rows = await s.tx
    .select({ id: peopleTable.id })
    .from(peopleTable)
    .where(await personCondition(s, 'leave.encashment.read'));
  return new Set(rows.map((r) => r.id));
}

/**
 * Whether the caller may open a made file. One with anyone they may not see is hidden. One showing
 * days paid out is kept back from those who may not see them for everyone in it, but never from
 * whoever made it.
 */
async function fileReader(s: ScopedSession) {
  const visible = await visiblePeople(s);
  const paid = await encashmentPeople(s);
  return (row: {
    personIds: string[];
    document: unknown;
    madeBy: string;
  }): 'open' | 'withheld' | 'hidden' => {
    if (!row.personIds.every((id) => visible.has(id))) return 'hidden';
    if (row.madeBy === s.actor.userId || !(row.document as MusterDocument).paidOut) return 'open';
    return row.personIds.every((id) => paid.has(id)) ? 'open' : 'withheld';
  };
}

/**
 * The legal entities the caller may make a muster for: every one for an organisation-wide grant,
 * otherwise those the people they may see work in. Needs `statutory.muster.read`.
 */
export async function musterEntities(s: ScopedSession): Promise<{ id: string; name: string }[]> {
  require_(s, 'statutory.muster.read');
  const rows = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.active, true)))
    .orderBy(asc(legalEntities.legalName));
  if (grantsFor(s.actor, 'statutory.muster.read').some((g) => g.scopeType === 'all')) return rows;
  const theirs = new Set(
    (await loadSummaries(s, await personCondition(s, 'statutory.muster.read'))).map(
      (x) => x.legalEntityId,
    ),
  );
  return rows.filter((r) => theirs.has(r.id));
}

async function requireEntity(
  s: ScopedSession,
  legalEntityId: string,
): Promise<{ id: string; name: string }> {
  const found = (await musterEntities(s)).find((e) => e.id === legalEntityId);
  if (!found) throw new NotFoundError();
  return found;
}

/** The attendance cycles of an entity up to today, newest first. Needs `statutory.muster.read`. */
export async function listMusterPeriods(
  s: ScopedSession,
  input: { legalEntityId: string },
): Promise<MusterPeriod[]> {
  require_(s, 'statutory.muster.read');
  await requireEntity(s, input.legalEntityId);
  const today = await periodCloseToday(s);
  const rows = await periodsFor(delegated(s, ['period.period.read']), {
    legalEntityId: input.legalEntityId,
    from: addDaysIso(today, -370),
    to: today,
  });
  return rows
    .map((p) => ({ id: p.id, from: p.fromDate, to: p.toDate, status: p.status }))
    .sort((a, b) => b.from.localeCompare(a.from));
}

export interface MusterView {
  document: MusterDocument;
  period: MusterPeriod;
  /** The person of each row, for entering the free values kept against them. */
  personIds: string[];
  /** Codes the layout names that the company's codes do not have. */
  unknownCodes: string[];
}

interface Request {
  legalEntityId: string;
  periodId: string;
}

async function build(
  s: ScopedSession,
  input: Request & { layout: MusterLayout },
  options: { now?: Date },
): Promise<MusterView> {
  const entity = await requireEntity(s, input.legalEntityId);
  const found = await musterData(
    s,
    {
      ...input,
      entityName: entity.name,
      visible: await visiblePeople(s),
      encashmentFor: await encashmentPeople(s),
    },
    options,
  );
  return {
    document: buildMuster(input.layout, found.data),
    period: found.period,
    personIds: found.data.people.map((p) => p.personId),
    unknownCodes: unknownCodes(input.layout, found.codes),
  };
}

/**
 * The muster as it would be made now, for the screen. A saved layout needs `statutory.muster.read`;
 * trying one that is not saved yet also needs `statutory.muster_layout.manage`.
 */
export async function previewMuster(
  s: ScopedSession,
  input: Request & { layoutKey?: string | undefined; definition?: unknown },
  options: { now?: Date } = {},
): Promise<MusterView> {
  require_(s, 'statutory.muster.read');
  let layout: MusterLayout;
  if (input.definition !== undefined) {
    require_(s, 'statutory.muster_layout.manage');
    layout = checkLayout(input.definition);
  } else layout = (await currentLayout(s, input.layoutKey ?? '')).definition;
  return build(
    s,
    { legalEntityId: input.legalEntityId, periodId: input.periodId, layout },
    options,
  );
}

/** The codes in force at the end of a cycle, for the layout editor. Needs `statutory.muster.read`. */
export async function musterCodes(
  s: ScopedSession,
  input: { asOf: string },
): Promise<{ code: string; name: string }[]> {
  require_(s, 'statutory.muster.read');
  const set = await codeSetOn(s, input.asOf);
  const seen = new Set<string>();
  return (set?.codes ?? DEFAULT_DAY_CODES)
    .filter((c) => !seen.has(c.code) && seen.add(c.code))
    .map((c) => ({ code: c.code, name: c.name }));
}

export interface MusterFileView {
  id: string;
  from: string;
  to: string;
  format: 'xlsx' | 'pdf';
  status: 'queued' | 'ready' | 'failed';
  provisional: boolean;
  rows: number;
  layoutVersion: number;
  madeBy: string | null;
  madeOn: string;
}

async function viewsOf(
  s: ScopedSession,
  rows: (typeof statutoryMusterFiles.$inferSelect)[],
): Promise<MusterFileView[]> {
  const dayOf = await orgDays(s);
  const names = new Map(
    (
      await s.tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(eq(users.orgId, s.actor.orgId))
    ).map((u) => [u.id, u.name]),
  );
  return rows.map((r) => ({
    id: r.id,
    from: r.periodFrom,
    to: r.periodTo,
    format: r.format as 'xlsx' | 'pdf',
    status: r.status as MusterFileView['status'],
    provisional: r.provisional,
    rows: r.rowCount,
    layoutVersion: r.layoutVersion,
    madeBy: names.get(r.madeBy) ?? null,
    madeOn: dayOf(r.madeAt) ?? '',
  }));
}

const titleOf = (doc: MusterDocument, to: string) =>
  `${doc.titleLines[0] ?? 'Attendance muster'} ${to}`.slice(0, 120);

async function store(
  s: ScopedSession,
  input: {
    legalEntityId: string;
    title: string;
    fileName: string;
    mediaType: string;
    bytes: Buffer;
  },
  deps: FileDeps,
) {
  // The file is the system's, not a document of whoever asked for it.
  return storeDocument(
    trustedSession(s),
    {
      typeKey: DOC_TYPES.register,
      ownerEntityType: AUDIT.muster,
      ownerEntityId: input.legalEntityId,
      legalEntityId: input.legalEntityId,
      title: input.title,
      fileName: input.fileName,
      mediaType: input.mediaType,
      bytes: input.bytes,
      source: 'generated',
    },
    deps,
  );
}

/** Asks for the muster as a file. Excel is made now; a PDF is queued. Needs `statutory.muster.read`. */
export async function requestMuster(
  s: ScopedSession,
  input: Request & { layoutKey: string; format: 'xlsx' | 'pdf' },
  deps: FileDeps = {},
  options: { now?: Date } = {},
): Promise<MusterFileView> {
  require_(s, 'statutory.muster.read');
  const { row: layout, definition } = await currentLayout(s, input.layoutKey);
  const built = await build(s, { ...input, layout: definition }, options);
  const base = {
    orgId: s.actor.orgId,
    legalEntityId: input.legalEntityId,
    periodFrom: built.period.from,
    periodTo: built.period.to,
    layoutId: layout.id,
    layoutVersion: layout.version,
    provisional: built.document.provisional !== null,
    format: input.format,
    document: built.document as unknown as Record<string, unknown>,
    rowCount: built.document.rows.length,
    personIds: built.personIds,
    madeBy: s.actor.userId!,
  };
  const metadata = {
    from: built.period.from,
    to: built.period.to,
    format: input.format,
    rows: built.document.rows.length,
    layoutVersion: layout.version,
    provisional: base.provisional,
  };
  if (input.format === 'pdf') {
    const [row] = await s.tx
      .insert(statutoryMusterFiles)
      .values({ ...base, status: 'queued' })
      .returning();
    await s.audit({
      action: 'statutory.muster.requested',
      entityType: AUDIT.muster,
      entityId: row!.id,
      metadata,
    });
    return (await viewsOf(s, [row!]))[0]!;
  }
  const bytes = await musterWorkbook(built.document);
  const stored = await store(
    s,
    {
      legalEntityId: input.legalEntityId,
      title: titleOf(built.document, built.period.to),
      fileName: `muster-${built.period.to}.xlsx`,
      mediaType: OOXML,
      bytes,
    },
    deps,
  );
  const [row] = await s.tx
    .insert(statutoryMusterFiles)
    .values({
      ...base,
      status: 'ready',
      documentId: stored.document.id,
      fileSha256: sha256(bytes),
      readyAt: new Date(),
    })
    .returning();
  await s.audit({
    action: 'statutory.muster.generated',
    entityType: AUDIT.muster,
    entityId: row!.id,
    metadata: { ...metadata, sha256: row!.fileSha256 },
  });
  return (await viewsOf(s, [row!]))[0]!;
}

/** Draws the queued muster PDFs (the worker's pass; safe to repeat). */
export async function runMusterSweep(
  db: Database,
  options: { deps: FileDeps },
): Promise<{ rendered: number; failed: number }> {
  const renderer = options.deps.renderer;
  const out = { rendered: 0, failed: 0 };
  if (!renderer) return out;
  const queued = await db
    .select()
    .from(statutoryMusterFiles)
    .where(eq(statutoryMusterFiles.status, 'queued'))
    .orderBy(asc(statutoryMusterFiles.madeAt))
    .limit(10);
  for (const row of queued) {
    try {
      await withScope(db, systemActor(row.orgId), async (s) => {
        // Claimed under a row lock: a second worker waits, then finds it ready.
        const [still] = await s.tx
          .select({ status: statutoryMusterFiles.status })
          .from(statutoryMusterFiles)
          .where(eq(statutoryMusterFiles.id, row.id))
          .for('update');
        if (still?.status !== 'queued') return;
        const doc = row.document as unknown as MusterDocument;
        const entity = await delegated(s, ['core.entity.read']).get(
          legalEntitiesResource,
          row.legalEntityId,
        );
        const html = musterHtml(doc, renderer.fontCss);
        const bytes = Buffer.from(
          await renderer.render({
            html,
            footerLeft: entity.legalName,
            header: { right: musterHeaderLines(doc) },
            page: musterPage(doc),
          }),
        );
        const stored = await store(
          s,
          {
            legalEntityId: row.legalEntityId,
            title: `${titleOf(doc, row.periodTo)} (PDF)`,
            fileName: `muster-${row.periodTo}.pdf`,
            mediaType: 'application/pdf',
            bytes,
          },
          options.deps,
        );
        await s.tx
          .update(statutoryMusterFiles)
          .set({
            status: 'ready',
            documentId: stored.document.id,
            fileSha256: sha256(bytes),
            readyAt: new Date(),
          })
          .where(eq(statutoryMusterFiles.id, row.id));
        await s.audit({
          action: 'statutory.muster.generated',
          entityType: AUDIT.muster,
          entityId: row.id,
          metadata: { from: row.periodFrom, to: row.periodTo, format: 'pdf', rows: row.rowCount },
        });
        out.rendered += 1;
      });
    } catch {
      await db
        .update(statutoryMusterFiles)
        .set({ status: 'failed', errorCode: 'RENDER_FAILED' })
        .where(eq(statutoryMusterFiles.id, row.id));
      out.failed += 1;
    }
  }
  return out;
}

/**
 * The muster files made for an entity, newest first, and how many are kept back for leave's right
 * to see days paid out. Needs `statutory.muster.read`.
 */
export async function listMusterFiles(
  s: ScopedSession,
  input: { legalEntityId: string },
): Promise<{ files: MusterFileView[]; withheld: number }> {
  require_(s, 'statutory.muster.read');
  await requireEntity(s, input.legalEntityId);
  const may = await fileReader(s);
  const rows = await s.tx
    .select()
    .from(statutoryMusterFiles)
    .where(
      and(
        eq(statutoryMusterFiles.orgId, s.actor.orgId),
        eq(statutoryMusterFiles.legalEntityId, input.legalEntityId),
      ),
    )
    .orderBy(desc(statutoryMusterFiles.madeAt))
    .limit(200);
  // A file with anyone the caller may not see is not listed: not even its row count.
  return {
    files: await viewsOf(s, rows.filter((r) => may(r) === 'open').slice(0, 40)),
    withheld: rows.filter((r) => may(r) === 'withheld').length,
  };
}

/** A short-lived link to a ready muster. Needs `statutory.muster.read`; audited. */
export async function downloadMuster(
  s: ScopedSession,
  input: { fileId: string },
  deps: FileDeps = {},
): Promise<{ url: string; fileName: string }> {
  require_(s, 'statutory.muster.read');
  const [row] = await s.tx
    .select()
    .from(statutoryMusterFiles)
    .where(
      and(eq(statutoryMusterFiles.orgId, s.actor.orgId), eq(statutoryMusterFiles.id, input.fileId)),
    );
  if (!row) throw new NotFoundError();
  if ((await fileReader(s))(row) !== 'open') throw new NotFoundError();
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
    action: 'statutory.muster.downloaded',
    entityType: AUDIT.muster,
    entityId: row.id,
    metadata: { from: row.periodFrom, to: row.periodTo, format: row.format, rows: row.rowCount },
  });
  return { url: link.url, fileName: link.fileName };
}

/** Keeps a free value of a person for a cycle. Needs `statutory.muster_note.write`. */
export async function saveMusterNote(
  s: ScopedSession,
  input: Request & { personId: string; field: string; value: string },
): Promise<void> {
  require_(s, 'statutory.muster_note.write');
  if (!/^[a-z0-9_]{1,30}$/.test(input.field) || input.value.length > 200)
    throw new ValidationError('errors.statutory.musterNote');
  const t = trustedSession(s);
  const period = await getPeriod(t, input.periodId);
  if (period.legalEntityId !== input.legalEntityId) throw new NotFoundError();
  if (!(await visiblePeople(s)).has(input.personId)) throw new NotFoundError();
  const value = input.value.trim();
  const [row] = await s.tx
    .insert(statutoryMusterNotes)
    .values({
      orgId: s.actor.orgId,
      personId: input.personId,
      cycleFrom: period.fromDate,
      field: input.field,
      value,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoUpdate({
      target: [
        statutoryMusterNotes.orgId,
        statutoryMusterNotes.personId,
        statutoryMusterNotes.cycleFrom,
        statutoryMusterNotes.field,
      ],
      set: { value, updatedBy: s.actor.userId, updatedAt: new Date() },
    })
    .returning({ id: statutoryMusterNotes.id });
  await s.audit({
    action: 'statutory.muster_note.saved',
    entityType: AUDIT.musterNote,
    entityId: row!.id,
    metadata: { personId: input.personId, field: input.field, cycleFrom: period.fromDate },
  });
}
