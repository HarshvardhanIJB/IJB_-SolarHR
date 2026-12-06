import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  legalEntityRegistrations,
  statutoryChallans,
  statutoryFilingFiles,
  statutoryFilingRuns,
  statutoryFilings,
  statutoryLayouts,
  users,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { readDocument, requestDownload, storeDocument } from '@solarhr/core/documents';
import { revealStatutoryIds } from '@solarhr/module-people';
import { AUDIT, DOC_TYPES, FILE_ACCESS, FILING_ERRORS, SEAL } from './constants';
import { entityItems } from './calendar';
import {
  delegated,
  namesOf,
  orgDays,
  require_,
  sealJson,
  unsealJson,
  type FileDeps,
} from './context';
import { sha256 } from './hash';
import { layoutFor } from './layouts';
import { filingsResource, obligationsResource, calendarEntitiesResource } from './resources';
import { loadSources, type RunInfo, type SourceLoader } from './sources';
import { readWorkbook, writeWorkbook } from './workbook';
import {
  amountDue,
  buildMembers,
  expectedFile,
  kindCandidates,
  mismatchesOf,
  monthBounds,
  monthLabel,
  reconcile,
  renderFile,
  totalsOf,
  validateRows,
  validateText,
  FILE_NAMES,
  OBLIGATION_KINDS,
  type ArrearsEntry,
  type Check,
  type FileIds,
  type FileProblem,
  type FilingKind,
  type FilingTotals,
  type Member,
  type ObligationKind,
  type Problem,
} from './pure';
import { payrollRunToday } from '@solarhr/module-payroll-run';

/*
 * A filing is one obligation of one legal entity (and state) for one month, built from locked or paid
 * runs only. Preparing gathers the members and amounts, ties every total to the runs' own totals to
 * the paisa and stores the result sealed; a problem (a missing UAN or ESI number, a wage that cannot be
 * found) lists the person by name and blocks the file. Making the file reads the identifiers in one
 * audited call, checks the rendered file against its layout and stores it as a restricted document.
 */

export interface Deps extends FileDeps {
  /** Test seam: replaces the read of the payroll runs. */
  loadSources?: SourceLoader;
}

interface StoredPayload {
  members: Member[];
  arrears: ArrearsEntry[];
  runs: RunInfo[];
  checks: Check[];
  problems: Problem[];
  preparedOn: string;
}

const KINDS: readonly string[] = ['pf', 'esi', 'pt', 'lwf'];

// ---------------------------------------------------------------------------------------------
// Views

export interface MemberView {
  personId: string;
  name: string;
  employeeCode: string | null;
  payableDays: string;
  lopDays: string;
  /** Paise as text. */
  amounts: Record<string, string>;
  wages: Record<string, string>;
}

export interface CheckView {
  key: Check['key'];
  code: string | null;
  filing: string;
  payroll: string;
  ok: boolean;
  skipped: boolean;
}

export interface ProblemView {
  code: Problem['code'];
  blocking: boolean;
  personId: string | null;
  name: string | null;
  detail: string | null;
}

export interface ArrearsView {
  personId: string;
  name: string;
  forPeriod: string;
  code: string;
  amount: string;
  runId: string;
}

export interface FileView {
  id: string;
  fileName: string;
  layoutName: string;
  layoutVersion: number;
  verified: boolean;
  members: number;
  controlHash: string;
  /** Paise as text: the totals the file carries. */
  totals: Record<string, string>;
  status: 'generated' | 'void';
  madeBy: string | null;
  /** The organisation's date it was made on. */
  madeOn: string;
}

export interface FilingView {
  obligationId: string;
  filingId: string | null;
  legalEntityId: string;
  entityName: string;
  kind: ObligationKind;
  stateCode: string | null;
  periodFrom: string;
  periodTo: string;
  dueDate: string | null;
  status: 'open' | 'prepared' | 'filed' | 'paid';
  /** live: gathered now from the runs and not stored; stored: as prepared. */
  source: 'live' | 'stored' | 'none';
  runs: { runId: string; kind: string; label: string | null; payDate: string }[];
  members: MemberView[];
  arrears: ArrearsView[];
  totals: Record<string, string> | null;
  /** What the challan should be for, in paise as text. */
  dueAmount: string | null;
  checks: CheckView[];
  problems: ProblemView[];
  /** The file can be made (no blocking problem, every total ties). */
  ready: boolean;
  noRuns: boolean;
  registration: { number: string; authority: string | null } | null;
  preparedBy: string | null;
  /** The organisation's date it was prepared on. */
  preparedOn: string | null;
  files: FileView[];
  /** The organisation's date now, for date pickers (never the browser's). */
  today: string;
}

