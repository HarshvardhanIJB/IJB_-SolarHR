import { and, asc, desc, eq, gte, inArray, lt } from '@solarhr/db/orm';
import {
  people,
  payrollPayslips,
  payrollRegisterRows,
  payrollRunPeople,
  payrollRuns,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getFieldCipher,
  legalEntitiesResource,
  NotFoundError,
  notify,
  ScopedSession,
} from '@solarhr/core';
import {
  readDocument,
  requestDownload,
  storeDocument,
  type DocumentDeps,
} from '@solarhr/core/documents';
import {
  buildDocumentHtml,
  entityImages,
  type LetterEntity,
  type PdfRenderer,
} from '@solarhr/core/templates';
import { getObjectStore, type ObjectStore } from '@solarhr/core/storage';
import {
  loadSummaries,
  listBankAccounts,
  listIdentifiers,
  personCondition,
} from '@solarhr/module-people';
import { runChecks, runPeopleLocked, runsResource } from '@solarhr/module-payroll-run';
import { AUDIT, DOC_TYPES, EVENTS, FILE_ACCESS, SEAL } from './constants';
import {
  can,
  delegated,
  namesOf,
  require_,
  sealJson,
  T,
  unsealJson,
  type OutputDeps,
} from './context';
import { seatsOf, type GatheredRun } from './gather';
import { fullValuesFor } from './document-facts';
import { identifiersPermitted, layoutById, layoutInForce } from './document-layouts';
import { previewPage } from './page';
import { unitNames } from './names';
import { keepAccessForRelease } from './release-access';
import {
  PAYSLIP_LAYOUT_VERSION,
  assemblePayslip,
  carriedOf,
  dayLabel,
  monthLabel,
  defaultLayout,
  headerOf,
  pageOf,
  payslipBody,
  selectEarlier,
  slipFileName,
  slipTitle,
  taxSummaryOf,
  ytdBefore,
  type FullIdentifier,
  type PayslipData,
  type PayslipLayout,
  type PayslipSource,
  type RegisterPerson,
} from './pure';

/*
 * Payslips. One per person per locked run, and a second for held pay the run releases (below), made
 * from the stored lines (never recomputed), sealed as data and rendered as a PDF by the worker. The
 * employee sees their own; payroll sees them per run. Every open and download is audited. A slip is
 * drawn in the company's layout in force for its month (the product's own where none is set), and
 * made again only when that layout has changed.
 */

type SlipRow = typeof payrollPayslips.$inferSelect;

export interface SlipEmployer {
  name: string;
  legalName: string;
  addressLines: string[];
}

export async function employerOf(s: ScopedSession, legalEntityId: string): Promise<SlipEmployer> {
  const entity = await delegated(s, ['core.entity.read']).get(legalEntitiesResource, legalEntityId);
  return {
    name: entity.tradeName || entity.legalName,
    legalName: entity.legalName,
    addressLines: [
      entity.addressLine1,
      entity.addressLine2,
      `${entity.city} ${entity.pincode}`,
    ].filter((l): l is string => Boolean(l)),
  };
}

/*
 * A run gives a person up to two slips. The slip of the run's own period is made at lock, for everyone
 * the run pays for that period (not a row that only releases held pay). The slip of held pay the run
 * releases is made when the run is paid, for every row that pays a release: a row of its own in a
 * supplementary run, or the person's own row in a regular run that also pays their month. It carries
 * the held month's lines and names that month, so every rupee that reaches the bank is on a slip and
 * each amount sits on the slip of the month it was earned in.
 */

/** Whether a person's slip for the run's own period is made at lock (everyone it pays for that period). */
export const slipDueAtLock = (p: Pick<RegisterPerson, 'state' | 'mode'>) =>
  p.state === 'included' && p.mode !== 'release';

/** Whether a person has a release slip due when the run is paid (the row pays held pay, in any mode). */
export const releaseSlipDue = (p: Pick<RegisterPerson, 'state' | 'releasedFromPeriod'>) =>
  p.state === 'included' && p.releasedFromPeriod !== null;

export interface SlipsMade {
  made: number;
  /**
   * People whose release slip could not be made because the held month's register row is not there
   * (the held run's outputs failed, or the row was never written). The caller keeps asking for them.
   */
  waiting: string[];
}

/**
 * Makes the sealed slip rows for the people due now. Idempotent: a slip already made is skipped. A
 * release slip whose held register row is missing is not made, and the person is named in `waiting`;
 * everyone else's slips are still made.
 */
