import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  legalEntityBankAccounts,
  orgs,
  payrollBankFiles,
  payrollHolds,
  payrollLedgerMappings,
  payrollOutputFiles,
  payrollPaymentEvents,
  payrollPayments,
  payrollRuns,
} from '@solarhr/db';
import {
  businessDate,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import {
  exportToBuffer,
  type CellValue,
  type ColumnDef,
  type ImportSpec,
} from '@solarhr/core/excel';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { getRun, runsResource } from '@solarhr/module-payroll-run';
import { AUDIT, DOC_TYPES, FILE_ACCESS, SEAL } from './constants';
import { can, delegated, namesOfUsers, require_, T, unsealJson } from './context';
import { journalExtrasFor } from './journal-extras';
import { journalSettings, type SettlementPosting } from './journal-settings';
import { unitNames, type UnitNames } from './names';
import {
  bankKey,
  buildJournal,
  buildPayments,
  carriesSettlement,
  settlementStanding,
  imbalanceOf,
  journalCsv,
  keysNeeded,
  monthLabel,
  NET_PAYABLE_KEY,
  readJournalCsv,
  readTallyVouchers,
  tallyVouchers,
  type CostName,
  type Journal,
  type JournalLine,
  type KeyNeed,
  type LedgerMapping,
  type PaidAmount,
  type TallyInput,
} from './pure';
import { loadRegisterPeople, storeOutputFile } from './register';

/*
 * The accounting journal. The mapping from pay line codes to ledger names is effective-dated data:
 * a change is a new row from a date. For a locked run the journal is built from the stored register
 * rows and the mapping in force on the run's pay date; a code without a ledger blocks the export and
 * is listed with a link to the mapping screen. Debits equal credits to the paisa, or nothing is made.
 *
 * WP-63a: the same vouchers as CSV; the payments recorded as paid as payment vouchers; a final
 * settlement as its own voucher when the company chooses that; and every file made is listed with
 * who made it, when and its SHA-256. The same run, mappings and names give the same bytes. A
 * payment goes into one payment file only, and whose pay a settlement voucher holds is read from
 * the locked run, so nothing is booked twice by exporting again.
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

export interface JournalLineView {
  ledger: string;
  side: 'debit' | 'credit';
  department: string | null;
  costCentre: string | null;
  site: string | null;
  amount: string;
}

export interface JournalView {
  run: { id: string; periodFrom: string; payDate: string; kind: string; status: string };
  /** Keys with no ledger on the pay date; while any, no journal is made. */
  unmapped: { key: string; label: string; side: 'debit' | 'credit' }[];
  /** Entries another module adds (gratuity provision) left out because their ledger is not mapped. */
  skipped: { key: string; label: string; side: 'debit' | 'credit' }[];
  lines: JournalLineView[];
  totals: {
    debit: string;
    credit: string;
    balanced: boolean;
    /** Debit less credit; a journal is refused unless this is nothing. */
    difference: string;
    netPayable: string;
  } | null;
  /** How this run posts its final settlements, and those it posts on their own. */
  posting: SettlementPosting;
  settlements: {
    personId: string;
    employeeCode: string;
    name: string;
    paid: boolean;
    /** No payment of the run is theirs: paid only as the run is recorded. */
    restsOnRun: boolean;
    /** The later run that paid their held settlement, in words; null otherwise. */
    paidIn: string | null;
    /** A voucher file has been made: until then their pay is in no journal. */
    made: boolean;
  }[];
}

/** File kinds of a run's journal files, by what they post. */
const JOURNAL_KINDS = [
  'journal_xlsx',
  'journal_tally',
  'journal_csv',
  'settlement_tally',
  'settlement_csv',
] as const;
const HISTORY_KINDS = [...JOURNAL_KINDS, 'payment_tally', 'payment_csv'] as const;
export type JournalFileKind = (typeof HISTORY_KINDS)[number];

/**
 * A run keeps the posting its first journal file used, so a later change of the company's setting
 * can never post a settlement twice. Files made before the setting existed posted with the run.
 */
async function postingOf(s: ScopedSession, runId: string): Promise<SettlementPosting> {
  const [first] = await s.tx
    .select({ summary: payrollOutputFiles.summary })
    .from(payrollOutputFiles)
    .where(
      and(
        eq(payrollOutputFiles.orgId, s.actor.orgId),
        eq(payrollOutputFiles.runId, runId),
        inArray(payrollOutputFiles.kind, [...JOURNAL_KINDS]),
      ),
    )
    .orderBy(asc(payrollOutputFiles.createdAt), asc(payrollOutputFiles.id))
    .limit(1);
  if (first) return first.summary.posting === 'separate' ? 'separate' : 'with_run';
  return (await journalSettings(s)).settlementPosting;
}