const T = (n: bigint) => n.toString();

const memberView = (m: Member): MemberView => ({
  personId: m.personId,
  name: m.name,
  employeeCode: m.employeeCode,
  payableDays: m.payableDays,
  lopDays: m.lopDays,
  amounts: Object.fromEntries(Object.entries(m.amounts).map(([k, v]) => [k, T(v)])),
  wages: Object.fromEntries(Object.entries(m.wages).map(([k, v]) => [k, T(v)])),
});
const checkView = (c: Check): CheckView => ({
  key: c.key,
  code: c.code,
  filing: T(c.filing),
  payroll: T(c.payroll),
  ok: c.ok,
  skipped: c.skipped === true,
});
const totalsView = (t: FilingTotals): Record<string, string> =>
  Object.fromEntries(Object.entries(t).map(([k, v]) => [k, String(v)]));

// ---------------------------------------------------------------------------------------------
// Gathering

interface Computed {
  members: Member[];
  arrears: ArrearsEntry[];
  runs: RunInfo[];
  checks: Check[];
  problems: Problem[];
  totals: FilingTotals;
  noRuns: boolean;
  registration: { number: string; authority: string | null } | null;
}

async function compute(
  s: ScopedSession,
  ob: { legalEntityId: string; kind: string; stateCode: string | null; periodFrom: string },
  deps: Deps,
): Promise<Computed> {
  const kind = ob.kind as FilingKind;
  const { to: periodTo } = monthBounds(ob.periodFrom);
  const load = deps.loadSources ?? loadSources;
  const sources = await load(s, {
    legalEntityId: ob.legalEntityId,
    periodFrom: ob.periodFrom,
    periodTo,
  });
  const regs = await s.tx
    .select()
    .from(legalEntityRegistrations)
    .where(
      and(
        eq(legalEntityRegistrations.orgId, s.actor.orgId),
        eq(legalEntityRegistrations.legalEntityId, ob.legalEntityId),
        eq(legalEntityRegistrations.kind, kind),
        lte(legalEntityRegistrations.effectiveFrom, periodTo),
        or(
          isNull(legalEntityRegistrations.effectiveTo),
          sql`${legalEntityRegistrations.effectiveTo} >= ${ob.periodFrom}`,
        ),
      ),
    );
  const reg = regs.find((r) =>
    kind === 'pt' || kind === 'lwf' ? r.stateCode === ob.stateCode : true,
  );
  const problems: Problem[] = [];
  if (!reg)
    problems.push({
      code: 'NO_REGISTRATION',
      blocking: true,
      personId: null,
      name: null,
      detail: kind,
    });
  const has = { uan: new Set<string>(), esic: new Set<string>() };
  if (sources.runs.length > 0 && (kind === 'pf' || kind === 'esi')) {
    const candidates = kindCandidates(kind, sources.people);
    if (candidates.length > 0) {
      const { ids } = await revealStatutoryIds(s, {
        personIds: candidates,
        onDate: periodTo,
        reason: `${kind === 'pf' ? 'PF' : 'ESI'} return check for ${monthLabel(ob.periodFrom)}`,
      });
      for (const id of ids) {
        if (id.uan) has.uan.add(id.personId);
        if (id.esic) has.esic.add(id.personId);
      }
    }
  }
  const built = buildMembers({
    kind,
    stateCode: ob.stateCode,
    periodTo,
    people: sources.people,
    edliCeiling: sources.edliCeiling,
    hasUan: has.uan,
    hasEsic: has.esic,
  });
  const totals = totalsOf(
    kind,
    built.members,
    sources.refs.flatMap((r) => r.establishments),
  );
  const checks = reconcile({
    kind,
    stateCode: ob.stateCode,
    runs: sources.refs,
    people: sources.people,
    members: built.members,
    totals,
  });
  return {
    members: built.members,
    arrears: built.arrears,
    runs: sources.runs,
    checks,
    problems: [...problems, ...built.problems],
    totals,
    noRuns: sources.runs.length === 0,
    registration: reg ? { number: reg.registrationNumber, authority: reg.authority } : null,
  };
}

