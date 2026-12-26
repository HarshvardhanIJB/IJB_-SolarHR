import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  payrollOutputFiles,
  payrollOutputs,
  payrollPayments,
  payrollRegisterRows,
} from '@solarhr/db';
import { ConflictError, NotFoundError, type ScopedSession } from '@solarhr/core';
import {
  exportToBuffer,
  type CellValue,
  type ColumnDef,
  type ImportSpec,
} from '@solarhr/core/excel';
import { requestDownload, storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import { buildDocumentHtml } from '@solarhr/core/templates';
import { getObjectStore, type ObjectStore } from '@solarhr/core/storage';
import { getRun, payrollRunNow, payrollRunToday, runsResource } from '@solarhr/module-payroll-run';
import { AUDIT, DOC_TYPES, FILE_ACCESS, SEAL } from './constants';
import { periodFacts } from './document-facts';
import { layoutForRun, layoutInForce } from './document-layouts';
import { sourcedFigures } from './figure-sources';
import type { GatheredRun } from './gather';
import { can, delegated, require_, sealJson, T, unsealJson, type OutputDeps } from './context';
import { unitNames, type UnitNames } from './names';
import { previewPage } from './page';
import { letterheadOf } from './payslips';
import { companyWorkbook } from './register-workbook';
import {
  amountsOf,
  columnTotals,
  dayLabel,
  groupTotals,
  headerOf,
  inr,
  monthLabel,
  paperOf,
  registerColumns,
  registerState,
  registerTable,
  registerTableHtml,
  sumTotals,
  type RegisterColumn,
  type RegisterFacts,
  type RegisterTable,
  type RegisterPerson,
  type RegisterState,
} from './pure';

/*
 * The salary register: one row per person with every earning, deduction and employer line as a
 * column, days, net, the payment reference and state; totals per column and per department. Rows are
 * written once at lock (sealed) and never change; the screen and the files read them.
 */

type RowBody = Pick<
  RegisterPerson,
  | 'name'
  | 'employeeCode'
  | 'time'
  | 'lines'
  | 'totals'
  | 'payNet'
  | 'ownNet'
  | 'heldNet'
  | 'releasedNet'
  | 'releasedFromPeriod'
  | 'facts'
>;

const bodyOf = (p: RegisterPerson): RowBody => ({
  name: p.name,
  employeeCode: p.employeeCode,
  time: p.time,
  lines: p.lines,
  totals: p.totals,
  payNet: p.payNet,
  ownNet: p.ownNet,
  heldNet: p.heldNet,
  releasedNet: p.releasedNet,
  releasedFromPeriod: p.releasedFromPeriod,
  ...(p.facts ? { facts: p.facts } : {}),
});

/**
 * What the run does not hold, for each of its people, read once when the register is written so
 * that a later register file says what the locked month did.
 */
export async function registerFacts(
  s: ScopedSession,
  g: GatheredRun,
): Promise<Map<string, RegisterFacts>> {
  const { summary } = g;
  const personIds = g.people.map((p) => p.personId);
  const input = { from: summary.periodFrom, to: summary.periodTo };
  const read = await periodFacts(s, {
    ...input,
    people: personIds.map((personId) => {
      const used = g.sheets.get(personId)?.attendance;
      return {
        personId,
        attendance: used?.from && used.to ? { from: used.from, to: used.to } : null,
      };
    }),
  });
  const figures = await sourcedFigures(s, { ...input, personIds, runId: summary.runId });
  const names = await unitNames(s);
  return new Map(
    personIds.map((personId) => {
      const seat = g.seats.get(personId);
      const facts = read.get(personId);
      return [
        personId,
        {
          title: seat?.title ?? null,
          department: seat ? (names.departments.get(seat.departmentId) ?? null) : null,
          location: seat?.locationId ? (names.locations.get(seat.locationId) ?? null) : null,
          honorific: facts?.title ?? null,
          presentMilli: facts?.presentMilli ?? null,
          weeklyOffs: facts?.weeklyOffs ?? null,
          holidays: facts?.holidays ?? null,
          arrearMilli: (g.sheets.get(personId)?.attendance?.reversals ?? []).reduce(
            (sum, r) => sum + r.milli,
            0,
          ),
          leave: facts?.leave ?? null,
          figures: figures.get(personId) ?? {},
        },
      ];
    }),
  );
}

/** Writes the sealed rows of a run's people (once; a person who has a row is skipped). */
export async function writeRegisterRows(
  s: ScopedSession,
  runId: string,
  people: readonly RegisterPerson[],
): Promise<number> {
  const have = new Set(
    (
      await s.tx
        .select({ personId: payrollRegisterRows.personId })
        .from(payrollRegisterRows)
        .where(eq(payrollRegisterRows.runId, runId))
    ).map((r) => r.personId),
  );
  let n = 0;
  for (const p of people) {
    if (have.has(p.personId)) continue;
    await s.tx.insert(payrollRegisterRows).values({
      orgId: s.actor.orgId,
      runId,
      personId: p.personId,
      employmentId: p.employmentId,
      state: p.state,
      mode: p.mode,
      departmentId: p.dims.departmentId,
      costCentreId: p.dims.costCentreId,
      gradeId: p.dims.gradeId,
      legalEntityId: p.dims.legalEntityId,
      locationId: p.dims.locationId,
      rowEnc: await sealJson(s, SEAL.row, bodyOf(p)),
    });
    n += 1;
  }
  return n;
}

/** The stored people of a run. No permission check: the callers do theirs. */
export async function loadRegisterPeople(
  s: ScopedSession,
  runId: string,
): Promise<RegisterPerson[]> {
  const rows = await s.tx
    .select()
    .from(payrollRegisterRows)
    .where(and(eq(payrollRegisterRows.orgId, s.actor.orgId), eq(payrollRegisterRows.runId, runId)));
  const out: RegisterPerson[] = [];
  for (const r of rows) {
    const body = await unsealJson<RowBody>(s, SEAL.row, r.rowEnc);
    out.push({
      personId: r.personId,
      employmentId: r.employmentId,
      state: r.state as 'included' | 'held',
      mode: r.mode as RegisterPerson['mode'],
      dims: {
        departmentId: r.departmentId,
        costCentreId: r.costCentreId,
        gradeId: r.gradeId,
        legalEntityId: r.legalEntityId,
        locationId: r.locationId,
      },
      ...body,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Payment reference and status of each person's latest attempt. */
export async function latestPayments(s: ScopedSession, runId: string) {
  const rows = await s.tx
    .select()
    .from(payrollPayments)
    .where(and(eq(payrollPayments.orgId, s.actor.orgId), eq(payrollPayments.runId, runId)));
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const was = latest.get(r.personId);
    if (!was || was.attempt < r.attempt) latest.set(r.personId, r);
  }
  return latest;
}

export interface RegisterView {
  run: {
    id: string;
    kind: string;
    label: string | null;
    entityName: string;
    groupName: string;
    periodFrom: string;
    periodTo: string;
    payDate: string;
    status: string;
    actors: {
      preparedBy: string | null;
      verifiedBy: string | null;
      approvedBy: string | null;
      lockedBy: string | null;
    };
    lockedAt: string | null;
  };
  columns: RegisterColumn[];
  rows: {
    personId: string;
    code: string | null;
    name: string;
    department: string | null;
    costCentre: string | null;
    grade: string | null;
    state: RegisterState;
    employedDays: string | null;
    payableDays: string | null;
    lopDays: string | null;
    /** Paise as text by column key. */
    amounts: Record<string, string>;
    gross: string;
    deductions: string;
    net: string;
    employerContributions: string;
    payNet: string;
    reference: string | null;
    payment: string | null;
  }[];
  totals: {
    byColumn: Record<string, string>;
    gross: string;
    deductions: string;
    net: string;
    employerContributions: string;
    employerCost: string;
    payNet: string;
    heldNet: string;
  };
  byDepartment: {
    key: string;
    name: string;
    headcount: number;
    gross: string;
    deductions: string;
    net: string;
    employerContributions: string;
  }[];
  /** True when the register adds up to the run's own total (always, or it was not made). */
  ready: boolean;
  /** A layout approved since the run was locked would draw it differently: a reprint is offered. */
  reprintable?: boolean;
}

export async function getRegister(
  s: ScopedSession,
  input: { runId: string },
): Promise<RegisterView> {
  require_(s, 'payroll.register.read');
  require_(s, 'payroll.result.read');
  const run = await getRun(s, { runId: input.runId });
  if (run.status !== 'locked' && run.status !== 'paid')
    throw new ConflictError('errors.payrollOutputs.notLocked');
  const people = await loadRegisterPeople(s, input.runId);
  if (people.length === 0) throw new ConflictError('errors.payrollOutputs.notReady');
  const names = await unitNames(s);
  const payments = await latestPayments(s, input.runId);
  const dates = await s.get(runsResource, input.runId);
  const issued = await registerLayouts(s, dates, 'issued');
  const now = await registerLayouts(s, dates, 'now');
  return { ...viewOf(run, people, names, payments), reprintable: issued.key !== now.key };
}

function viewOf(
  run: Awaited<ReturnType<typeof getRun>>,
  people: RegisterPerson[],
  names: UnitNames,
  payments: Map<string, { reference: string; status: string }>,
): RegisterView {
  const columns = registerColumns(people);
  const totals = columnTotals(people);
  const sum = sumTotals(people);
  const byDept = groupTotals(people, (p) => p.dims.departmentId ?? '');
  return {
    run: {
      id: run.id,
      kind: run.kind,
      label: run.label,
      entityName: run.entityName,
      groupName: run.groupName,
      periodFrom: run.periodFrom,
      periodTo: run.periodTo,
      payDate: run.payDate,
      status: run.status,
      actors: {
        preparedBy: run.actors.preparedBy,
        verifiedBy: run.actors.verifiedBy,
        approvedBy: run.actors.approvedBy,
        lockedBy: run.actors.lockedBy,
      },
      lockedAt: run.lockedAt,
    },
    columns,
    rows: people.map((p) => {
      const amounts = amountsOf(p);
      const pay = payments.get(p.personId);
      return {
        personId: p.personId,
        code: p.employeeCode,
        name: p.name,
        department: p.dims.departmentId
          ? (names.departments.get(p.dims.departmentId) ?? null)
          : null,
        costCentre: p.dims.costCentreId
          ? (names.costCentres.get(p.dims.costCentreId) ?? null)
          : null,
        grade: p.dims.gradeId ? (names.grades.get(p.dims.gradeId) ?? null) : null,
        state: registerState(p),
        employedDays: p.time?.employedDays ?? null,
        payableDays: p.time?.payableDays ?? null,
        lopDays: p.time?.lopDays ?? null,
        amounts: Object.fromEntries(columns.map((c) => [c.key, T(amounts.get(c.key) ?? 0n)])),
        gross: T(p.totals.gross),
        deductions: T(p.totals.deductions),
        net: T(p.totals.net),
        employerContributions: T(p.totals.employerContributions),
        payNet: T(p.payNet),
        reference: pay?.reference ?? null,
        payment: pay?.status ?? null,
      };
    }),
    totals: {
      byColumn: Object.fromEntries(columns.map((c) => [c.key, T(totals.get(c.key) ?? 0n)])),
      gross: T(sum.gross),
      deductions: T(sum.deductions),
      net: T(sum.net),
      employerContributions: T(sum.employerContributions),
      employerCost: T(sum.employerCost),
      payNet: T(people.reduce((a, p) => a + p.payNet, 0n)),
      heldNet: T(people.reduce((a, p) => a + p.heldNet, 0n)),
    },
    byDepartment: byDept
      .map((g) => ({
        key: g.key,
        name: names.departments.get(g.key) ?? '',
        headcount: g.headcount,
        gross: T(g.gross),
        deductions: T(g.deductions),
        net: T(g.net),
        employerContributions: T(g.employerContributions),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    ready: true,
  };
}

// ---------------------------------------------------------------------------------------------
// Files

const STATE_WORDS: Record<RegisterState, string> = {
  paid: 'Paid',
  held: 'Held',
  released: 'Released',
};

/** The Excel register, through core's kit: one sheet, a row per person, a total row and department rows. */
export async function registerWorkbook(
  s: ScopedSession,
  view: RegisterView,
): Promise<{ bytes: Buffer; rows: number }> {
  const money = (header: string, key: string): ColumnDef => ({
    key,
    header,
    type: 'money',
    example: 0,
  });
  const text = (header: string, key: string): ColumnDef => ({
    key,
    header,
    type: 'text',
    example: '',
    allowFormulaChars: true,
  });
  const taken = new Set<string>();
  const columns: ColumnDef[] = [
    text('Employee code', 'code'),
    text('Name', 'name'),
    text('Department', 'department'),
    text('Cost centre', 'costCentre'),
    text('State', 'state'),
    text('Days employed', 'employed'),
    text('Days paid', 'payable'),
    text('Loss of pay days', 'lop'),
    ...view.columns.map((c, i) => {
      let header = c.label;
      if (taken.has(header.toLowerCase())) header = `${header} (${c.key})`;
      taken.add(header.toLowerCase());
      return money(header, `c${i}`);
    }),
    money('Gross pay', 'gross'),
    money('Total deductions', 'deductions'),
    money('Net pay', 'net'),
    money('Employer contributions', 'employer'),
    money('Paid by this run', 'payNet'),
    text('Payment reference', 'reference'),
    text('Payment status', 'payment'),
  ];
  const keyOf = new Map(view.columns.map((c, i) => [c.key, `c${i}`]));
  const asRow = (r: {
    code?: string | null;
    name: string;
    department?: string | null;
    costCentre?: string | null;
    state?: string;
    employed?: string | null;
    payable?: string | null;
    lop?: string | null;
    amounts: Record<string, string>;
    gross: string;
    deductions: string;
    net: string;
    employer: string;
    payNet: string;
    reference?: string | null;
    payment?: string | null;
  }) => {
    const row: Record<string, CellValue> = {
      code: r.code ?? '',
      name: r.name,
      department: r.department ?? '',
      costCentre: r.costCentre ?? '',
      state: r.state ?? '',
      employed: r.employed ?? '',
      payable: r.payable ?? '',
      lop: r.lop ?? '',
      gross: BigInt(r.gross),
      deductions: BigInt(r.deductions),
      net: BigInt(r.net),
      employer: BigInt(r.employer),
      payNet: BigInt(r.payNet),
      reference: r.reference ?? '',
      payment: r.payment ?? '',
    };
    for (const [key, amount] of Object.entries(r.amounts)) row[keyOf.get(key)!] = BigInt(amount);
    return row;
  };
  const rows = view.rows.map((r) =>
    asRow({
      ...r,
      state: STATE_WORDS[r.state],
      employed: r.employedDays,
      payable: r.payableDays,
      lop: r.lopDays,
      employer: r.employerContributions,
    }),
  );
  rows.push(
    asRow({
      name: 'Total',
      amounts: view.totals.byColumn,
      gross: view.totals.gross,
      deductions: view.totals.deductions,
      net: view.totals.net,
      employer: view.totals.employerContributions,
      payNet: view.totals.payNet,
    }),
  );
  const spec: ImportSpec = {
    key: 'payroll.register',
    version: 1,
    title: `Salary register ${monthLabel(view.run.periodFrom)}`,
    sheetName: 'Register',
    columns,
    permissions: { import: 'payroll.register.read', export: 'payroll.register.read' },
    commit: async () => undefined,
    exportRows: async () => rows,
  };
  const { bytes } = await exportToBuffer(spec, { s, now: new Date() }, { reveal: true });
  return { bytes, rows: rows.length };
}

const esc = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rupee = (text: string) => `₹${inr(BigInt(text))}`;

export function registerHtml(view: RegisterView): string {
  const a = view.run.actors;
  const header = `<h1>Salary register · ${esc(monthLabel(view.run.periodFrom))}${view.run.kind !== 'regular' ? ` · ${esc(view.run.kind.replace('_', '-'))}` : ''}</h1>
<p>${esc(view.run.groupName)} · pay date ${esc(dayLabel(view.run.payDate))}<br>
Prepared by ${esc(a.preparedBy ?? '-')} · verified by ${esc(a.verifiedBy ?? '-')} · approved by ${esc(a.approvedBy ?? '-')} · locked by ${esc(a.lockedBy ?? '-')}${view.run.lockedAt ? ` on ${esc(dayLabel(view.run.lockedAt.slice(0, 10)))}` : ''}</p>`;
  const body = view.rows
    .map(
      (r) =>
        `<tr><td>${esc(r.code ?? '')}</td><td>${esc(r.name)}</td><td>${esc(r.department ?? '')}</td><td class="amount right">${esc(r.payableDays ?? '')}</td><td class="amount right">${rupee(r.gross)}</td><td class="amount right">${rupee(r.deductions)}</td><td class="amount right">${rupee(r.net)}</td><td>${esc(STATE_WORDS[r.state])}</td></tr>`,
    )
    .join('');
  const dept = view.byDepartment
    .map(
      (d) =>
        `<tr><td>${esc(d.name || 'No department')}</td><td class="amount right">${d.headcount}</td><td class="amount right">${rupee(d.gross)}</td><td class="amount right">${rupee(d.deductions)}</td><td class="amount right">${rupee(d.net)}</td></tr>`,
    )
    .join('');
  return `<style>.reg{font-size:8pt} .reg table{margin:0 0 10px} .reg th,.reg td{padding:3px 5px}</style><div class="reg">${header}
<table><tr><th>Code</th><th>Name</th><th>Department</th><th class="right">Days paid</th><th class="right">Gross</th><th class="right">Deductions</th><th class="right">Net</th><th>State</th></tr>${body}
<tr><th colspan="4">Total</th><th class="amount right">${rupee(view.totals.gross)}</th><th class="amount right">${rupee(view.totals.deductions)}</th><th class="amount right">${rupee(view.totals.net)}</th><th></th></tr></table>
<h2>By department</h2><table><tr><th>Department</th><th class="right">People</th><th class="right">Gross</th><th class="right">Deductions</th><th class="right">Net</th></tr>${dept}</table></div>`;
}

/** Stores a generated output file (a core document of a restricted type) and records it for the run. */
export async function storeOutputFile(
  s: ScopedSession,
  input: {
    runId: string;
    legalEntityId: string;
    kind: (typeof payrollOutputFiles.$inferInsert)['kind'];
    typeKey: string;
    access: string;
    title: string;
    fileName: string;
    mediaType: string;
    bytes: Uint8Array;
    summary?: Record<string, string | number>;
  },
  deps: DocumentDeps = {},
): Promise<{ id: string; documentId: string }> {
  const stored = await storeDocument(
    delegated(s, [input.access, 'documents.document.upload', 'documents.sensitive.read']),
    {
      typeKey: input.typeKey,
      ownerEntityType: AUDIT.outputs,
      ownerEntityId: input.runId,
      legalEntityId: input.legalEntityId,
      title: input.title,
      fileName: input.fileName,
      mediaType: input.mediaType,
      bytes: input.bytes,
      source: 'generated',
    },
    deps,
  );
  const [row] = await s.tx
    .insert(payrollOutputFiles)
    .values({
      orgId: s.actor.orgId,
      runId: input.runId,
      kind: input.kind,
      documentId: stored.document.id,
      summary: input.summary ?? {},
      createdBy: s.actor.userId,
    })
    .returning();
  return { id: row!.id, documentId: stored.document.id };
}

/**
 * What a register file was drawn from: its own layout, and the payslip's where its columns follow
 * the payslip's earnings. A change to either draws the file again.
 */
const drawingKey = (
  layoutId: string | null,
  columns: readonly { source: { type: string } }[],
  payslipId: string | null,
) =>
  layoutId && payslipId && columns.some((c) => c.source.type === 'earningRows')
    ? `${layoutId}+${payslipId}`
    : layoutId;

type IssuedRun = {
  id: string;
  legalEntityId: string;
  periodFrom: string;
  periodTo: string;
  lockedAt: Date | null;
};

/**
 * The register and payslip layouts a run's register is drawn in: as issued (approved by the time the
 * run was locked), or as they stand now (a reprint).
 */
async function registerLayouts(s: ScopedSession, run: IssuedRun, when: 'issued' | 'now') {
  const of = <D extends 'register' | 'payslip'>(document: D) =>
    when === 'issued'
      ? layoutForRun(s, document, run)
      : layoutInForce(s, document, run.legalEntityId, run.periodTo);
  const register = await of('register');
  const payslip = await of('payslip');
  // What the drawing depends on: its own layout, and the payslip's where its columns follow it.
  const key =
    register.layout.design === 'standard'
      ? register.id
      : drawingKey(register.id, register.layout.columns, payslip.id);
  return { register, payslip, key };
}

/** The register as the company's columns, or null where the product's own register applies. */
async function companyTable(
  s: ScopedSession,
  run: IssuedRun,
  when: 'issued' | 'now' = 'issued',
): Promise<{ table: RegisterTable | null; layoutId: string | null }> {
  const { register, payslip } = await registerLayouts(s, run, when);
  const { id, layout } = register;
  if (layout.design === 'standard') return { table: null, layoutId: id };
  const people = await loadRegisterPeople(s, run.id);
  return {
    table: registerTable(layout, payslip.layout, people, run.periodFrom),
    layoutId: id,
  };
}

/** The company's register as a spreadsheet, under the legal entity's own picture and name. */
async function tableWorkbook(
  s: ScopedSession,
  legalEntityId: string,
  table: RegisterTable,
  store: ObjectStore | undefined,
): Promise<{ bytes: Buffer; rows: number }> {
  const head = await letterheadOf(s, legalEntityId, store ?? getObjectStore());
  return { bytes: await companyWorkbook(table, head), rows: table.rows.length };
}

/** Makes the register's Excel and PDF at lock (the PDF only where a renderer is given). */
export async function makeRegisterFiles(
  s: ScopedSession,
  runId: string,
  deps: OutputDeps,
): Promise<void> {
  const view = await getRegisterAs(s, runId);
  const run = await s.get(runsResource, runId);
  const month = view.run.periodFrom.slice(0, 7);
  const company = await companyTable(s, run);
  const have = await s.tx
    .select({ kind: payrollOutputFiles.kind })
    .from(payrollOutputFiles)
    .where(
      and(
        eq(payrollOutputFiles.runId, runId),
        inArray(payrollOutputFiles.kind, ['register_xlsx', 'register_pdf']),
      ),
    );
  const kinds = new Set(have.map((h) => h.kind));
  const summary = (rows: number) => ({
    rows,
    ...(company.layoutId ? { layout: company.layoutId } : {}),
  });
  if (!kinds.has('register_xlsx')) {
    const { bytes, rows } = company.table
      ? await tableWorkbook(s, run.legalEntityId, company.table, deps.store)
      : await registerWorkbook(s, view);
    await storeOutputFile(
      s,
      {
        runId,
        legalEntityId: run.legalEntityId,
        kind: 'register_xlsx',
        typeKey: DOC_TYPES.register,
        access: FILE_ACCESS.output,
        title: `Salary register ${monthLabel(view.run.periodFrom)}`,
        fileName: `salary-register-${month}.xlsx`,
        mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        bytes,
        summary: summary(rows),
      },
      deps,
    );
  }
  if (!kinds.has('register_pdf') && deps.renderer) {
    const head = await letterheadOf(s, run.legalEntityId, deps.store ?? getObjectStore());
    const html = buildDocumentHtml({
      title: company.table?.title ?? `Salary register ${monthLabel(view.run.periodFrom)}`,
      bodyHtml: company.table ? registerTableHtml(company.table) : registerHtml(view),
      ...(company.table ? { frame: company.table.frame, page: paperOf(company.table) } : {}),
      entity: head.letter,
      logoDataUri: head.logo,
      letterheadDataUri: head.letterhead,
      fontCss: deps.renderer.fontCss,
    });
    const pdf = await deps.renderer.render({
      html,
      footerLeft: `${head.name} · Salary register ${month}`,
      ...(company.table ? { page: paperOf(company.table), ...headerOf(company.table.paper) } : {}),
    });
    await storeOutputFile(
      s,
      {
        runId,
        legalEntityId: run.legalEntityId,
        kind: 'register_pdf',
        typeKey: DOC_TYPES.register,
        access: FILE_ACCESS.output,
        title: `Salary register ${monthLabel(view.run.periodFrom)} (PDF)`,
        fileName: `salary-register-${month}.pdf`,
        mediaType: 'application/pdf',
        bytes: pdf,
        summary: summary(view.rows.length),
      },
      deps,
    );
  }
}

/**
 * The ready runs whose register has no PDF yet. A register once issued is not drawn again because a
 * layout changed: a reprint is asked for, and says so on its face.
 */
export async function registersToDraw(s: ScopedSession): Promise<string[]> {
  const ready = await s.tx
    .select({ runId: payrollOutputs.runId })
    .from(payrollOutputs)
    .where(and(eq(payrollOutputs.orgId, s.actor.orgId), eq(payrollOutputs.status, 'ready')));
  const drawn = await s.tx
    .select({ runId: payrollOutputFiles.runId })
    .from(payrollOutputFiles)
    .where(
      and(eq(payrollOutputFiles.orgId, s.actor.orgId), eq(payrollOutputFiles.kind, 'register_pdf')),
    );
  const has = new Set(drawn.map((f) => f.runId));
  return ready.map((r) => r.runId).filter((id) => !has.has(id));
}

/** Repeated on every sheet of a reprint, so no page of it passes for the register as issued. */
const REPRINT_MARK = 'Reprint: not the register as issued.';

/** The product's own register with the mark in each table's header, which repeats on each page. */
const markedStandard = (html: string, mark: string) =>
  `${html
    .replace(
      '<table><tr><th>Code</th>',
      `<table><thead><tr><th colspan="8">${esc(mark)}</th></tr></thead><tr><th>Code</th>`,
    )
    .replace(
      '<h2>By department</h2><table><tr>',
      `<h2>By department</h2><table><thead><tr><th colspan="5">${esc(mark)}</th></tr></thead><tr>`,
    )}<p><strong>${esc(mark)}</strong></p>`;

/**
 * The register of a locked run drawn again in the layout that applies now, as a page to print. It
 * says on its face that it is a reprint; the register as issued is kept and is still what downloads.
 */
export async function reprintRegister(
  s: ScopedSession,
  input: { runId: string },
  deps: { store?: ObjectStore } = {},
): Promise<{ html: string; title: string }> {
  const view = await getRegister(s, input);
  if (!view.reprintable) throw new ConflictError('errors.payrollOutputs.nothingToReprint');
  const run = await s.get(runsResource, input.runId);
  const company = await companyTable(s, run, 'now');
  const unrecorded = (await loadRegisterPeople(s, run.id)).some((p) => !p.facts);
  const today = await payrollRunToday(s, payrollRunNow());
  const notice = `Reprint, drawn on ${dayLabel(today)} in a layout approved after this run was locked. It is not the register as issued. The logo and company address are today’s.${unrecorded ? ' Details this run did not record print blank.' : ''}`;
  const title = company.table?.title ?? `Salary register ${monthLabel(view.run.periodFrom)}`;
  const head = await letterheadOf(s, run.legalEntityId, deps.store ?? getObjectStore());
  const html = previewPage(
    buildDocumentHtml({
      title: `${title} (reprint)`,
      bodyHtml: `<p style="font-weight:700;margin:0 0 6px">${esc(notice)}</p>${
        company.table
          ? registerTableHtml(company.table, REPRINT_MARK)
          : markedStandard(registerHtml(view), REPRINT_MARK)
      }`,
      ...(company.table ? { frame: company.table.frame, page: paperOf(company.table) } : {}),
      entity: head.letter,
      logoDataUri: head.logo,
      letterheadDataUri: head.letterhead,
      fontCss: '',
    }),
    company.table?.paper ?? {},
  );
  await s.audit({
    action: 'payroll.register.reprinted',
    entityType: AUDIT.register,
    entityId: input.runId,
    metadata: { documentLayoutId: company.layoutId },
  });
  return { html, title };
}

async function getRegisterAs(s: ScopedSession, runId: string): Promise<RegisterView> {
  const run = await getRun(delegated(s, ['payroll.run.read']), { runId });
  const people = await loadRegisterPeople(s, runId);
  return viewOf(run, people, await unitNames(s), await latestPayments(s, runId));
}

/** A fresh Excel register with the payment references and status as they are now (a new stored file), or the stored PDF. */
export async function exportRegister(
  s: ScopedSession,
  input: { runId: string; format: 'xlsx' | 'pdf' },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  require_(s, 'payroll.register.read');
  require_(s, 'payroll.result.read');
  const view = await getRegister(s, { runId: input.runId });
  const run = await s.get(runsResource, input.runId);
  const month = view.run.periodFrom.slice(0, 7);
  let documentId: string;
  let documentLayoutId: string | null;
  if (input.format === 'xlsx') {
    const company = await companyTable(s, run);
    const { bytes, rows } = company.table
      ? await tableWorkbook(s, run.legalEntityId, company.table, deps.store)
      : await registerWorkbook(s, view);
    documentLayoutId = company.layoutId;
    documentId = (
      await storeOutputFile(
        s,
        {
          runId: input.runId,
          legalEntityId: run.legalEntityId,
          kind: 'register_xlsx',
          typeKey: DOC_TYPES.register,
          access: FILE_ACCESS.output,
          title: `Salary register ${monthLabel(view.run.periodFrom)}`,
          fileName: `salary-register-${month}.xlsx`,
          mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          bytes,
          summary: {
            rows,
            ...(company.layoutId ? { layout: company.layoutId } : {}),
          },
        },
        deps,
      )
    ).documentId;
  } else {
    const [file] = (
      await s.tx
        .select()
        .from(payrollOutputFiles)
        .where(
          and(
            eq(payrollOutputFiles.runId, input.runId),
            eq(payrollOutputFiles.kind, 'register_pdf'),
          ),
        )
        .orderBy(asc(payrollOutputFiles.createdAt))
    ).slice(-1);
    if (!file) throw new ConflictError('errors.payrollOutputs.notReady');
    documentId = file.documentId;
    documentLayoutId = (file.summary as { layout?: string }).layout ?? null;
  }
  const link = await requestDownload(
    delegated(s, [FILE_ACCESS.output, 'documents.document.read', 'documents.sensitive.read']),
    documentId,
    {},
    deps,
  );
  await s.audit({
    action: 'payroll.register.downloaded',
    entityType: AUDIT.register,
    entityId: input.runId,
    metadata: { format: input.format, documentLayoutId },
  });
  return { url: link.url, fileName: link.fileName };
}

void NotFoundError;
void can;