export async function createSlips(
  s: ScopedSession,
  g: GatheredRun,
  options: { release?: boolean } = {},
): Promise<SlipsMade> {
  const { summary } = g;
  const waiting: string[] = [];
  const due = g.people.filter((p) => (options.release ? releaseSlipDue(p) : slipDueAtLock(p)));
  if (due.length === 0) return { made: 0, waiting };
  const made = await s.tx
    .select({
      personId: payrollPayslips.personId,
      releasedFromRunId: payrollPayslips.releasedFromRunId,
    })
    .from(payrollPayslips)
    .where(eq(payrollPayslips.runId, summary.runId));
  // A release slip made before slips carried their held run is the only slip of a release-only row.
  const has = (p: RegisterPerson) =>
    made.some(
      (m) =>
        m.personId === p.personId &&
        (options.release
          ? m.releasedFromRunId !== null || p.mode === 'release'
          : m.releasedFromRunId === null),
    );
  const todo = due.filter((p) => !has(p));
  if (todo.length === 0) return { made: 0, waiting };
  const employer = await employerOf(s, summary.legalEntityId);
  const ids = todo.map((p) => p.personId);
  const summaries = new Map(
    (await loadSummaries(s, await personCondition(s, 'people.profile.basic.read'), { ids })).map(
      (x) => [x.personId, x],
    ),
  );
  const unverified = await unverifiedRules(s, summary.runId);
  // Earlier slips for the year to date. A release slip's year is the held month's own (read below),
  // which may be an earlier tax year than this run's, so for those every earlier slip is read.
  const earlierRows =
    g.taxYearStart || options.release
      ? await s.tx
          .select()
          .from(payrollPayslips)
          .where(
            and(
              inArray(payrollPayslips.personId, ids),
              options.release ? undefined : gte(payrollPayslips.periodFrom, g.taxYearStart!),
              lt(payrollPayslips.lockedAt, new Date(summary.lockedAt)),
            ),
          )
          .orderBy(asc(payrollPayslips.lockedAt))
      : [];
  const [run] = await s.tx.select().from(payrollRuns).where(eq(payrollRuns.id, summary.runId));
  // Each held run is read once, however many of its people are released here.
  const heldRuns = new Map<string, HeldRun>();
  let count = 0;
  for (const person of todo) {
    const who = summaries.get(person.personId);
    const bank = await listBankAccounts(s, person.personId).catch(() => null);
    const idents = await listIdentifiers(s, person.personId).catch(() => null);
    // For a released hold the lines are the held month's, from the register row made then.
    let lines = person.lines;
    let totals = person.totals;
    let kind = summary.kind;
    let releasedFrom: string | null = null;
    let releasedFromRunId: string | null = null;
    let time = person.time;
    // Whether the calculation behind these figures counted pay brought in: as the run stored it,
    // never as the records stand when the slip is made.
    let elsewhere = g.locked.get(person.personId)?.earlierPayElsewhere === true;
    let period = { from: summary.periodFrom, to: summary.periodTo };
    let heldFacts: RegisterPerson['facts'];
    let job: Job = {
      title: who?.title ?? null,
      department: who?.department ?? null,
      grade: who?.grade ?? null,
      location: who?.location ?? null,
    };
    let year: { start: string | null; end: string | null } = { start: g.taxYearStart, end: null };
    if (options.release) {
      const original = await heldRowOf(s, g, person, heldRuns);
      if (!original) {
        waiting.push(person.personId);
        continue;
      }
      year = original.taxYear;
      elsewhere = original.earlierPayElsewhere;
      lines = original.lines;
      totals = original.totals;
      time = original.time;
      releasedFrom = original.periodFrom;
      releasedFromRunId = original.runId;
      period = { from: original.periodFrom, to: original.periodTo };
      kind = 'supplementary';
      heldFacts = original.facts;
      // The job of the held month, not today's: the slip is that month's.
      job = original.job ?? job;
    }
    const earlier = selectEarlier(
      earlierRows
        .filter((r) => r.personId === person.personId)
        .map((r) => ({ periodFrom: r.periodFrom, lockedAt: r.lockedAt.toISOString(), row: r })),
      { taxYearStart: year.start, taxYearEnd: year.end, lockedAt: summary.lockedAt },
    );
    const before = ytdBefore(
      await Promise.all(earlier.map((e) => unsealJson<PayslipData>(s, SEAL.slip, e.row.dataEnc))),
    );
    const sheet = g.sheets.get(person.personId);
    // What the run's outputs read when it was locked: a release slip's are the held month's own.
    const facts = options.release ? heldFacts : person.facts;
    const source: PayslipSource = {
      kind,
      period,
      payDate: summary.payDate,
      employer,
      employee: {
        name: person.name,
        employeeCode: person.employeeCode,
        ...job,
        joined: who?.dateOfJoining ?? who?.startDate ?? null,
        pan: idents?.kinds.pan.current?.masked ?? null,
        uan: idents?.kinds.uan.current?.masked ?? null,
        esic: idents?.kinds.esic.current?.masked ?? null,
      },
      bank: bank?.current ? `${bank.current.bankName} ${bank.current.masked}` : null,
      days: time
        ? { employed: time.employedDays, payable: time.payableDays, lossOfPay: time.lopDays }
        : null,
      lines,
      totals,
      // The run's tax summary is for its own period: a release slip has none, as in a supplementary run.
      tax: !options.release && sheet?.tax ? taxSummaryOf(sheet.tax) : null,
      before,
      unverifiedRules: unverified,
      releasedFrom,
      // What a deduction could not take this month (a release slip repeats no carry-forward).
      carried: options.release
        ? []
        : carriedOf(lines, g.locked.get(person.personId)?.carryForwards ?? []),
      ...(facts
        ? {
            facts: {
              title: facts.honorific,
              presentMilli: facts.presentMilli,
              weeklyOffs: facts.weeklyOffs,
              holidays: facts.holidays,
              arrearMilli: options.release ? null : facts.arrearMilli,
            },
            ...(facts.leave ? { leave: facts.leave } : {}),
          }
        : {}),
      // WP-39: paid after they left: a payment advice, with their last day and no days.
      afterExit: (() => {
        const locked = g.locked.get(person.personId);
        return !options.release && locked?.afterExit && locked.exitDate
          ? { exitDate: locked.exitDate }
          : null;
      })(),
    };
    // Where pay of earlier months was brought in, the slip says its year to date starts here.
    if (year.start) source.earlierPayElsewhere = elsewhere;
    const data = assemblePayslip(source);
    await s.tx.insert(payrollPayslips).values({
      orgId: s.actor.orgId,
      runId: summary.runId,
      personId: person.personId,
      releasedFromRunId,
      userId: who?.userId ?? null,
      legalEntityId: summary.legalEntityId,
      kind,
      periodFrom: period.from,
      periodTo: period.to,
      lockedAt: run!.lockedAt!,
      status: 'queued',
      layoutVersion: PAYSLIP_LAYOUT_VERSION,
      dataEnc: await sealJson(s, SEAL.slip, data),
    });
    count += 1;
  }
  return { made: count, waiting };
}

