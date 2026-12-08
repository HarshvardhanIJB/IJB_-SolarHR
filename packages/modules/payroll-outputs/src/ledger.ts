import { journalExtrasFor } from './journal-extras';
import { and, asc, desc, eq, isNull, lte, or, sql } from '@solarhr/db/orm';
import { payrollLedgerMappings, payrollOutputFiles } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import {
  exportToBuffer,
  type CellValue,
  type ColumnDef,
  type ImportSpec,
} from '@solarhr/core/excel';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { getRun, runsResource } from '@solarhr/module-payroll-run';
import { AUDIT, DOC_TYPES, FILE_ACCESS } from './constants';
import { can, delegated, require_, T } from './context';
import { unitNames } from './names';
import {
  buildJournal,
  keysNeeded,
  monthLabel,
  tallyVoucher,
  type Journal,
  type KeyNeed,
  type LedgerMapping,
} from './pure';
import { loadRegisterPeople, storeOutputFile } from './register';

/*
 * The accounting journal. The mapping from pay line codes to ledger names is effective-dated data:
 * a change is a new row from a date. For a locked run the journal is built from the stored register
 * rows and the mapping in force on the run's pay date; a code without a ledger blocks the export and
 * is listed with a link to the mapping screen. Debits equal credits to the paisa, or nothing is made.
 */

export interface MappingView {
  id: string;
  key: string;
  /** The words for the key when it was mapped, or null. */
  label: string | null;
  ledger: string;
  splitDepartment: boolean;
  splitCostCentre: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
}

const toView = (r: typeof payrollLedgerMappings.$inferSelect): MappingView => ({
  id: r.id,
  key: r.key,
  label: r.label,
  ledger: r.ledgerName,
  splitDepartment: r.splitDepartment,
  splitCostCentre: r.splitCostCentre,
  effectiveFrom: r.effectiveFrom,
  effectiveTo: r.effectiveTo,
});

export async function listMappings(s: ScopedSession): Promise<MappingView[]> {
  if (!can(s, 'payroll.mapping.manage')) require_(s, 'payroll.journal.read');
  const rows = await s.tx
    .select()
    .from(payrollLedgerMappings)
    .where(eq(payrollLedgerMappings.orgId, s.actor.orgId))
    .orderBy(asc(payrollLedgerMappings.key), desc(payrollLedgerMappings.effectiveFrom));
  return rows.map(toView);
}

/** The mapping in force on a date, by key. */
export async function mappingOn(
  s: ScopedSession,
  date: string,
): Promise<Map<string, LedgerMapping>> {
  const rows = await s.tx
    .select()
    .from(payrollLedgerMappings)
    .where(
      and(
        eq(payrollLedgerMappings.orgId, s.actor.orgId),
        lte(payrollLedgerMappings.effectiveFrom, date),
        or(
          isNull(payrollLedgerMappings.effectiveTo),
          sql`${payrollLedgerMappings.effectiveTo} >= ${date}`,
        ),
      ),
    );
  return new Map(
    rows.map((r) => [
      r.key,
      {
        key: r.key,
        ledger: r.ledgerName,
        splitDepartment: r.splitDepartment,
        splitCostCentre: r.splitCostCentre,
      },
    ]),
  );
}

/** Maps a key to a ledger from a date; the row in force is closed the day before. */
export async function saveMapping(
  s: ScopedSession,
  input: {
    key: string;
    label?: string | undefined;
    ledger: string;
    splitDepartment: boolean;
    splitCostCentre: boolean;
    effectiveFrom: string;
  },
): Promise<MappingView[]> {
  require_(s, 'payroll.mapping.manage');
  const ledger = input.ledger.trim();
  if (ledger.length < 2 || ledger.length > 100)
    throw new ValidationError('errors.payrollOutputs.ledgerName');
  if (!/^[\w.:|-]{1,120}$/.test(input.key))
    throw new ValidationError('errors.payrollOutputs.mappingKey');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom))
    throw new ValidationError('errors.core.badDate');
  const rows = await s.tx
    .select()
    .from(payrollLedgerMappings)
    .where(
      and(eq(payrollLedgerMappings.orgId, s.actor.orgId), eq(payrollLedgerMappings.key, input.key)),
    );
  if (rows.some((r) => r.effectiveFrom >= input.effectiveFrom))
    throw new ConflictError('errors.payrollOutputs.mappingLater');
  for (const open of rows.filter(
    (r) => r.effectiveTo === null || r.effectiveTo >= input.effectiveFrom,
  )) {
    const before = new Date(`${input.effectiveFrom}T00:00:00Z`);
    before.setUTCDate(before.getUTCDate() - 1);
    await s.tx
      .update(payrollLedgerMappings)
      .set({ effectiveTo: before.toISOString().slice(0, 10) })
      .where(eq(payrollLedgerMappings.id, open.id));
  }
  const [row] = await s.tx
    .insert(payrollLedgerMappings)
    .values({
      orgId: s.actor.orgId,
      key: input.key,
      label: input.label?.trim().slice(0, 120) || null,
      ledgerName: ledger,
      splitDepartment: input.splitDepartment,
      splitCostCentre: input.splitCostCentre,
      effectiveFrom: input.effectiveFrom,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'payroll.mapping.saved',
    entityType: AUDIT.mapping,
    entityId: row!.id,
    metadata: { key: input.key, from: input.effectiveFrom },
  });
  return listMappings(s);
}