async function registrationOf(
  s: ScopedSession,
  ob: { legalEntityId: string; kind: string; stateCode: string | null; periodFrom: string },
): Promise<{ number: string; authority: string | null } | null> {
  const kind = ob.kind === 'tds_deposit' || ob.kind === 'tds_quarterly' ? 'tan' : ob.kind;
  const { to } = monthBounds(ob.periodFrom);
  const regs = await s.tx
    .select()
    .from(legalEntityRegistrations)
    .where(
      and(
        eq(legalEntityRegistrations.orgId, s.actor.orgId),
        eq(legalEntityRegistrations.legalEntityId, ob.legalEntityId),
        eq(legalEntityRegistrations.kind, kind as 'pf'),
        lte(legalEntityRegistrations.effectiveFrom, to),
        or(
          isNull(legalEntityRegistrations.effectiveTo),
          sql`${legalEntityRegistrations.effectiveTo} >= ${ob.periodFrom}`,
        ),
      ),
    );
  const hit = regs.find((r) =>
    kind === 'pt' || kind === 'lwf' ? r.stateCode === ob.stateCode : true,
  );
  return hit ? { number: hit.registrationNumber, authority: hit.authority } : null;
}

const readyOf = (c: Pick<Computed, 'checks' | 'problems' | 'noRuns' | 'members'>) =>
  !c.noRuns && mismatchesOf(c.checks).length === 0 && !c.problems.some((p) => p.blocking);

async function obligationOf(
  s: ScopedSession,
  obligationId: string,
  kinds: readonly string[] = KINDS,
) {
  const ob = await s.get(obligationsResource, obligationId);
  if (!kinds.includes(ob.kind)) throw new ValidationError('errors.statutory.noFiling');
  return ob;
}

async function filingRowOf(s: ScopedSession, obligationId: string) {
  const [row] = await s.tx
    .select()
    .from(statutoryFilings)
    .where(
      and(
        eq(statutoryFilings.orgId, s.actor.orgId),
        eq(statutoryFilings.obligationId, obligationId),
      ),
    );
  return row;
}