async function loadRun(s: ScopedSession, runId: string) {
  const run = await getRun(s, { runId });
  if (run.status !== 'locked' && run.status !== 'paid')
    throw new ConflictError('errors.payrollOutputs.notLocked');
  const people = await loadRegisterPeople(s, runId);
  if (people.length === 0) throw new ConflictError('errors.payrollOutputs.notReady');
  const runRow = await s.get(runsResource, runId);
  return { run, runRow, people };
}

async function build(s: ScopedSession, runId: string) {
  const { run, runRow, people } = await loadRun(s, runId);
  const mapping = await mappingOn(s, run.payDate);
  const { costBasis } = await journalSettings(s);
  const posting = await postingOf(s, runId);
  const separate = posting === 'separate' ? people.filter(carriesSettlement) : [];
  const apart = new Set(separate.map((p) => p.personId));
  const extras = await journalExtrasFor(s, {
    id: run.id,
    kind: run.kind,
    legalEntityId: runRow.legalEntityId,
    periodFrom: run.periodFrom,
    payDate: run.payDate,
  });
  const built = buildJournal(
    people.filter((p) => !apart.has(p.personId)),
    mapping,
    extras,
    costBasis,
  );
  return { run, runRow, people, mapping, costBasis, posting, separate, ...built };
}

interface SettlementPaid {
  /** Their own payment, or nothing but the paying run being recorded as paid. */
  rests: 'payment' | 'run';
  /** The later run that released their held pay; null when this run paid it. */
  release: { periodFrom: string; kind: string } | null;
  /** The day the money left and the payment's reference, where the paying record has them. */
  date: string | null;
  reference: string | null;
}

/**
 * Whose settlement is paid, and on what that rests (pure/journal.ts: settlementStanding). Held pay
 * is followed to the run that released it: it is paid there, by that run's payment, or not at all.
 */
async function settlementPaid(
  s: ScopedSession,
  run: { id: string; status: string },
  people: readonly { personId: string; state: string; payNet: bigint; heldNet: bigint }[],
): Promise<Map<string, SettlementPaid>> {
  if (people.length === 0) return new Map();
  const held = people.filter((p) => p.state === 'held').map((p) => p.personId);
  const releases =
    held.length === 0
      ? []
      : await s.tx
          .select({
            personId: payrollHolds.personId,
            id: payrollRuns.id,
            status: payrollRuns.status,
            periodFrom: payrollRuns.periodFrom,
            kind: payrollRuns.kind,
            paidOn: payrollRuns.paidOn,
          })
          .from(payrollHolds)
          .innerJoin(payrollRuns, eq(payrollRuns.id, payrollHolds.releasedInRunId))
          .where(
            and(
              eq(payrollHolds.orgId, s.actor.orgId),
              eq(payrollHolds.runId, run.id),
              eq(payrollHolds.status, 'released'),
              inArray(payrollHolds.personId, held),
            ),
          );
  const paymentsIn = async (runId: string) =>
    s.tx
      .select({
        personId: payrollPayments.personId,
        status: payrollPayments.status,
        date: payrollPayments.statusDate,
        reference: payrollPayments.reference,
      })
      .from(payrollPayments)
      .where(and(eq(payrollPayments.orgId, s.actor.orgId), eq(payrollPayments.runId, runId)))
      .orderBy(asc(payrollPayments.attempt));
  const read = new Map<string, Awaited<ReturnType<typeof paymentsIn>>>();
  const paid = new Map<string, SettlementPaid>();
  for (const person of people) {
    const release = releases.find((r) => r.personId === person.personId);
    if (person.state === 'held' && !release) continue;
    const by = release ?? run;
    let rows = read.get(by.id);
    if (!rows) read.set(by.id, (rows = await paymentsIn(by.id)));
    const latest = rows.filter((r) => r.personId === person.personId).at(-1);
    const rests = settlementStanding({
      runPaid: by.status === 'paid',
      latest: latest?.status,
      byFile: rows.length > 0,
      held: false,
      // What the releasing run pays them of it is the net that was held.
      payNet: release ? person.heldNet : person.payNet,
    });
    if (!rests) continue;
    paid.set(person.personId, {
      rests,
      release: release ? { periodFrom: release.periodFrom, kind: release.kind } : null,
      date: (rests === 'payment' ? latest?.date : null) ?? release?.paidOn ?? null,
      reference: rests === 'payment' ? (latest?.reference ?? null) : null,
    });
  }
  return paid;
}