export interface JournalView {
  run: { id: string; periodFrom: string; payDate: string; kind: string; status: string };
  /** Keys with no ledger on the pay date; while any, no journal is made. */
  unmapped: { key: string; label: string; side: 'debit' | 'credit' }[];
  /** Entries another module adds (gratuity provision) left out because their ledger is not mapped. */
  skipped: { key: string; label: string; side: 'debit' | 'credit' }[];
  lines: {
    ledger: string;
    side: 'debit' | 'credit';
    department: string | null;
    costCentre: string | null;
    amount: string;
  }[];
  totals: { debit: string; credit: string; balanced: boolean; netPayable: string } | null;
}

async function build(s: ScopedSession, runId: string) {
  const run = await getRun(s, { runId });
  if (run.status !== 'locked' && run.status !== 'paid')
    throw new ConflictError('errors.payrollOutputs.notLocked');
  const people = await loadRegisterPeople(s, runId);
  if (people.length === 0) throw new ConflictError('errors.payrollOutputs.notReady');
  const mapping = await mappingOn(s, run.payDate);
  const runRow = await s.get(runsResource, runId);
  const extras = await journalExtrasFor(s, {
    id: run.id,
    kind: run.kind,
    legalEntityId: runRow.legalEntityId,
    periodFrom: run.periodFrom,
    payDate: run.payDate,
  });
  const built = buildJournal(people, mapping, extras);
  return { run, people, ...built };
}

export async function getJournal(s: ScopedSession, input: { runId: string }): Promise<JournalView> {
  require_(s, 'payroll.journal.read');
  require_(s, 'payroll.result.read');
  const { run, journal, unmapped, unmappedExtras } = await build(s, input.runId);
  const names = await unitNames(s);
  return {
    skipped: unmappedExtras.map((u) => ({ key: u.key, label: u.label, side: u.side })),
    run: {
      id: run.id,
      periodFrom: run.periodFrom,
      payDate: run.payDate,
      kind: run.kind,
      status: run.status,
    },
    unmapped: unmapped.map((u) => ({ key: u.key, label: u.label, side: u.side })),
    lines: (journal?.lines ?? []).map((l) => ({
      ledger: l.ledger,
      side: l.side,
      department: l.departmentId ? (names.departments.get(l.departmentId) ?? null) : null,
      costCentre: l.costCentreId ? (names.costCentres.get(l.costCentreId) ?? null) : null,
      amount: T(l.amount),
    })),
    totals: journal
      ? {
          debit: T(journal.debit),
          credit: T(journal.credit),
          balanced: journal.balanced,
          netPayable: T(journal.netPayable),
        }
      : null,
  };
}