async function userNameMap(s: ScopedSession, ids: readonly (string | null)[]) {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (list.length === 0) return new Map<string, string>();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, list)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function viewOf(
  s: ScopedSession,
  ob: Awaited<ReturnType<typeof obligationOf>>,
  filing: typeof statutoryFilings.$inferSelect | undefined,
  live: Computed | null,
): Promise<FilingView> {
  const kind = ob.kind as ObligationKind;
  const entity = await s.get(calendarEntitiesResource, ob.legalEntityId);
  const cal = await entityItems(s, ob.legalEntityId, ob.periodFrom, 1);
  const item = cal.items.find(
    (i) => i.kind === ob.kind && (i.stateCode ?? null) === (ob.stateCode ?? null),
  );
  let stored: StoredPayload | null = null;
  let totals: FilingTotals | null = null;
  if (filing && filing.payloadEnc && filing.totalsEnc) {
    stored = await unsealJson<StoredPayload>(s, SEAL.payload, filing.payloadEnc);
    totals = await unsealJson<FilingTotals>(s, SEAL.totals, filing.totalsEnc);
  }
  const source: FilingView['source'] = stored ? 'stored' : live ? 'live' : 'none';
  const view = stored ?? live;
  const t = stored ? totals : (live?.totals ?? null);
  const files = filing
    ? await s.tx
        .select({
          f: statutoryFilingFiles,
          layoutName: statutoryLayouts.name,
          verified: statutoryLayouts.verified,
        })
        .from(statutoryFilingFiles)
        .innerJoin(statutoryLayouts, eq(statutoryLayouts.id, statutoryFilingFiles.layoutId))
        .where(eq(statutoryFilingFiles.filingId, filing.id))
        .orderBy(desc(statutoryFilingFiles.madeAt))
    : [];
  const names = await userNameMap(s, [filing?.preparedBy ?? null, ...files.map((x) => x.f.madeBy)]);
  const regs = live?.registration ?? (await registrationOf(s, ob));
  const dayOf = await orgDays(s);
  return {
    obligationId: ob.id,
    filingId: filing?.id ?? null,
    legalEntityId: ob.legalEntityId,
    entityName: entity.legalName,
    kind,
    stateCode: ob.stateCode,
    periodFrom: ob.periodFrom,
    periodTo: monthBounds(ob.periodFrom).to,
    dueDate: item?.dueDate ?? null,
    status: (filing?.status as FilingView['status']) ?? 'open',
    source,
    runs: (view?.runs ?? []).map((r) => ({
      runId: r.runId,
      kind: r.kind,
      label: r.label,
      payDate: r.payDate,
    })),
    members: (view?.members ?? []).map(memberView),
    arrears: (view?.arrears ?? []).map((a) => ({
      personId: a.personId,
      name: a.name,
      forPeriod: a.forPeriod,
      code: a.code,
      amount: T(a.amount),
      runId: a.runId,
    })),
    totals: t ? totalsView(t) : null,
    dueAmount:
      t && kind !== 'tds_deposit' && kind !== 'tds_quarterly' ? T(amountDue(kind, t)) : null,
    checks: (view?.checks ?? []).map(checkView),
    problems: (view?.problems ?? []).map((p) => ({
      code: p.code,
      blocking: p.blocking,
      personId: p.personId,
      name: p.name,
      detail: p.detail,
    })),
    ready: view ? readyOf({ ...view, noRuns: live?.noRuns ?? false }) : false,
    noRuns: live?.noRuns ?? false,
    registration: regs,
    preparedBy: filing?.preparedBy ? (names.get(filing.preparedBy) ?? null) : null,
    preparedOn: dayOf(filing?.preparedAt ?? null),
    today: await payrollRunToday(s),
    files: files.map(({ f, layoutName, verified }) => ({
      id: f.id,
      fileName: f.fileName,
      layoutName,
      layoutVersion: f.layoutVersion,
      verified,
      members: f.memberCount,
      controlHash: f.controlHash,
      totals: {},
      status: f.status as FileView['status'],
      madeBy: names.get(f.madeBy) ?? null,
      madeOn: dayOf(f.madeAt) ?? '',
    })),
  };
}

/** A filing as stored: its state, the members and amounts as prepared, the checks, the files. Needs `statutory.filing.read`. */
export async function getFiling(
  s: ScopedSession,
  input: { obligationId: string },
): Promise<FilingView> {
  require_(s, 'statutory.filing.read');
  // Any obligation of the calendar has a page; those without a return (TDS) take proof only.
  const ob = await obligationOf(s, input.obligationId, OBLIGATION_KINDS);
  return viewOf(s, ob, await filingRowOf(s, ob.id), null);
}

/**
 * Gathers the filing now from the locked runs without storing anything: the members, the amounts,
 * the payroll comparison and the problems. Needs `statutory.filing.prepare`, the run's own read rights
 * and (for PF and ESI) the right to read identifiers; opening the sheets is audited by the payroll
 * module.
 */
export async function previewFiling(
  s: ScopedSession,
  input: { obligationId: string },
  deps: Deps = {},
): Promise<FilingView> {
  require_(s, 'statutory.filing.prepare');
  const ob = await obligationOf(s, input.obligationId);
  const filing = await filingRowOf(s, ob.id);
  if (filing && filing.status !== 'open' && filing.status !== 'prepared')
    return viewOf(s, ob, filing, null);
  const live = await compute(s, ob, deps);
  return viewOf(
    s,
    ob,
    filing && filing.status === 'prepared'
      ? { ...filing, payloadEnc: null, totalsEnc: null }
      : filing,
    live,
  );
}

export type PrepareResult =
  | { ok: true; filing: FilingView }
  | { ok: false; reason: 'no_runs' }
  | { ok: false; reason: 'blocked'; view: FilingView }
  | { ok: false; reason: 'totals_mismatch'; view: FilingView };

/**
 * Stores the filing as prepared (sealed members and amounts) when nothing blocks it and every total
 * ties to the runs' own totals to the paisa; otherwise stores nothing and says what is wrong. It may
 * be prepared again until it is filed (files made before are marked void). Needs `statutory.filing.prepare`.
 */