/** The words of a line's allocation: what a cost centre is called in the files. */
const costNames =
  (names: UnitNames): CostName =>
  (departmentId, costCentreId, locationId) => {
    const parts = [
      departmentId ? names.departments.get(departmentId) : null,
      costCentreId ? names.costCentres.get(costCentreId) : null,
      locationId ? names.locations.get(locationId) : null,
    ].filter(Boolean);
    return parts.length ? parts.join(' / ') : null;
  };

const lineView =
  (names: UnitNames) =>
  (l: JournalLine): JournalLineView => ({
    ledger: l.ledger,
    side: l.side,
    department: l.departmentId ? (names.departments.get(l.departmentId) ?? null) : null,
    costCentre: l.costCentreId ? (names.costCentres.get(l.costCentreId) ?? null) : null,
    site: l.locationId ? (names.locations.get(l.locationId) ?? null) : null,
    amount: T(l.amount),
  });

const totalsView = (journal: Journal) => ({
  debit: T(journal.debit),
  credit: T(journal.credit),
  balanced: journal.balanced,
  difference: T(journal.debit - journal.credit),
  netPayable: T(journal.netPayable),
});

export async function getJournal(s: ScopedSession, input: { runId: string }): Promise<JournalView> {
  require_(s, 'payroll.journal.read');
  require_(s, 'payroll.result.read');
  const { run, journal, unmapped, unmappedExtras, posting, separate } = await build(s, input.runId);
  const names = await unitNames(s);
  const paid = await settlementPaid(s, run, separate);
  const made = new Set(
    (await journalFiles(s, input.runId))
      .filter((f) => f.kind.startsWith('settlement_'))
      .map((f) => String(f.summary.personId)),
  );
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
    lines: (journal?.lines ?? []).map(lineView(names)),
    totals: journal ? totalsView(journal) : null,
    posting,
    settlements: separate.map((p) => ({
      personId: p.personId,
      employeeCode: p.employeeCode ?? '',
      name: p.name,
      paid: paid.has(p.personId),
      restsOnRun: paid.get(p.personId)?.rests === 'run',
      paidIn: paidInWords(paid.get(p.personId)),
      made: made.has(p.personId),
    })),
  };
}

/** Every key a run needs mapped, with its words (for the mapping screen's "needed by this run" list). */
export async function mappingNeeds(s: ScopedSession, input: { runId: string }): Promise<KeyNeed[]> {
  require_(s, 'payroll.mapping.manage');
  await s.get(runsResource, input.runId);
  return keysNeeded(await loadRegisterPeople(s, input.runId));
}

/** The company's accounts a run's bank files debit, as the words and keys of their ledgers. */
async function debitedAccounts(s: ScopedSession, runId: string) {
  const files = await s.tx
    .select({ id: payrollBankFiles.id, accountId: payrollBankFiles.debitAccountId })
    .from(payrollBankFiles)
    .where(and(eq(payrollBankFiles.orgId, s.actor.orgId), eq(payrollBankFiles.runId, runId)));
  const ids = [...new Set(files.map((f) => f.accountId))];
  const rows = ids.length
    ? await delegated(s, ['core.bank_account.read'])
        .tx.select()
        .from(legalEntityBankAccounts)
        .where(
          and(
            eq(legalEntityBankAccounts.orgId, s.actor.orgId),
            inArray(legalEntityBankAccounts.id, ids),
          ),
        )
    : [];
  const labels = new Map(
    rows.map((r) => [r.id, `${r.bankName} ${r.accountName} XXXXXX${r.accountNumberLast4}`]),
  );
  return { accountOfFile: new Map(files.map((f) => [f.id, f.accountId])), labels };
}

const bankNeed = (accountId: string, labels: ReadonlyMap<string, string>): KeyNeed => ({
  key: bankKey(accountId),
  // As long as the mapping screen may send back (a ledger's words are up to 120 characters).
  label: `Bank: ${labels.get(accountId) ?? ''}`.trim().slice(0, 120),
  side: 'credit',
  kind: 'bank',
});

/** The bank ledgers a run's payment vouchers need, for the mapping screen. */
export async function bankLedgerNeeds(
  s: ScopedSession,
  input: { runId: string },
): Promise<KeyNeed[]> {
  require_(s, 'payroll.mapping.manage');
  await s.get(runsResource, input.runId);
  const { labels } = await debitedAccounts(s, input.runId);
  return [...labels.keys()].sort().map((id) => bankNeed(id, labels));
}