/** Every key a run needs mapped, with its words (for the mapping screen's "needed by this run" list). */
export async function mappingNeeds(s: ScopedSession, input: { runId: string }): Promise<KeyNeed[]> {
  require_(s, 'payroll.mapping.manage');
  await s.get(runsResource, input.runId);
  return keysNeeded(await loadRegisterPeople(s, input.runId));
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function journalBytes(s: ScopedSession, view: JournalView): Promise<Buffer> {
  const columns: ColumnDef[] = [
    { key: 'ledger', header: 'Ledger', type: 'text', example: '', allowFormulaChars: true },
    { key: 'department', header: 'Department', type: 'text', example: '' },
    { key: 'costCentre', header: 'Cost centre', type: 'text', example: '' },
    { key: 'debit', header: 'Debit', type: 'money', example: 0 },
    { key: 'credit', header: 'Credit', type: 'money', example: 0 },
  ];
  const rows: Record<string, CellValue>[] = view.lines.map((l) => ({
    ledger: l.ledger,
    department: l.department ?? '',
    costCentre: l.costCentre ?? '',
    ...(l.side === 'debit' ? { debit: BigInt(l.amount) } : { credit: BigInt(l.amount) }),
  }));
  rows.push({
    ledger: 'Total',
    debit: BigInt(view.totals!.debit),
    credit: BigInt(view.totals!.credit),
  });
  // Extra lines left out for want of a ledger are named in the file, so it is not read as complete.
  for (const u of view.skipped)
    rows.push({ ledger: `Not included (no ledger mapped): ${u.label} (${u.side})` });
  const spec: ImportSpec = {
    key: 'payroll.journal',
    version: 1,
    title: 'Payroll journal',
    sheetName: 'Journal',
    columns,
    permissions: { import: 'payroll.journal.read', export: 'payroll.journal.read' },
    commit: async () => undefined,
    exportRows: async () => rows,
  };
  return (await exportToBuffer(spec, { s, now: new Date() }, { reveal: true })).bytes;
}

/** The journal as Excel or as a Tally voucher file. Refused (listing what is unmapped) until every code has a ledger. */
export async function exportJournal(
  s: ScopedSession,
  input: { runId: string; format: 'xlsx' | 'tally'; company?: string | undefined },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  require_(s, 'payroll.journal.read');
  require_(s, 'payroll.result.read');
  const { run, journal, unmapped } = await build(s, input.runId);
  if (unmapped.length > 0 || !journal) throw new ConflictError('errors.payrollOutputs.unmapped');
  if (!journal.balanced) throw new ConflictError('errors.payrollOutputs.journalUnbalanced');
  const view = await getJournal(s, { runId: input.runId });
  const runRow = await s.get(runsResource, input.runId);
  const month = run.periodFrom.slice(0, 7);
  const names = await unitNames(s);
  let bytes: Uint8Array;
  let fileName: string;
  let mediaType: string;
  if (input.format === 'xlsx') {
    bytes = await journalBytes(s, view);
    fileName = `journal-${month}${run.kind === 'regular' ? '' : `-${run.kind}`}.xlsx`;
    mediaType = XLSX;
  } else {
    const xml = tallyVoucher({
      journal: journal as Journal,
      company: input.company ?? run.entityName,
      voucherNumber: `PAY/${month}/${run.id.slice(0, 4)}`,
      date: run.payDate,
      narration: `Salary ${monthLabel(run.periodFrom)}${run.kind === 'regular' ? '' : ` (${run.kind.replace('_', '-')})`}${
        view.skipped.length
          ? `; not included (no ledger mapped): ${view.skipped.map((u) => u.label).join(', ')}`
          : ''
      }`,
      costName: (d, c) => {
        const parts = [
          d ? names.departments.get(d) : null,
          c ? names.costCentres.get(c) : null,
        ].filter(Boolean);
        return parts.length ? parts.join(' / ') : null;
      },
    });
    bytes = Buffer.from(xml, 'utf8');
    fileName = `journal-${month}${run.kind === 'regular' ? '' : `-${run.kind}`}.xml`;
    mediaType = 'text/plain';
  }
  const file = await storeOutputFile(
    s,
    {
      runId: input.runId,
      legalEntityId: runRow.legalEntityId,
      kind: input.format === 'xlsx' ? 'journal_xlsx' : 'journal_tally',
      typeKey: DOC_TYPES.journal,
      access: FILE_ACCESS.output,
      title: `Payroll journal ${monthLabel(run.periodFrom)}`,
      fileName,
      mediaType,
      bytes,
      summary: { lines: view.lines.length },
    },
    deps,
  );
  const link = await requestDownload(
    delegated(s, [FILE_ACCESS.output, 'documents.document.read', 'documents.sensitive.read']),
    file.documentId,
    {},
    deps,
  );
  await s.audit({
    action: 'payroll.journal.exported',
    entityType: AUDIT.journal,
    entityId: input.runId,
    metadata: { format: input.format, lines: view.lines.length },
  });
  return { url: link.url, fileName: link.fileName };
}

void NotFoundError;
void payrollOutputFiles;