export async function prepareFiling(
  s: ScopedSession,
  input: { obligationId: string },
  deps: Deps = {},
): Promise<PrepareResult> {
  require_(s, 'statutory.filing.prepare');
  const ob = await obligationOf(s, input.obligationId);
  const existing = await filingRowOf(s, ob.id);
  if (existing && (existing.status === 'filed' || existing.status === 'paid'))
    throw new ConflictError('errors.statutory.alreadyFiled');
  const c = await compute(s, ob, deps);
  const live = await viewOf(
    s,
    ob,
    existing && existing.status === 'prepared'
      ? { ...existing, payloadEnc: null, totalsEnc: null }
      : existing,
    c,
  );
  if (c.noRuns) return { ok: false, reason: 'no_runs' };
  if (mismatchesOf(c.checks).length > 0)
    return { ok: false, reason: 'totals_mismatch', view: live };
  if (c.problems.some((p) => p.blocking)) return { ok: false, reason: 'blocked', view: live };
  const today = await payrollRunToday(s);
  const payload: StoredPayload = {
    members: c.members,
    arrears: c.arrears,
    runs: c.runs,
    checks: c.checks,
    problems: c.problems,
    preparedOn: today,
  };
  const kind = ob.kind as FilingKind;
  const hash = sha256(
    JSON.stringify([
      kind,
      ob.stateCode,
      ob.periodFrom,
      c.members.length,
      Object.entries(c.totals).map(([k, v]) => `${k}=${v}`),
    ]),
  );
  const values = {
    memberCount: c.members.length,
    payloadEnc: await sealJson(s, SEAL.payload, payload),
    totalsEnc: await sealJson(s, SEAL.totals, c.totals),
    payloadHash: hash,
    status: 'prepared' as const,
    preparedBy: s.actor.userId,
    preparedAt: new Date(),
  };
  let filingId: string;
  if (existing) {
    await s.tx
      .update(statutoryFilings)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(eq(statutoryFilings.id, existing.id));
    await s.tx
      .update(statutoryFilingFiles)
      .set({ status: 'void' })
      .where(
        and(
          eq(statutoryFilingFiles.filingId, existing.id),
          eq(statutoryFilingFiles.status, 'generated'),
        ),
      );
    filingId = existing.id;
  } else {
    const [row] = await s.tx
      .insert(statutoryFilings)
      .values({
        orgId: s.actor.orgId,
        obligationId: ob.id,
        legalEntityId: ob.legalEntityId,
        kind,
        stateCode: ob.stateCode,
        periodFrom: ob.periodFrom,
        periodTo: monthBounds(ob.periodFrom).to,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
        ...values,
      })
      .returning({ id: statutoryFilings.id });
    filingId = row!.id;
  }
  for (const r of c.runs)
    await s.tx
      .insert(statutoryFilingRuns)
      .values({
        orgId: s.actor.orgId,
        filingId,
        runId: r.runId,
        runKind: r.kind,
        treatment: 'included',
      })
      .onConflictDoNothing();
  await s.audit({
    action: 'statutory.filing.prepared',
    entityType: AUDIT.filing,
    entityId: filingId,
    metadata: {
      kind,
      state: ob.stateCode,
      period: ob.periodFrom,
      members: c.members.length,
      runs: c.runs.length,
      arrears: c.arrears.length,
      due: T(amountDue(kind, c.totals)),
      hash,
    },
  });
  const [row] = await s.tx.select().from(statutoryFilings).where(eq(statutoryFilings.id, filingId));
  return { ok: true, filing: await viewOf(s, ob, row, null) };
}

// ---------------------------------------------------------------------------------------------
// Files

export type GenerateResult =
  | { ok: true; file: FileView }
  | { ok: false; reason: 'not_prepared' }
  | { ok: false; reason: 'problems'; problems: ProblemView[] }
  | { ok: false; reason: 'file_invalid'; problems: FileProblem[] };

const OOXML = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Makes the return file of a prepared filing from the layout in force: reads the full UAN or ESI
 * numbers in one audited call, renders, checks the rendered file against its layout and the filing's
 * totals, and only then stores it (a restricted document). Nothing is stored when the check fails.
 * Needs `statutory.filing.generate`. The layout may be unverified: the file says so on the screen.
 */