async function unverifiedRules(s: ScopedSession, runId: string): Promise<string[]> {
  const checks = await runChecks(s, { runId });
  return checks.checks.find((c) => c.key === 'unverified_rules')?.rules ?? [];
}

type StoredTaxYear = { taxYearStart?: string; taxYearEnd?: string } | null | undefined;

type Job = Pick<PayslipData['employee'], 'title' | 'department' | 'grade' | 'location'>;

interface HeldRun {
  periodTo: string;
  /** The seat each person held in the held month: its title, department, grade and location then. */
  jobs: Map<string, Job>;
  /** The held month's tax year by person, as the held run's own calculation stored it (never a typed date). */
  taxYears: Map<string, { start: string | null; end: string | null }>;
  /** Whose held month counted pay brought in from before this product paid them. */
  broughtIn: Set<string>;
}

async function loadHeldRun(s: ScopedSession, runId: string): Promise<HeldRun> {
  const [run] = await s.tx
    .select({ periodFrom: payrollRuns.periodFrom, periodTo: payrollRuns.periodTo })
    .from(payrollRuns)
    .where(eq(payrollRuns.id, runId));
  if (!run) throw new NotFoundError();
  const taxYears: HeldRun['taxYears'] = new Map();
  const broughtIn = new Set<string>();
  for (const p of await runPeopleLocked(s, { runId })) {
    if (p.earlierPayElsewhere) broughtIn.add(p.personId);
    const sheet = p.taxSheet as StoredTaxYear;
    taxYears.set(p.personId, {
      start: sheet?.taxYearStart ?? null,
      end: sheet?.taxYearEnd ?? null,
    });
  }
  const names = await unitNames(s);
  const jobs: HeldRun['jobs'] = new Map();
  for (const [personId, seat] of await seatsOf(s, run))
    jobs.set(personId, {
      title: seat.title,
      department: names.departments.get(seat.departmentId) ?? null,
      grade: names.grades.get(seat.gradeId) ?? null,
      location: seat.locationId ? (names.locations.get(seat.locationId) ?? null) : null,
    });
  return { periodTo: run.periodTo, jobs, taxYears, broughtIn };
}

/** The register row made when the held month was locked (the lines of the pay being released). */
async function heldRowOf(
  s: ScopedSession,
  g: GatheredRun,
  person: RegisterPerson,
  heldRuns: Map<string, HeldRun>,
) {
  const locked = g.locked.get(person.personId);
  const from = locked?.releasedFrom;
  if (!from) return null;
  const [row] = await s.tx
    .select()
    .from(payrollRegisterRows)
    .where(
      and(
        eq(payrollRegisterRows.runId, from.runId),
        eq(payrollRegisterRows.personId, person.personId),
      ),
    );
  if (!row) return null;
  const body = await unsealJson<Pick<RegisterPerson, 'lines' | 'totals' | 'time' | 'facts'>>(
    s,
    SEAL.row,
    row.rowEnc,
  );
  let held = heldRuns.get(from.runId);
  if (!held) {
    held = await loadHeldRun(s, from.runId);
    heldRuns.set(from.runId, held);
  }
  return {
    ...body,
    job: held.jobs.get(person.personId) ?? null,
    taxYear: held.taxYears.get(person.personId) ?? { start: null, end: null },
    earlierPayElsewhere: held.broughtIn.has(person.personId),
    runId: from.runId,
    periodFrom: from.periodFrom,
    periodTo: held.periodTo,
  };
}