interface Payment extends PaidAmount {
  id: string;
  /** False once a payment recorded paid has since come back. */
  stillPaid: boolean;
  /**
   * The payment and the event that began this paid spell (or gave it another date): paid again
   * after coming back, or on a corrected date, it is another thing to book.
   */
  key: string;
}

/** The day and event of each payment's current (or last) paid spell, from its history. */
export function paidSpells(
  events: readonly { id: string; paymentId: string; status: string; date: string | null }[],
): Map<string, { event: string; date: string | null }> {
  const spells = new Map<string, { event: string; date: string | null }>();
  const open = new Set<string>();
  for (const e of events) {
    if (e.status !== 'paid') {
      open.delete(e.paymentId);
      continue;
    }
    // A repeat on the same day (another reason noted) is the same spell.
    if (!open.has(e.paymentId) || spells.get(e.paymentId)!.date !== e.date)
      spells.set(e.paymentId, { event: e.id, date: e.date });
    open.add(e.paymentId);
  }
  return spells;
}

/** Every payment of the run that was ever recorded paid, with the day it was. */
async function paymentsOf(s: ScopedSession, runId: string) {
  const { run, runRow, people } = await loadRun(s, runId);
  const { accountOfFile, labels } = await debitedAccounts(s, runId);
  const rows = await s.tx
    .select()
    .from(payrollPayments)
    .where(and(eq(payrollPayments.orgId, s.actor.orgId), eq(payrollPayments.runId, runId)));
  // The history is append-only, so what a payment was recorded as is all there.
  const events = rows.length
    ? await s.tx
        .select({
          id: payrollPaymentEvents.id,
          paymentId: payrollPaymentEvents.paymentId,
          status: payrollPaymentEvents.status,
          date: payrollPaymentEvents.eventDate,
        })
        .from(payrollPaymentEvents)
        .where(
          and(
            eq(payrollPaymentEvents.orgId, s.actor.orgId),
            inArray(
              payrollPaymentEvents.paymentId,
              rows.map((r) => r.id),
            ),
          ),
        )
        .orderBy(asc(payrollPaymentEvents.createdAt), asc(payrollPaymentEvents.id))
    : [];
  const spells = paidSpells(events);
  const files = await s.tx
    .select({ id: payrollBankFiles.id, valueDate: payrollBankFiles.valueDate })
    .from(payrollBankFiles)
    .where(eq(payrollBankFiles.runId, runId));
  const valueDates = new Map(files.map((f) => [f.id, f.valueDate]));
  const byPerson = new Map(people.map((p) => [p.personId, p]));
  const payments: Payment[] = [];
  for (const r of rows) {
    const person = byPerson.get(r.personId);
    const spell = spells.get(r.id);
    if (!person || !spell) continue;
    payments.push({
      id: r.id,
      key: `${r.id}@${spell.event}`,
      stillPaid: r.status === 'paid',
      accountId: accountOfFile.get(r.bankFileId)!,
      date: spell.date ?? valueDates.get(r.bankFileId)!,
      dims: person.dims,
      amount: await unsealJson<bigint>(s, SEAL.amount, r.amountEnc),
    });
  }
  return { run, runRow, payments, labels };
}

/**
 * What the next payment file holds: the payments no file has yet, or, when every one is in a file,
 * the last file's again (so it can be taken in the other format).
 */
async function buildPaymentEntries(s: ScopedSession, runId: string) {
  const { run, runRow, payments, labels } = await paymentsOf(s, runId);
  const earlier = (await journalFiles(s, runId)).filter((f) => f.kind.startsWith('payment_'));
  const keysOf = (f: (typeof earlier)[number]) => String(f.summary.payments ?? '').split(' ');
  const taken = new Set(earlier.flatMap(keysOf));
  const takenIds = new Set([...taken].map((key) => key.split('@')[0]!));
  const fresh = payments.filter((p) => p.stillPaid && !taken.has(p.key));
  const last = Math.max(0, ...earlier.map((f) => Number(f.summary.batch ?? 0)));
  const remake = fresh.length === 0 && last > 0;
  const lastKeys = new Set(
    remake ? keysOf(earlier.find((f) => Number(f.summary.batch) === last)!) : [],
  );
  // A remade file never books a payment that has since come back or been recorded again.
  const chosen = remake ? payments.filter((p) => lastKeys.has(p.key) && p.stillPaid) : fresh;
  const mapping = await mappingOn(s, run.payDate);
  const { costBasis } = await journalSettings(s);
  const { entries, unmapped } = buildPayments(chosen, mapping, costBasis);
  const words = new Map<string, KeyNeed>(
    unmapped.map((key) => [
      key,
      key === NET_PAYABLE_KEY
        ? { key, label: 'Net salary payable', side: 'credit', kind: 'net' }
        : bankNeed(key.slice('bank:'.length), labels),
    ]),
  );
  return {
    run,
    runRow,
    entries,
    labels,
    unmapped: [...words.values()],
    batch: remake ? last : last + 1,
    paymentKeys: chosen.map((p) => p.key).sort(),
    // Everything in the last file may have come back: then there is nothing to make again.
    again: remake && chosen.length > 0,
    inFiles: takenIds.size,
    cameBack: payments.filter((p) => takenIds.has(p.id) && !p.stillPaid).length,
    rebooked: fresh.filter((p) => takenIds.has(p.id)).length,
  };
}