export async function generateFile(
  s: ScopedSession,
  input: { obligationId: string; layoutId?: string | undefined },
  deps: Deps = {},
): Promise<GenerateResult> {
  require_(s, 'statutory.filing.generate');
  const ob = await obligationOf(s, input.obligationId);
  const filing = await filingRowOf(s, ob.id);
  if (!filing || filing.status !== 'prepared' || !filing.payloadEnc || !filing.totalsEnc)
    return { ok: false, reason: 'not_prepared' };
  await s.get(filingsResource, filing.id);
  const kind = ob.kind as FilingKind;
  const payload = await unsealJson<StoredPayload>(s, SEAL.payload, filing.payloadEnc);
  const totals = await unsealJson<FilingTotals>(s, SEAL.totals, filing.totalsEnc);
  const layoutRow = await layoutFor(s, {
    filing: kind,
    stateCode: ob.stateCode,
    periodTo: filing.periodTo,
    layoutId: input.layoutId,
  });
  const layout = layoutRow.definition;
  const ids = new Map<string, FileIds>();
  const problems: ProblemView[] = [];
  if (kind === 'pf' || kind === 'esi') {
    const { ids: revealed } = await revealStatutoryIds(s, {
      personIds: payload.members.map((m) => m.personId),
      onDate: filing.periodTo,
      reason: `${kind === 'pf' ? 'PF' : 'ESI'} return file for ${monthLabel(filing.periodFrom)}`,
    });
    for (const id of revealed) ids.set(id.personId, { uan: id.uan, esic: id.esic });
    for (const m of payload.members) {
      const mine = ids.get(m.personId);
      if (kind === 'pf' && !mine?.uan)
        problems.push({
          code: 'NO_UAN',
          blocking: true,
          personId: m.personId,
          name: m.name,
          detail: null,
        });
      if (kind === 'esi' && !mine?.esic)
        problems.push({
          code: 'NO_ESIC',
          blocking: true,
          personId: m.personId,
          name: m.name,
          detail: null,
        });
    }
    if (problems.length > 0) return { ok: false, reason: 'problems', problems };
  }
  const rendered = renderFile({ layout, kind, members: payload.members, ids, totals });
  if (!rendered.ok) return { ok: false, reason: 'file_invalid', problems: rendered.problems };
  const expected = expectedFile(layout, payload.members, totals);
  let bytes: Buffer;
  let issues: FileProblem[];
  if (layout.medium === 'text') {
    bytes = Buffer.from(rendered.file.text ?? '', 'utf8');
    issues = validateText(layout, bytes.toString('utf8'), expected);
  } else {
    bytes = await writeWorkbook(layout, rendered.file);
    const back = await readWorkbook(layout, bytes);
    issues = validateRows(layout, back.rows, expected, {
      header: back.header,
      summary: back.summary,
    });
  }
  if (issues.length > 0) return { ok: false, reason: 'file_invalid', problems: issues };

  const controlHash = sha256(rendered.file.controlText);
  const fileName = FILE_NAMES[layout.kind](filing.periodFrom, ob.stateCode, layout.extension);
  const stored = await storeDocument(
    delegated(s, [FILE_ACCESS.file, 'documents.document.upload', 'documents.sensitive.read']),
    {
      typeKey: DOC_TYPES.file,
      ownerEntityType: AUDIT.filing,
      ownerEntityId: filing.id,
      legalEntityId: filing.legalEntityId,
      title: `${fileName}`,
      fileName,
      mediaType: layout.medium === 'text' ? 'text/plain' : OOXML,
      bytes,
      source: 'generated',
    },
    deps,
  );
  await s.tx
    .update(statutoryFilingFiles)
    .set({ status: 'void' })
    .where(
      and(
        eq(statutoryFilingFiles.filingId, filing.id),
        eq(statutoryFilingFiles.status, 'generated'),
      ),
    );
  const [row] = await s.tx
    .insert(statutoryFilingFiles)
    .values({
      orgId: s.actor.orgId,
      filingId: filing.id,
      layoutId: layoutRow.id,
      layoutSnapshot: layout as unknown as Record<string, unknown>,
      layoutVersion: layoutRow.version,
      documentId: stored.document.id,
      fileName,
      fileSha256: sha256(bytes),
      controlHash,
      memberCount: payload.members.length,
      totalsEnc: await sealJson(s, SEAL.fileTotals, rendered.file.totals),
      madeBy: s.actor.userId!,
    })
    .returning();
  await s.audit({
    action: 'statutory.file.generated',
    entityType: AUDIT.file,
    entityId: row!.id,
    metadata: {
      filingId: filing.id,
      kind,
      state: ob.stateCode,
      period: filing.periodFrom,
      layout: layoutRow.key,
      layoutVersion: layoutRow.version,
      verified: layoutRow.verified,
      members: payload.members.length,
      due: T(amountDue(kind, totals)),
      controlHash,
      sha256: row!.fileSha256,
    },
  });
  const view = await viewOf(s, ob, filing, null);
  return { ok: true, file: view.files.find((f) => f.id === row!.id)! };
}