// ---------------------------------------------------------------------------------------------
// Rendering (worker)

/** The legal entity's letterhead, as core's letters draw it. */
export async function letterheadOf(
  s: ScopedSession,
  legalEntityId: string,
  store: ObjectStore,
): Promise<{ letter: LetterEntity; logo: string | null; letterhead: string | null; name: string }> {
  const entity = await delegated(s, ['core.entity.read']).get(legalEntitiesResource, legalEntityId);
  const images = await entityImages(entity, store);
  return {
    letter: {
      legalName: entity.legalName,
      tradeName: entity.tradeName,
      cin: entity.cin,
      addressLines: [
        entity.addressLine1,
        entity.addressLine2,
        `${entity.city} ${entity.pincode}`,
      ].filter((l): l is string => Boolean(l)),
    },
    ...images,
    name: entity.tradeName || entity.legalName,
  };
}

/** Renders every queued slip (and those queued for a new layout) to PDF and tells the person. */
export async function renderQueuedSlips(
  s: ScopedSession,
  deps: OutputDeps & { renderer: PdfRenderer },
  limit = 50,
): Promise<{ rendered: number; failed: number }> {
  const store = deps.store ?? getObjectStore();
  const rows = await s.tx
    .select()
    .from(payrollPayslips)
    .where(eq(payrollPayslips.status, 'queued'))
    .orderBy(asc(payrollPayslips.createdAt))
    .limit(limit);
  let rendered = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await s.tx.transaction(async (inner) => {
        const session = new ScopedSession(inner, s.actor, getFieldCipher());
        await renderOne(session, row, { ...deps, store });
      });
      rendered += 1;
    } catch (error) {
      if (process.env.PAYROLL_OUTPUTS_DEBUG) console.error(error);
      failed += 1;
      await s.tx
        .update(payrollPayslips)
        .set({ status: 'failed', errorCode: 'RENDER_FAILED' })
        .where(eq(payrollPayslips.id, row.id));
    }
  }
  return { rendered, failed };
}

async function renderOne(
  s: ScopedSession,
  row: SlipRow,
  deps: OutputDeps & { renderer: PdfRenderer; store: ObjectStore },
): Promise<void> {
  const data = await unsealJson<PayslipData>(s, SEAL.slip, row.dataEnc);
  const head = await letterheadOf(s, row.legalEntityId, deps.store);
  const { id: layoutId, layout } = await layoutInForce(
    s,
    'payslip',
    row.legalEntityId,
    row.periodTo,
  );
  const title = slipTitle(data, layout);
  const html = buildDocumentHtml({
    title,
    // The stored copy is always masked; a full copy is drawn on request and kept nowhere.
    bodyHtml: payslipBody(data, layout),
    frame: layout.frame,
    ...pageOf(layout),
    entity: head.letter,
    logoDataUri: head.logo,
    letterheadDataUri: head.letterhead,
    letterNumber: null,
    issueDateText: null,
    fontCss: deps.renderer.fontCss,
  });
  const pdf = await deps.renderer.render({
    html,
    footerLeft: `${head.name} · ${title}`,
    ...pageOf(layout),
    ...headerOf(layout),
  });
  const stored = await storeDocument(
    delegated(s, [FILE_ACCESS.payslip, 'documents.document.upload', 'documents.sensitive.read']),
    {
      typeKey: DOC_TYPES.payslip,
      documentId: row.documentId ?? undefined,
      ownerEntityType: AUDIT.payslip,
      ownerEntityId: row.id,
      subjectUserId: row.userId,
      legalEntityId: row.legalEntityId,
      title,
      fileName: slipFileName(data),
      mediaType: 'application/pdf',
      bytes: pdf,
      source: 'generated',
    },
    deps,
  );
  const firstTime = row.readyAt === null;
  await s.tx
    .update(payrollPayslips)
    .set({
      status: 'ready',
      documentId: stored.document.id,
      layoutVersion: PAYSLIP_LAYOUT_VERSION,
      documentLayoutId: layoutId,
      errorCode: null,
      readyAt: row.readyAt ?? new Date(),
    })
    .where(eq(payrollPayslips.id, row.id));
  await s.audit({
    action: firstTime ? 'payroll.payslip.generated' : 'payroll.payslip.regenerated',
    entityType: AUDIT.payslip,
    entityId: row.id,
    metadata: { runId: row.runId, layout: PAYSLIP_LAYOUT_VERSION, documentLayoutId: layoutId },
  });
  if (firstTime && row.userId && row.notifiedAt === null) {
    // Released held pay of someone who has left: their sign-in is open long enough to read it.
    const opened =
      row.releasedFromRunId === null
        ? null
        : await keepAccessForRelease(s, { personId: row.personId, runId: row.runId });
    const link = { path: '/staff/me/payslips' };
    if (opened)
      await notify(s, {
        event: EVENTS.heldReady,
        recipients: [opened.userId],
        vars: { until: dayLabel(opened.until) },
        link,
        emailTo: new Map([[opened.userId, opened.email]]),
      });
    else
      await notify(s, {
        event: data.afterExit ? EVENTS.adviceReady : EVENTS.slipReady,
        recipients: [row.userId],
        vars: { month: monthLabel(data.period.from) },
        link,
      });
    await s.tx
      .update(payrollPayslips)
      .set({ notifiedAt: new Date() })
      .where(eq(payrollPayslips.id, row.id));
  }
}