export interface PaymentVouchersView {
  unmapped: { key: string; label: string; side: 'debit' | 'credit' }[];
  entries: {
    date: string;
    account: string;
    total: string;
    lines: JournalLineView[];
  }[];
  /** True when nothing new is paid and the entries are the last file's again. */
  again: boolean;
  /** Payments already in a file. */
  inFiles: number;
  /** Payments in a file that have since been returned or failed: to be reversed in the books. */
  cameBack: number;
  /** Payments in this file that an earlier one also holds, since recorded again: reverse that one. */
  rebooked: number;
  /** Every payment is in a file or has come back: none is waiting for a ledger or for a file. */
  nothingNew: boolean;
}

export async function getPaymentVouchers(
  s: ScopedSession,
  input: { runId: string },
): Promise<PaymentVouchersView> {
  require_(s, 'payroll.journal.read');
  require_(s, 'payroll.result.read');
  const { entries, labels, unmapped, again, inFiles, cameBack, rebooked } =
    await buildPaymentEntries(s, input.runId);
  const names = await unitNames(s);
  return {
    unmapped: unmapped.map((u) => ({ key: u.key, label: u.label, side: u.side })),
    entries: entries.map((e) => ({
      date: e.date,
      account: labels.get(e.accountId) ?? '',
      total: T(e.journal.credit),
      lines: e.journal.lines.map(lineView(names)),
    })),
    again,
    inFiles,
    cameBack,
    rebooked,
    // Payments waiting only for a ledger are still to be booked, though no entry shows them.
    nothingNew: inFiles > 0 && entries.length === 0 && unmapped.length === 0,
  };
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
    costCentre: l.costCentre ?? l.site ?? '',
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
  for (const x of view.settlements)
    rows.push({ ledger: `Not included (posted on its own): final settlement ${x.employeeCode}` });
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

export interface JournalExport {
  url: string;
  fileName: string;
  sha256: string;
  /** The day of the last file of this kind for the same thing, when its contents were different. */
  changedSince: string | null;
}

/** The organisation's calendar date of an instant. */
async function dayOf(s: ScopedSession): Promise<(at: Date) => string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return (at) => businessDate(org?.timezone ?? 'Asia/Kolkata', at);
}