export class FileCheckError extends Error {
  constructor(readonly problems: FileProblem[]) {
    super(FILING_ERRORS.fileInvalid);
    this.name = 'FileCheckError';
  }
}

/**
 * A short-lived link to a return file. Before the link is issued the stored file is read back and
 * checked against its layout and the filing's totals: a file that fails is never handed out. Needs
 * `statutory.filing.download`; every download is audited here and by the store.
 */
export async function downloadFile(
  s: ScopedSession,
  input: { fileId: string },
  deps: Deps = {},
): Promise<{ url: string; fileName: string }> {
  require_(s, 'statutory.filing.download');
  const [file] = await s.tx
    .select()
    .from(statutoryFilingFiles)
    .where(
      and(eq(statutoryFilingFiles.orgId, s.actor.orgId), eq(statutoryFilingFiles.id, input.fileId)),
    );
  if (!file) throw new NotFoundError();
  const filing = await s.get(filingsResource, file.filingId);
  if (file.status !== 'generated') throw new ConflictError('errors.statutory.fileVoid');
  const access = delegated(s, [
    FILE_ACCESS.file,
    'documents.document.read',
    'documents.sensitive.read',
  ]);
  const layout = (await import('./pure')).layoutSchema.parse(file.layoutSnapshot);
  const payload = await unsealJson<StoredPayload>(s, SEAL.payload, filing.payloadEnc!);
  const totals = await unsealJson<FilingTotals>(s, SEAL.totals, filing.totalsEnc!);
  const expected = expectedFile(layout, payload.members, totals);
  const { bytes } = await readDocument(access, file.documentId, {}, deps);
  let issues: FileProblem[];
  if (sha256(bytes) !== file.fileSha256)
    issues = [{ code: 'TOTAL_MISMATCH', row: null, field: null, personId: null }];
  else if (layout.medium === 'text')
    issues = validateText(layout, bytes.toString('utf8'), expected);
  else {
    const back = await readWorkbook(layout, bytes);
    issues = validateRows(layout, back.rows, expected, {
      header: back.header,
      summary: back.summary,
    });
  }
  if (issues.length > 0) throw new FileCheckError(issues);
  const link = await requestDownload(access, file.documentId, {}, deps);
  await s.audit({
    action: 'statutory.file.downloaded',
    entityType: AUDIT.file,
    entityId: file.id,
    metadata: { filingId: filing.id, controlHash: file.controlHash, members: file.memberCount },
  });
  return { url: link.url, fileName: link.fileName };
}

/** Filings of an entity for the screens' lists. Needs `statutory.filing.read`. */
export async function listFilings(
  s: ScopedSession,
  input: { legalEntityId?: string | undefined } = {},
): Promise<
  {
    obligationId: string;
    kind: string;
    stateCode: string | null;
    periodFrom: string;
    status: string;
    members: number;
  }[]
> {
  require_(s, 'statutory.filing.read');
  const rows = await s.list(filingsResource, {
    where: input.legalEntityId
      ? eq(statutoryFilings.legalEntityId, input.legalEntityId)
      : undefined,
    orderBy: [desc(statutoryFilings.periodFrom)],
    limit: 200,
  });
  return rows.map((r) => ({
    obligationId: r.obligationId,
    kind: r.kind,
    stateCode: r.stateCode,
    periodFrom: r.periodFrom,
    status: r.status,
    members: r.memberCount,
  }));
}

void asc;
void namesOf;
void statutoryChallans;