/** The identifiers the layout prints in full and actually shows somewhere on the slip. */
export function printedInFull(layout: PayslipLayout): FullIdentifier[] {
  const sources = new Set(layout.header.flat().map((f) => f.source));
  return layout.fullIdentifiers.filter((id) =>
    id === 'bank' ? sources.has('bankAccount') || layout.sections.bank : sources.has(id),
  );
}

/** Said on a full copy: its figures are the stored ones, its letterhead is today's. */
const TODAYS_LETTERHEAD =
  // eslint-disable-next-line solarhr-design/no-raw-design-values -- printed paper has no theme.
  '<p style="font-size:8pt;color:#6E6E73;margin:8px 0 0">Printed now: the logo and company address shown are today’s.</p>';

/** The reveals a person's own session is given for the full copy of their own paper. */
export const OWN_REVEAL = [
  'people.profile.read',
  'people.identifier.read',
  'people.bank.read',
  'sensitive.pan.reveal',
  'sensitive.uan.reveal',
  'sensitive.esic.reveal',
  'sensitive.bank_account.reveal',
];

const revealPermissionOf = (id: FullIdentifier) =>
  `sensitive.${id === 'bank' ? 'bank_account' : id}.reveal`;

/** The layout a slip is shown in: the one its stored file was drawn with, else the one in force. */
async function layoutDrawnWith(
  s: ScopedSession,
  row: SlipRow,
): Promise<{ id: string | null; layout: PayslipLayout }> {
  if (!row.documentId) return layoutInForce(s, 'payslip', row.legalEntityId, row.periodTo);
  const id = row.documentLayoutId;
  return { id, layout: id ? await layoutById(s, 'payslip', id) : defaultLayout('payslip') };
}

/**
 * The paper of a full copy: the one the stored file was drawn as (same fields, order, labels and
 * totals), printing in full what is permitted today, which is not tied to the slip's month.
 */
async function fullCopyPaper(s: ScopedSession, row: SlipRow) {
  const drawn = await layoutDrawnWith(s, row);
  const fullIdentifiers = await identifiersPermitted(s, 'payslip', row.legalEntityId);
  const layout: PayslipLayout = { ...drawn.layout, fullIdentifiers };
  return { id: drawn.id, layout, wanted: printedInFull(layout) };
}

/** Whether to offer the full copy: something prints in full and this reader may see it. */
async function mayDrawInFull(s: ScopedSession, row: SlipRow): Promise<boolean> {
  const { wanted } = await fullCopyPaper(s, row);
  if (wanted.length === 0) return false;
  return (await ownSlip(s, row)) || wanted.every((id) => can(s, revealPermissionOf(id)));
}

/**
 * The payslip with the identifiers its layout prints in full, drawn now and stored nowhere. For the
 * person's own slip, or for a payroll reader who may open it and holds the right to reveal every one
 * of those identifiers; without it the stored copy, masked, is all there is. Each copy is audited,
 * and so is each value revealed.
 */
export async function fullPayslip(
  s: ScopedSession,
  input: { slipId: string },
  deps: { store?: ObjectStore } = {},
): Promise<{ html: string; title: string }> {
  const row = await openable(s, input.slipId);
  if (row.status !== 'ready') throw new ConflictError('errors.payrollOutputs.notReady');
  const { id: layoutId, layout, wanted } = await fullCopyPaper(s, row);
  if (wanted.length === 0) throw new ConflictError('errors.payrollOutputs.nothingInFull');
  const data = await unsealJson<PayslipData>(s, SEAL.slip, row.dataEnc);
  const own = await ownSlip(s, row);
  // Anyone but the person themself holds the right to reveal every number the paper prints in
  // full, whether or not one is on file.
  if (!own) for (const id of wanted) require_(s, revealPermissionOf(id));
  const full = await fullValuesFor(
    own ? delegated(s, OWN_REVEAL) : s,
    row.personId,
    wanted,
    {
      pan: data.employee.pan,
      uan: data.employee.uan,
      esic: data.employee.esic,
      bank: data.bank,
    },
    'Full copy of a payslip, as the approved layout allows',
  );
  const head = await letterheadOf(s, row.legalEntityId, deps.store ?? getObjectStore());
  const title = slipTitle(data, layout);
  const html = previewPage(
    buildDocumentHtml({
      title,
      bodyHtml: payslipBody(data, layout, full) + TODAYS_LETTERHEAD,
      frame: layout.frame,
      ...pageOf(layout),
      entity: head.letter,
      logoDataUri: head.logo,
      letterheadDataUri: head.letterhead,
      fontCss: '',
    }),
    layout,
  );
  await s.audit({
    action: 'payroll.payslip.downloaded_in_full',
    entityType: AUDIT.payslip,
    entityId: row.id,
    metadata: {
      runId: row.runId,
      // Who opened it is the entry's actor; this is whose it is.
      personId: row.personId,
      own,
      identifiers: Object.keys(full).sort(),
      documentLayoutId: layoutId,
    },
  });
  return { html, title };
}