/** Two exports of one run take turns, so both see the posting the first of them used. */
const lockRunJournal = (s: ScopedSession, runId: string) =>
  s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`payroll:journal:${s.actor.orgId}:${runId}`}))`,
  );

/**
 * The vouchers as a Tally or CSV file. The file is read back before anything is stored: unless it
 * holds what was meant and every voucher in it balances, the export is refused.
 */
function voucherFile(
  format: 'tally' | 'csv',
  company: string,
  vouchers: Omit<TallyInput, 'company'>[],
): { text: string; extension: 'xml' | 'csv'; mediaType: string } {
  const text = format === 'tally' ? tallyVouchers(company, vouchers) : journalCsv(vouchers);
  const read = format === 'tally' ? readTallyVouchers(text) : readJournalCsv(text);
  const entries = vouchers.reduce((n, v) => n + v.journal.lines.length, 0);
  if (read.reduce((n, v) => n + v.entries.length, 0) !== entries || imbalanceOf(read) !== 0n)
    throw new ConflictError('errors.payrollOutputs.journalUnbalanced');
  return format === 'tally'
    ? { text, extension: 'xml', mediaType: 'text/plain' }
    : // The journal's document type takes text, not text/csv; the name keeps its .csv.
      { text, extension: 'csv', mediaType: 'text/plain' };
}

/**
 * What the vouchers of a file book, whatever format writes them: so a file is compared with the last
 * one of any format for the same thing.
 */
const contentOf = (vouchers: readonly Omit<TallyInput, 'company'>[]): string =>
  createHash('sha256')
    .update(
      JSON.stringify(
        vouchers.map((v) => [
          v.voucherType ?? 'Journal',
          v.date,
          v.voucherNumber,
          v.journal.lines.map((l) => [
            l.ledger,
            l.side,
            l.amount.toString(),
            v.costName(l.departmentId, l.costCentreId, l.locationId),
          ]),
        ]),
      ),
    )
    .digest('hex');

/** Stores a journal file, records who made it with its hash, and answers with a short-lived link. */
async function keepFile(
  s: ScopedSession,
  input: {
    runId: string;
    legalEntityId: string;
    kind: JournalFileKind;
    title: string;
    fileName: string;
    mediaType: string;
    bytes: Uint8Array;
    lines: number;
    posting: SettlementPosting;
    /** Whose settlement the file is, when it is one's own voucher. */
    personId?: string;
    /** A payment file: its number for the run and the payments it holds. */
    batch?: number;
    /** The hash of what its vouchers book. */
    content: string;
    payments?: readonly string[];
  },
  deps: DocumentDeps,
): Promise<JournalExport> {
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  // The journal, a settlement and payments are different things; their formats are not.
  const family = input.kind.split('_')[0]!;
  const last = (await journalFiles(s, input.runId))
    .filter(
      (f) =>
        f.kind.startsWith(`${family}_`) &&
        (f.summary.personId ?? null) === (input.personId ?? null) &&
        (f.summary.batch ?? null) === (input.batch ?? null),
    )
    .at(0);
  const file = await storeOutputFile(
    s,
    {
      runId: input.runId,
      legalEntityId: input.legalEntityId,
      kind: input.kind,
      typeKey: DOC_TYPES.journal,
      access: FILE_ACCESS.output,
      title: input.title,
      fileName: input.fileName,
      mediaType: input.mediaType,
      bytes: input.bytes,
      summary: {
        lines: input.lines,
        sha256,
        fileName: input.fileName,
        content: input.content,
        posting: input.posting,
        ...(input.personId ? { personId: input.personId } : {}),
        ...(input.batch ? { batch: input.batch, payments: (input.payments ?? []).join(' ') } : {}),
      },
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
    metadata: {
      format: input.kind,
      lines: input.lines,
      sha256,
      ...(input.personId ? { personId: input.personId } : {}),
      ...(input.batch ? { batch: input.batch, payments: (input.payments ?? []).length } : {}),
    },
  });
  const changed = last?.summary.content && last.summary.content !== input.content;
  return {
    url: link.url,
    fileName: link.fileName,
    sha256,
    changedSince: changed ? (await dayOf(s))(last.createdAt) : null,
  };
}

/** The name inside Tally the company gave this legal entity, if any. */
const companyOf = async (s: ScopedSession, legalEntityId: string): Promise<string | null> =>
  (await journalSettings(s)).tallyCompanies[legalEntityId] ?? null;

/** A run's journal files, newest first. */
const journalFiles = (s: ScopedSession, runId: string) =>
  s.tx
    .select()
    .from(payrollOutputFiles)
    .where(
      and(
        eq(payrollOutputFiles.orgId, s.actor.orgId),
        eq(payrollOutputFiles.runId, runId),
        inArray(payrollOutputFiles.kind, [...HISTORY_KINDS]),
      ),
    )
    .orderBy(desc(payrollOutputFiles.createdAt), desc(payrollOutputFiles.id));

const suffixOf = (kind: string) => (kind === 'regular' ? '' : `-${kind}`);
const runWords = (periodFrom: string, kind: string) =>
  `${monthLabel(periodFrom)}${kind === 'regular' ? '' : ` (${kind.replace('_', '-')})`}`;

const paidInWords = (paid: SettlementPaid | undefined): string | null =>
  paid?.release ? runWords(paid.release.periodFrom, paid.release.kind) : null;

/** The journal as Excel, CSV or a Tally voucher file. Refused until every code has a ledger and it balances. */
export async function exportJournal(
  s: ScopedSession,
  input: { runId: string; format: 'xlsx' | 'tally' | 'csv'; company?: string | undefined },
  deps: DocumentDeps = {},
): Promise<JournalExport> {
  require_(s, 'payroll.journal.read');
  require_(s, 'payroll.result.read');
  await lockRunJournal(s, input.runId);
  const { run, runRow, journal, unmapped, posting } = await build(s, input.runId);
  if (unmapped.length > 0 || !journal) throw new ConflictError('errors.payrollOutputs.unmapped');
  if (!journal.balanced) throw new ConflictError('errors.payrollOutputs.journalUnbalanced');
  if (journal.lines.length === 0) throw new ConflictError('errors.payrollOutputs.nothingToPost');
  const view = await getJournal(s, { runId: input.runId });
  const month = run.periodFrom.slice(0, 7);
  const names = await unitNames(s);
  let bytes: Uint8Array;
  let fileName = `journal-${month}${suffixOf(run.kind)}`;
  let mediaType: string;
  const left = [
    view.skipped.length
      ? `; not included (no ledger mapped): ${view.skipped.map((u) => u.label).join(', ')}`
      : '',
    view.settlements.length
      ? `; not included (posted on their own): final settlements ${view.settlements.map((x) => x.employeeCode).join(', ')}`
      : '',
  ].join('');
  const vouchers = [
    {
      journal,
      voucherNumber: `PAY/${month}/${run.id.slice(0, 4)}`,
      date: run.payDate,
      narration: `Salary ${runWords(run.periodFrom, run.kind)}${left}`,
      costName: costNames(names),
    },
  ];
  if (input.format === 'xlsx') {
    bytes = await journalBytes(s, view);
    fileName += '.xlsx';
    mediaType = XLSX;
  } else {
    const company = input.company ?? (await companyOf(s, runRow.legalEntityId)) ?? run.entityName;
    const file = voucherFile(input.format, company, vouchers);
    bytes = Buffer.from(file.text, 'utf8');
    fileName += `.${file.extension}`;
    mediaType = file.mediaType;
  }
  return keepFile(
    s,
    {
      runId: input.runId,
      legalEntityId: runRow.legalEntityId,
      kind: `journal_${input.format}`,
      title: `Payroll journal ${monthLabel(run.periodFrom)}`,
      fileName,
      mediaType,
      bytes,
      lines: view.lines.length,
      posting,
      content: contentOf(vouchers),
    },
    deps,
  );
}

/** The payments recorded as paid, as Payment vouchers: one for each day and company account. */
export async function exportPaymentVouchers(
  s: ScopedSession,
  input: { runId: string; format: 'tally' | 'csv' },
  deps: DocumentDeps = {},
): Promise<JournalExport> {
  require_(s, 'payroll.journal.read');
  require_(s, 'payroll.result.read');
  await lockRunJournal(s, input.runId);
  const { run, runRow, entries, unmapped, batch, paymentKeys } = await buildPaymentEntries(
    s,
    input.runId,
  );
  if (unmapped.length > 0) throw new ConflictError('errors.payrollOutputs.unmapped');
  if (entries.length === 0) throw new ConflictError('errors.payrollOutputs.nothingPaid');
  const names = await unitNames(s);
  const month = run.periodFrom.slice(0, 7);
  const company = (await companyOf(s, runRow.legalEntityId)) ?? run.entityName;
  const vouchers = entries.map((e, i) => ({
    journal: e.journal,
    voucherType: 'Payment' as const,
    voucherNumber: `PMT/${month}/${run.id.slice(0, 4)}/${batch}-${i + 1}`,
    date: e.date,
    narration: `Salary paid ${runWords(run.periodFrom, run.kind)}`,
    costName: costNames(names),
  }));
  const file = voucherFile(input.format, company, vouchers);
  return keepFile(
    s,
    {
      runId: input.runId,
      legalEntityId: runRow.legalEntityId,
      kind: `payment_${input.format}`,
      title: `Salary payments ${monthLabel(run.periodFrom)}`,
      fileName: `payments-${month}${suffixOf(run.kind)}-${batch}.${file.extension}`,
      mediaType: file.mediaType,
      bytes: Buffer.from(file.text, 'utf8'),
      lines: entries.reduce((n, e) => n + e.journal.lines.length, 0),
      posting: await postingOf(s, input.runId),
      batch,
      payments: paymentKeys,
      content: contentOf(vouchers),
    },
    deps,
  );
}

/** A final settlement the run has paid, as its own voucher, when the run posts them on their own. */
export async function exportSettlementVoucher(
  s: ScopedSession,
  input: { runId: string; personId: string; format: 'tally' | 'csv' },
  deps: DocumentDeps = {},
): Promise<JournalExport> {
  require_(s, 'payroll.journal.read');
  require_(s, 'payroll.result.read');
  await lockRunJournal(s, input.runId);
  const { run, runRow, mapping, costBasis, posting, separate } = await build(s, input.runId);
  if (posting !== 'separate') throw new ConflictError('errors.payrollOutputs.postedWithRun');
  const person = separate.find((p) => p.personId === input.personId);
  if (!person) throw new NotFoundError();
  const paidBy = (await settlementPaid(s, run, [person])).get(person.personId);
  if (!paidBy) throw new ConflictError('errors.payrollOutputs.settlementNotPaid');
  const { journal, unmapped } = buildJournal([person], mapping, [], costBasis);
  if (unmapped.length > 0 || !journal) throw new ConflictError('errors.payrollOutputs.unmapped');
  if (!journal.balanced) throw new ConflictError('errors.payrollOutputs.journalUnbalanced');
  if (journal.lines.length === 0) throw new ConflictError('errors.payrollOutputs.nothingToPost');
  const names = await unitNames(s);
  const month = run.periodFrom.slice(0, 7);
  const code = person.employeeCode ?? input.personId.slice(0, 6);
  const company = (await companyOf(s, runRow.legalEntityId)) ?? run.entityName;
  const vouchers = [
    {
      journal,
      voucherNumber: `FNF/${month}/${run.id.slice(0, 4)}/${code}`,
      // Released held pay is dated by the payment that paid it, later than this run.
      date: (paidBy.release && paidBy.date) || run.payDate,
      // The voucher names that payment, and says so when nothing but a run's own mark shows the
      // money left.
      narration: `Final settlement ${code} ${runWords(run.periodFrom, run.kind)}${
        paidBy.release
          ? `; held, paid in the ${runWords(paidBy.release.periodFrom, paidBy.release.kind)} run${
              paidBy.reference ? `, payment ${paidBy.reference}` : ''
            }`
          : ''
      }${paidBy.rests === 'run' ? '; no bank payment, paid as the run is recorded' : ''}`,
      costName: costNames(names),
    },
  ];
  const file = voucherFile(input.format, company, vouchers);
  return keepFile(
    s,
    {
      runId: input.runId,
      legalEntityId: runRow.legalEntityId,
      kind: `settlement_${input.format}`,
      title: `Final settlement voucher ${monthLabel(run.periodFrom)}`,
      fileName: `settlement-${month}-${code.replace(/[^\w-]+/g, '-')}.${file.extension}`,
      mediaType: file.mediaType,
      bytes: Buffer.from(file.text, 'utf8'),
      lines: journal.lines.length,
      posting,
      personId: input.personId,
      content: contentOf(vouchers),
    },
    deps,
  );
}

export interface JournalFileView {
  id: string;
  kind: JournalFileKind;
  fileName: string;
  madeBy: string | null;
  /** The organisation's date it was made. */
  madeOn: string;
  /** Null for a file made before hashes were kept. */
  sha256: string | null;
}

/** Every journal file made for a run: what, by whom, when and its hash. */
export async function journalHistory(
  s: ScopedSession,
  input: { runId: string },
): Promise<JournalFileView[]> {
  require_(s, 'payroll.journal.read');
  await s.get(runsResource, input.runId);
  const rows = await journalFiles(s, input.runId);
  const by = await namesOfUsers(
    s,
    rows.map((r) => r.createdBy),
  );
  const day = await dayOf(s);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as JournalFileKind,
    fileName: String(r.summary.fileName ?? ''),
    madeBy: r.createdBy ? (by.get(r.createdBy) ?? null) : null,
    madeOn: day(r.createdAt),
    sha256: r.summary.sha256 ? String(r.summary.sha256) : null,
  }));
}

/** The very file made earlier, again. */
export async function downloadJournalFile(
  s: ScopedSession,
  input: { runId: string; fileId: string },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  require_(s, 'payroll.journal.read');
  require_(s, 'payroll.result.read');
  await s.get(runsResource, input.runId);
  const file = (await journalFiles(s, input.runId)).find((f) => f.id === input.fileId);
  if (!file) throw new NotFoundError();
  await s.audit({
    action: 'payroll.journal.downloaded',
    entityType: AUDIT.journal,
    entityId: input.runId,
    metadata: { format: file.kind, sha256: String(file.summary.sha256 ?? '') },
  });
  const link = await requestDownload(
    delegated(s, [FILE_ACCESS.output, 'documents.document.read', 'documents.sensitive.read']),
    file.documentId,
    {},
    deps,
  );
  return { url: link.url, fileName: link.fileName };
}