/**
 * The slip in the company layout its stored file was drawn with (the one in force where no file is
 * made yet), so nobody sees one payslip on screen and gets another on paper. Identifiers masked.
 */
async function companyPage(
  s: ScopedSession,
  row: SlipRow,
  data: PayslipData,
  store?: ObjectStore,
): Promise<string | null> {
  const { id, layout } = await layoutDrawnWith(s, row);
  if (!id) return null;
  const head = await letterheadOf(s, row.legalEntityId, store ?? getObjectStore());
  return previewPage(
    buildDocumentHtml({
      title: slipTitle(data, layout),
      bodyHtml: payslipBody(data, layout),
      frame: layout.frame,
      ...pageOf(layout),
      entity: head.letter,
      logoDataUri: head.logo,
      letterheadDataUri: head.letterhead,
      fontCss: '',
    }),
    layout,
  );
}

/** Whether a slip's file was drawn with the code and the company layout that apply to it now. */
async function layoutIsCurrent(s: ScopedSession, row: SlipRow): Promise<boolean> {
  if (row.layoutVersion !== PAYSLIP_LAYOUT_VERSION) return false;
  // Not drawn yet: it will be drawn with what applies then.
  if (row.documentId === null) return true;
  const { id } = await layoutInForce(s, 'payslip', row.legalEntityId, row.periodTo);
  return id === row.documentLayoutId;
}

// ---------------------------------------------------------------------------------------------
// Reading

export interface SlipLineView {
  key: string;
  label: string;
  section: string;
  amount: string;
  ytd: string;
  forPeriod: string | null;
}
export interface PayslipView {
  id: string;
  runId: string;
  status: SlipRow['status'];
  kind: PayslipData['kind'];
  period: { from: string; to: string };
  payDate: string;
  employer: PayslipData['employer'];
  employee: PayslipData['employee'];
  bank: string | null;
  days: PayslipData['days'];
  earnings: SlipLineView[];
  deductions: SlipLineView[];
  employerLines: SlipLineView[];
  totals: Record<keyof PayslipData['totals'], string>;
  netInWords: string;
  tax: {
    regime: string;
    taxYear: string;
    taxableIncome: string | null;
    taxForYear: string;
    deductedSoFar: string | null;
    thisPeriod: string;
  } | null;
  earlierPayElsewhere: boolean;
  unverifiedRules: string[];
  releasedFrom: string | null;
  /** WP-39: a payment advice for someone paid after they left (their last day). */
  afterExit: { exitDate: string } | null;
  layoutCurrent: boolean;
  hasFile: boolean;
  /** A copy with identifiers in full can be drawn for this reader. */
  fullCopy: boolean;
  /**
   * The slip as a page, where a company layout draws it: the screen shows and prints this. Null
   * where the product's own layout applies, which the screen draws itself.
   */
  paper: string | null;
  /** Deductions only partly taken this month, with what waits and why. */
  carried: { label: string; taken: string; carried: string; reason: string }[];
}

const lineView = (l: PayslipData['earnings'][number]): SlipLineView => ({
  key: l.key,
  label: l.label,
  section: l.section,
  amount: T(l.amount),
  ytd: T(l.ytd),
  forPeriod: l.forPeriod,
});

function toView(
  row: SlipRow,
  d: PayslipData,
  layoutCurrent: boolean,
  fullCopy: boolean,
  paper: string | null,
): PayslipView {
  return {
    id: row.id,
    runId: row.runId,
    status: row.status as SlipRow['status'],
    kind: d.kind,
    period: d.period,
    payDate: d.payDate,
    employer: d.employer,
    employee: d.employee,
    bank: d.bank,
    days: d.days,
    earnings: d.earnings.map(lineView),
    deductions: d.deductions.map(lineView),
    employerLines: d.employerLines.map(lineView),
    totals: Object.fromEntries(
      Object.entries(d.totals).map(([k, v]) => [k, T(v as bigint)]),
    ) as PayslipView['totals'],
    netInWords: d.netInWords,
    tax: d.tax
      ? {
          regime: d.tax.regime,
          taxYear: d.tax.taxYear,
          taxableIncome: d.tax.taxableIncome === null ? null : T(d.tax.taxableIncome),
          taxForYear: T(d.tax.taxForYear),
          deductedSoFar: d.tax.deductedSoFar === null ? null : T(d.tax.deductedSoFar),
          thisPeriod: T(d.tax.thisPeriod),
        }
      : null,
    unverifiedRules: d.unverifiedRules,
    releasedFrom: d.releasedFrom,
    earlierPayElsewhere: d.earlierPayElsewhere ?? false,
    afterExit: d.afterExit ?? null,
    carried: (d.carried ?? []).map((c) => ({
      label: c.label,
      taken: T(c.taken),
      carried: T(c.carried),
      reason: c.reason,
    })),
    layoutCurrent,
    hasFile: row.documentId !== null,
    fullCopy,
    paper,
  };
}

/** The slip the caller may open: their own, or any in a run they may read. Anything else is "not found". */
/**
 * The people the signed-in login is linked to now. A person's sign-in can change (a rehire with a new
 * one, WP-39 review): their slips follow the person, and only the sign-in the person's record names
 * now opens them. The sign-in stored on a slip when it was made no longer counts (a login unlinked
 * from the person, or linked to someone else, sees none of them).
 */
async function myPeople(s: ScopedSession): Promise<string[]> {
  if (!s.actor.userId) return [];
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  return rows.map((r) => r.id);
}

/** The slip is the signed-in person's own: its person's record names this sign-in now. */
async function ownSlip(s: ScopedSession, row: SlipRow): Promise<boolean> {
  if (!can(s, 'payroll.payslip.own') || !s.actor.userId) return false;
  return (await myPeople(s)).includes(row.personId);
}

async function openable(s: ScopedSession, slipId: string): Promise<SlipRow> {
  const [row] = await s.tx
    .select()
    .from(payrollPayslips)
    .where(and(eq(payrollPayslips.orgId, s.actor.orgId), eq(payrollPayslips.id, slipId)));
  if (!row) throw new NotFoundError();
  if (await ownSlip(s, row)) return row;
  if (
    can(s, 'payroll.payslip.read') &&
    can(s, 'payroll.run.read') &&
    can(s, 'payroll.result.read')
  ) {
    await s.get(runsResource, row.runId); // the run's scope (entity) applies; out of scope is "not found"
    return row;
  }
  throw new NotFoundError();
}

/** Opens a payslip (audited). */
export async function openPayslip(
  s: ScopedSession,
  input: { slipId: string },
  deps: { store?: ObjectStore } = {},
): Promise<PayslipView> {
  const row = await openable(s, input.slipId);
  const data = await unsealJson<PayslipData>(s, SEAL.slip, row.dataEnc);
  await s.audit({
    action: 'payroll.payslip.opened',
    entityType: AUDIT.payslip,
    entityId: row.id,
    metadata: { runId: row.runId, own: await ownSlip(s, row) },
  });
  return toView(
    row,
    data,
    await layoutIsCurrent(s, row),
    await mayDrawInFull(s, row),
    await companyPage(s, row, data, deps.store),
  );
}

/** A short-lived signed link to the PDF (audited here and by the document store). */
export async function downloadPayslip(
  s: ScopedSession,
  input: { slipId: string },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const row = await openable(s, input.slipId);
  if (!row.documentId || row.status !== 'ready')
    throw new ConflictError('errors.payrollOutputs.notReady');
  const link = await requestDownload(
    delegated(s, [FILE_ACCESS.payslip, 'documents.document.read', 'documents.sensitive.read']),
    row.documentId,
    {},
    deps,
  );
  await s.audit({
    action: 'payroll.payslip.downloaded',
    entityType: AUDIT.payslip,
    entityId: row.id,
    metadata: { runId: row.runId, own: await ownSlip(s, row) },
  });
  return { url: link.url, fileName: link.fileName };
}

/** The PDF's bytes, for the web app's print route and tests (same checks and audit as a download). */
export async function readPayslipFile(
  s: ScopedSession,
  input: { slipId: string },
  deps: DocumentDeps = {},
): Promise<Buffer> {
  const row = await openable(s, input.slipId);
  if (!row.documentId || row.status !== 'ready')
    throw new ConflictError('errors.payrollOutputs.notReady');
  const file = await readDocument(
    delegated(s, [FILE_ACCESS.payslip, 'documents.document.read', 'documents.sensitive.read']),
    row.documentId,
    {},
    deps,
  );
  await s.audit({
    action: 'payroll.payslip.downloaded',
    entityType: AUDIT.payslip,
    entityId: row.id,
    metadata: { runId: row.runId, own: await ownSlip(s, row) },
  });
  return file.bytes;
}

export interface MyPayslip {
  id: string;
  /** First day of the month the slip is for (YYYY-MM-DD). */
  month: string;
  kind: PayslipData['kind'];
  /** WP-39: a payment advice (paid after the person left), not a payslip. */
  afterExit: boolean;
  /** Net pay, paise as text. */
  net: string;
  payDate: string;
  /** Where to open it. */
  link: string;
}

/**
 * The signed-in person's own payslips, newest month first: month, net and a link. For the home screen
 * and the payslips list. Needs `payroll.payslip.own`; never another person's.
 */
export async function myPayslips(
  s: ScopedSession,
  input: { limit?: number } = {},
): Promise<MyPayslip[]> {
  require_(s, 'payroll.payslip.own');
  if (!s.actor.userId) return [];
  const mine = await myPeople(s);
  if (mine.length === 0) return [];
  const rows = await s.tx
    .select()
    .from(payrollPayslips)
    .where(
      and(
        eq(payrollPayslips.orgId, s.actor.orgId),
        inArray(payrollPayslips.personId, mine),
        eq(payrollPayslips.status, 'ready'),
      ),
    )
    .orderBy(desc(payrollPayslips.periodFrom), desc(payrollPayslips.lockedAt))
    .limit(input.limit ?? 60);
  const out: MyPayslip[] = [];
  for (const row of rows) {
    const data = await unsealJson<PayslipData>(s, SEAL.slip, row.dataEnc);
    out.push({
      id: row.id,
      month: row.periodFrom,
      kind: data.kind,
      afterExit: !!data.afterExit,
      net: T(data.totals.net),
      payDate: data.payDate,
      link: `/staff/me/payslips/${row.id}`,
    });
  }
  return out;
}

export interface LatestPayslip {
  id: string;
  /** First day of the month the slip is for. */
  month: string;
  kind: PayslipData['kind'];
  /** WP-39: a payment advice (paid after the person left), not a payslip. */
  afterExit: boolean;
  payDate: string;
  link: string;
}

/**
 * The signed-in person's latest ready payslip, for the home: month, pay date and a link, never the
 * amount (the home is glanced at in the open; the amount is read on the slip, where the open is logged).
 * Null when there is none, or when the person has no right to payslips.
 */
export async function myLatestPayslip(s: ScopedSession): Promise<LatestPayslip | null> {
  const [first] = await myPayslips(s, { limit: 1 }).catch((error) => {
    if (error instanceof AccessDeniedError) return [];
    throw error;
  });
  return first
    ? {
        id: first.id,
        month: first.month,
        kind: first.kind,
        afterExit: first.afterExit,
        payDate: first.payDate,
        link: first.link,
      }
    : null;
}

export interface RunSlipRow {
  id: string;
  personId: string;
  personName: string;
  kind: string;
  /** First day of the month the slip is for (the held month for a release slip). */
  periodFrom: string;
  /** A slip of held pay this run released (beside the person's own slip, when they have one). */
  heldPay: boolean;
  /** WP-39: the run's own slip of someone it pays after they left: a payment advice. */
  afterExit: boolean;
  status: SlipRow['status'];
  layoutCurrent: boolean;
  readyAt: string | null;
}

/** The slips of a run, by person: state only, no figure. Needs `payroll.payslip.read`. */
export async function listRunPayslips(
  s: ScopedSession,
  input: { runId: string },
): Promise<RunSlipRow[]> {
  require_(s, 'payroll.payslip.read');
  require_(s, 'payroll.run.read');
  await s.get(runsResource, input.runId);
  const rows = await s.tx
    .select()
    .from(payrollPayslips)
    .where(and(eq(payrollPayslips.orgId, s.actor.orgId), eq(payrollPayslips.runId, input.runId)));
  const names = await namesOf(
    s,
    rows.map((r) => r.personId),
  );
  // Who the run pays after they left: from the run's rows (no slip is opened for it).
  const paidAfterExit = new Set(
    (
      await s.tx
        .select({ personId: payrollRunPeople.personId })
        .from(payrollRunPeople)
        .where(
          and(
            eq(payrollRunPeople.orgId, s.actor.orgId),
            eq(payrollRunPeople.runId, input.runId),
            eq(payrollRunPeople.afterExit, true),
          ),
        )
    ).map((r) => r.personId),
  );
  const current = new Map<string, boolean>();
  for (const r of rows) current.set(r.id, await layoutIsCurrent(s, r));
  return rows
    .map((r) => ({
      id: r.id,
      personId: r.personId,
      personName: names.get(r.personId) ?? '',
      kind: r.kind,
      periodFrom: r.periodFrom,
      heldPay: r.releasedFromRunId !== null,
      afterExit: r.releasedFromRunId === null && paidAfterExit.has(r.personId),
      status: r.status as SlipRow['status'],
      layoutCurrent: current.get(r.id) ?? true,
      readyAt: r.readyAt?.toISOString() ?? null,
    }))
    .sort(slipOrder);
}

/** By person, and a person's own slip before the slip of their released held pay. */
const slipOrder = (a: RunSlipRow, b: RunSlipRow) =>
  a.personName.localeCompare(b.personName) || Number(a.heldPay) - Number(b.heldPay);

/** Makes a slip again with the current layout; refused when the layout is the one it was made with. The figures are never touched. */
export async function regeneratePayslip(
  s: ScopedSession,
  input: { slipId: string },
): Promise<void> {
  require_(s, 'payroll.payslip.regenerate');
  const row = await openable(s, input.slipId);
  if (await layoutIsCurrent(s, row))
    throw new ConflictError('errors.payrollOutputs.layoutUnchanged');
  await s.tx
    .update(payrollPayslips)
    .set({ status: 'queued' })
    .where(eq(payrollPayslips.id, row.id));
  await s.audit({
    action: 'payroll.payslip.regenerate_requested',
    entityType: AUDIT.payslip,
    entityId: row.id,
    metadata: { runId: row.runId },
  });
}
