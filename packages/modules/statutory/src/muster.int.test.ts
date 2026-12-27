import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceLateDecisions,
  attendancePunches,
  employments,
  leaveLedgerEntries,
  leaveRequests,
  leaveLossOfPay,
  leaveAdjustments,
  roleAssignments,
  rolePermissions,
  roles,
  statutoryMusterFiles,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  approveRequest,
  loadActor,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { readDocument } from '@solarhr/core/documents';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import {
  confirmLateDeduction,
  correctionWindow,
  decideLateDeductions,
  dismissLateDeduction,
  lateReview,
  myMonth,
  openLateDeductions,
  recomputeForPeople,
  registerLateLedger,
  requestRegularisation,
  reverseLateDeduction,
  codeSetOn,
  saveCodeSet,
  setClockOverride,
  teamGrid,
  type DayCode,
} from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import {
  cancelLeave,
  periodBalances,
  leaveTaken,
  applyForLeave,
  balancesFor,
  ledgerFor,
  listLeaveTypes,
  registerLeaveSeams,
  requestAdjustment,
  runAccrual,
  setLeaveClockOverride,
} from '@solarhr/module-leave';
import {
  getPeriod,
  computePeriodOvertime,
  convertRemainingAbsences,
  payableDays,
  periodsFor,
  preCloseChecks,
  prepareClose,
  previewPayableDays,
  setPeriodCloseClockOverride,
  signOff,
} from '@solarhr/module-period-close';
import {
  addEmployeeLogin,
  addWorkedDay,
  createTeamFixture,
  seedPeriodCloseForTest,
  TEST_PERIOD,
  workingDays,
  type TeamFixture,
  type TeamKey,
} from '@solarhr/module-period-close/testing';
import { ruleRepository } from '@solarhr/module-rules';
import {
  MUSTER_FORMAT,
  downloadMuster,
  listMusterFiles,
  musterEntities,
  musterHtml,
  musterWorkbook,
  previewMuster,
  registerAttendanceBridge,
  registerLateCloseItems,
  requestMuster,
  runMusterSweep,
  saveMusterLayout,
  saveMusterNote,
  type MusterColumn,
  type MusterLayout,
} from './index';
import { MUSTER_MARGIN_MM } from './muster-render';
import { musterData } from './muster-data';
import type { MusterData } from './pure/muster';
import { pdfPages } from './pdf-pages';
import { seedStatutory } from './seed';

/*
 * The company muster, day codes, late arrivals and the correction window, on a team of invented
 * people and an attendance cycle from the 26th to the 25th (26 September to 25 October 2026). Every
 * date is fixed and the clocks are pinned to 28 October 2026, 10:00 in India.
 */

const gate = await databaseTestGate();
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const TODAY = '2026-10-28';
const NOW = ist(TODAY, '10:00');
const pin = (fn: (() => Date) | null) => {
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
};
const HOLIDAY = '2026-10-02';
const CL_DAY = '2026-10-06';
const HALF_DAY = '2026-10-07';
const LWP_DAY = '2026-10-08';
const SL_DAY = '2026-10-09';
const OD_DAY = '2026-10-13';
const ABSENT_DAY = '2026-10-14';
/** Late arrivals inside the cycle that the story closes. */
const LATE_IN_CYCLE = ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22'];

/** A company's codes, as an example the model must hold. */
/** A Friday, the weekend after it and the Monday. */
const SANDWICH = ['2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12'];

const CODES: DayCode[] = (
  [
    ['present', 'PR', 'On the job'],
    ['work_from_home', 'WH', 'Home working'],
    ['on_duty', 'FD', 'Field duty'],
    ['half_day', 'HD', 'Part day'],
    ['half_day_leave', 'HD', 'Part day'],
    ['absent', 'AB', 'Not in'],
    ['weekly_off', 'RD', 'Rest day'],
    ['holiday', 'PH', 'Public holiday'],
    ['optional_holiday', 'FH', 'Floating holiday'],
    ['comp_off', 'TL', 'Time in lieu'],
    ['leave', 'OL', 'Other leave'],
    ['leave_unpaid', 'NP', 'Unpaid days'],
    ['leave:EL', 'AL', 'Annual leave'],
    ['leave:SL', 'ML', 'Medical leave'],
    ['leave:CL', 'SH', 'Short leave'],
  ] as const
).map(([situation, code, name]) => ({ situation, code, name }));

const column = (
  source: MusterColumn['source'],
  heading: string,
  extra: Partial<MusterColumn> = {},
): MusterColumn => ({ source, heading, ...extra });
const note = (heading: string, field: string, extra: Partial<MusterColumn> = {}) =>
  column('note', heading, { field, carry: false, ...extra });
const total = (heading: string, ...codes: (string | [string, number])[]) =>
  column('total', heading, {
    codes: codes.map((c) =>
      typeof c === 'string' ? { code: c, weight: 1 } : { code: c[0], weight: c[1] },
    ),
  });

/** A company's muster as a layout, every word of it invented. */
const LAYOUT: MusterLayout = {
  format: MUSTER_FORMAT,
  titleLines: ['Site Attendance Sheet', 'Invented site, for tests'],
  documentNumber: 'DEMO-HR-ATT-01',
  revisionNumber: '03',
  paper: 'A3',
  parameters: [
    { source: 'cycle_start', label: 'Cycle opens' },
    { source: 'month', label: 'Pay month' },
    { source: 'attendance_start', label: 'Counting from' },
    { source: 'attendance_end', label: 'Counting to' },
    { source: 'cycle_days', label: 'Days in cycle' },
    { source: 'payroll_days', label: 'Days to pay' },
  ],
  dateFormat: 'DD-MMM-YY',
  dayHeading: 'DD-MMM',
  monthFormat: 'MMM-YY',
  payrollDays: { basis: 'cycle' },
  legend: { heading: 'Codes', codes: [] },
  statusWords: {
    live: 'Working',
    resigned: 'Serving notice',
    contract_end: 'Term ending',
    left: 'Gone',
    not_joined: 'Yet to start',
  },
  provisionalText: 'PROVISIONAL: period not closed',
  columns: [
    column('serial', 'No.'),
    column('employee_code', 'Staff code'),
    column('name', 'Person'),
    column('status', 'Standing'),
    column('join_date', 'Joined on'),
    column('exit_date', 'Final day'),
    column('division', 'Unit group'),
    column('leave_opening', 'SH start', { leaveTypes: ['CL'] }),
    column('leave_opening', 'TL start', { leaveTypes: ['CO'] }),
    column('leave_opening', 'AL start', { leaveTypes: ['EL'] }),
    column('leave_encashment', 'Days cashed', { leaveTypes: ['EL'] }),
    column('present', 'Days in'),
    column('absent_blank', 'Gaps'),
    column('leave_opening', 'Leave start', { leaveTypes: ['CL', 'SL', 'EL'] }),
    column('leave_credited', 'Leave earned', { leaveTypes: ['CL', 'SL', 'EL'] }),
    column('leave_taken', 'Leave used', { leaveTypes: ['CL', 'SL', 'EL'] }),
    column('leave_closing', 'Leave end', { leaveTypes: ['CL', 'SL', 'EL'] }),
    column('leave_without_pay', 'Unpaid'),
    column('payroll_days', 'Pay days'),
    column('lop_payroll', 'Unpaid for pay'),
    column('days', ''),
    note('Note', 'remarks'),
    note('Watched by', 'owner', { carry: true, fallback: 'reporting_manager' }),
    column('state_location', 'Place'),
    column('resignation_date', 'Resigned on'),
    note('Badge given', 'id_card', { carry: true }),
    note('Note', 'remarks_2'),
    total('On job', 'PR'),
    total('Field', 'FD'),
    total('Job+Field', 'PR', 'FD'),
    total('Rest', 'RD'),
    total('Holidays', 'PH'),
    total('Med+Short', 'ML', 'SH'),
    total('In lieu', 'TL'),
    total('Off days', 'RD', 'PH', 'TL', 'ML', 'SH'),
    total('Part days', 'HD'),
    total('Missed', 'AB'),
    total('All leave', 'ML', 'SH', 'AL', 'OL', ['HD', 0.5]),
    column('payable', 'To be paid'),
  ],
};

describe.skipIf(!gate.available)('company muster, late arrivals, correction window', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let fx: TeamFixture;
  let hr: Actor;
  let admin: Actor;
  const login = {} as Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'dev', Actor>;
  let periodId: string;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const approve = async (actor: Actor, entityId: string, now = NOW) => {
    const [approval] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entityId));
    return as(actor, (s) => approveRequest(s, approval!.id, { comment: null }, { now }));
  };
  const request = () => ({ legalEntityId: fx.entityId, periodId });
  const everyone = () => new Set(Object.values(fx.persons));
  /** The muster's rows as data, for a cycle and a day. */
  const rowsOf = async (period = periodId, now = NOW) =>
    (
      await as(hr, (s) =>
        musterData(
          s,
          {
            legalEntityId: fx.entityId,
            entityName: 'Test',
            periodId: period,
            layout: LAYOUT,
            visible: everyone(),
            encashmentFor: everyone(),
          },
          { now },
        ),
      )
    ).data;
  /** Across every row and balance: start + earned - used - paid out + other changes = end. */
  const addsUp = (sheet: MusterData) => {
    let balances = 0;
    for (const person of sheet.people)
      for (const code of Object.keys(person.opening)) {
        const across =
          person.opening[code]! +
          person.credited[code]! -
          (person.taken[code] ?? 0) -
          person.encashed![code]! +
          person.other[code]!;
        expect(across, `${person.name} ${code}`).toBe(person.closing[code]);
        balances += 1;
      }
    expect(balances).toBeGreaterThan(0);
  };
  /**
   * What was approved is what was debited, for every type that keeps a balance: "other changes"
   * must never be hiding a request and a ledger that disagree.
   */
  const debited = async (sheet: MusterData) => {
    const query = {
      from: sheet.from,
      to: sheet.to,
      personIds: sheet.people.map((x) => x.personId),
    };
    const [approved, statements, types] = await as(
      hr,
      async (s) =>
        [
          await leaveTaken(s, query),
          await periodBalances(s, query),
          await listLeaveTypes(s, { asOf: sheet.to }),
        ] as const,
    );
    // Every type that keeps a balance: those that accrue, comp off, rotation, and any the ledger
    // already has lines for.
    const tracked = [
      ...types
        .filter((x) => x.version?.accrues || ['comp_off', 'rotation'].includes(x.category))
        .map((x) => x.code),
      ...statements.filter((x) => x.typeCode !== 'LOP').map((x) => x.typeCode),
    ];
    const want: Record<string, number> = {};
    for (const d of approved.days)
      if (tracked.includes(d.typeCode))
        want[`${d.personId} ${d.typeCode}`] =
          (want[`${d.personId} ${d.typeCode}`] ?? 0) + d.milliDays;
    const got = Object.fromEntries(
      statements
        .filter((x) => tracked.includes(x.typeCode) && x.takenMilli !== 0)
        .map((x) => [`${x.personId} ${x.typeCode}`, x.takenMilli]),
    );
    expect(got).toEqual(want);
  };
  /**
   * For every person and type with a balance, "leave used" is that type's days on the sheet's own
   * grid, plus what late arrivals took from it in the cycle. Types without one are not counted.
   */
  const usedIsShown = (sheet: MusterData, late: Record<string, Record<string, number>> = {}) => {
    const full: Record<string, string> = { SH: 'CL', ML: 'SL', AL: 'EL', NP: 'LOP', OL: 'BL' };
    for (const person of sheet.people) {
      const shown: Record<string, number> = {};
      for (const code of person.days)
        if (code && full[code]) shown[full[code]] = (shown[full[code]] ?? 0) + 1000;
      // The fixture's one half day of leave is Asha's casual leave.
      const halves = person.days.filter((d) => d === 'HD').length;
      if (halves) shown['CL'] = (shown['CL'] ?? 0) + 500 * halves;
      expect(Object.keys(person.taken), person.name).toEqual(Object.keys(person.opening));
      for (const code of Object.keys(person.opening))
        expect(person.taken[code], `${person.name} ${code}`).toBe(
          (shown[code] ?? 0) + (late[person.personId]?.[code] ?? 0),
        );
    }
  };
  const preview = () =>
    as(hr, (s) => previewMuster(s, { ...request(), layoutKey: 'company' }, { now: NOW }));
  const punch = (key: TeamKey, date: string, from: string, to: string, kind = 'office') =>
    db()
      .insert(attendancePunches)
      .values(
        (
          [
            ['in', from],
            ['out', to],
          ] as const
        ).map(([direction, time]) => ({
          orgId: t.orgId,
          personId: fx.persons[key],
          punchedAt: ist(date, time),
          direction,
          kind,
          source: 'system',
          idempotencyKey: `muster:${key}:${date}:${direction}`,
        })),
      );
  /** Gives a login one more role: the actor that then has it, and how to take it away. */
  const alsoAs = async (actor: Actor, roleKey: string, scopeType: 'all' | 'team') => {
    const [role] = await db().select().from(roles).where(eq(roles.key, roleKey));
    const [held] = await db()
      .insert(roleAssignments)
      .values({
        orgId: t.orgId,
        userId: actor.userId!,
        roleId: role!.id,
        scopeType,
        effectiveFrom: '2020-01-01',
      })
      .returning({ id: roleAssignments.id });
    return {
      actor: await loadActor(db(), { orgId: t.orgId, userId: actor.userId! }),
      end: () => db().delete(roleAssignments).where(eq(roleAssignments.id, held!.id)),
    };
  };
  /** Ends the rule version in force and adds a changed one from a date, as the rules studio would. */
  const changePolicy = (packKey: string, from: string, values: Record<string, unknown>) =>
    as(systemActor(t.orgId), async (s) => {
      const repo = ruleRepository(s);
      const current = (await repo.listVersions({ statuses: ['approved'] }))
        .filter((v) => v.packKey === packKey)
        .at(-1)!;
      const before = new Date(`${from}T00:00:00Z`);
      before.setUTCDate(before.getUTCDate() - 1);
      await repo.saveVersion({ ...current, effectiveTo: before.toISOString().slice(0, 10) });
      await repo.saveVersion({
        ...current,
        id: `${packKey}:test:${from.replaceAll('-', '')}`,
        effectiveFrom: from,
        values: { ...current.values, ...values },
      } as typeof current);
    });
  const lookup = (dimensions: string[], result: string, value: string) => ({
    kind: 'lookup',
    dimensions,
    result,
    rows: [],
    default: value,
  });
  const typeId = async (code: string) =>
    (await as(hr, (s) => listLeaveTypes(s, { asOf: TODAY }))).find((x) => x.code === code)!.id;

  /** The rendered sheet: every row as its cell texts, and the print header. */
  const render = async (view: Awaited<ReturnType<typeof preview>>) => {
    const book = new ExcelJS.Workbook();
    const bytes = await musterWorkbook(view.document);
    await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
    const sheet = book.worksheets[0]!;
    const rows: string[][] = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell) => {
        // A merged cell repeats its master's value: keep it once.
        cells.push(cell.isMerged && cell.master.address !== cell.address ? '' : cell.text);
      });
      rows.push(cells);
    });
    const heading = rows.findIndex((r) => r[0] === 'No.');
    const headings = rows[heading]!;
    const person = (code: string) => rows.slice(heading + 1).find((r) => r[1] === code)!;
    const value = (code: string, name: string, nth = 0) =>
      person(code)[headings.flatMap((h, i) => (h === name ? [i] : []))[nth]!] ?? '';
    return { sheet, rows, headings, person, value, above: rows.slice(0, heading) };
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedPeriodCloseForTest(t);
    await seedStatutory(t.client.db, t.orgId);
    registerLeaveSeams();
    registerAttendanceBridge();
    pin(() => NOW);
    fx = await createTeamFixture(db(), t.orgId, { prefix: 'MUS' });
    // Dev left on 20 October.
    await db()
      .update(employments)
      .set({ endDate: '2026-10-20' })
      .where(eq(employments.personId, fx.persons.dev));
    for (const key of ['director', 'head', 'lead'] as const)
      login[key] = await addEmployeeLogin(t, {
        name: fx.names[key],
        personId: fx.persons[key],
        roleKey: 'hiring_manager',
      });
    for (const key of ['asha', 'bala', 'dev'] as const)
      login[key] = await addEmployeeLogin(t, {
        name: fx.names[key],
        personId: fx.persons[key],
        roleKey: 'employee',
      });
    hr = await t.actor('hradmin');
    admin = await t.actor('admin');
    await as(hr, (s) => runAccrual(s, { from: '2026-01-01', to: TODAY }, { now: NOW }));

    const skip: Partial<Record<TeamKey, string[]>> = {
      asha: [CL_DAY, HALF_DAY, SL_DAY, OD_DAY, ABSENT_DAY],
      bala: [LWP_DAY],
      director: LATE_IN_CYCLE,
      dev: SANDWICH.filter((date) => date === SANDWICH[0] || date === SANDWICH[3]),
    };
    for (const key of ['director', 'head', 'lead', 'asha', 'bala', 'chetan', 'dev'] as const) {
      for (const date of workingDays(TEST_PERIOD.from, TEST_PERIOD.to, [HOLIDAY])) {
        if (key === 'chetan' && date < '2026-10-12') continue;
        if (key === 'dev' && date > '2026-10-20') continue;
        if (skip[key]?.includes(date)) continue;
        await addWorkedDay(db(), t.orgId, fx.persons[key], date);
      }
    }
    for (const date of LATE_IN_CYCLE) await punch('director', date, '10:30', '18:30');
    await punch('asha', HALF_DAY, '13:00', '18:00');
    await punch('asha', OD_DAY, '09:00', '18:00', 'on_duty');

    // Leave, asked for before the day and approved by the lead.
    const early = ist('2026-10-01', '10:00');
    setLeaveClockOverride(() => early);
    const apply = async (
      who: 'asha' | 'bala',
      code: string,
      date: string,
      portion: 'full' | 'first_half' = 'full',
    ) => {
      const leaveTypeId = await typeId(code);
      const made = await as(login[who], (s) =>
        applyForLeave(
          s,
          {
            leaveTypeId,
            fromDate: date,
            toDate: date,
            startPortion: portion,
            endPortion: portion,
            reason: 'Family matter at home.',
          },
          { now: early },
        ),
      );
      await approve(login.lead, made.id, early);
    };
    await apply('asha', 'CL', CL_DAY);
    await apply('asha', 'CL', HALF_DAY, 'first_half');
    await apply('asha', 'SL', SL_DAY);
    await apply('bala', 'LOP', LWP_DAY);
    // Bereavement leave from a Friday to a Monday, the weekend counted as the sandwich rule would.
    const bereavement = await typeId('BL');
    const sandwiched = await as(login.dev, (s) =>
      applyForLeave(
        s,
        {
          leaveTypeId: bereavement,
          fromDate: SANDWICH[0]!,
          toDate: SANDWICH[3]!,
          startPortion: 'full',
          endPortion: 'full',
          reason: 'A death in the family.',
        },
        { now: early },
      ),
    );
    // Dev sits under a vacant seat, so the head decides.
    await approve(login.head, sandwiched.id, early);
    const [asked] = await db()
      .select()
      .from(leaveRequests)
      .where(eq(leaveRequests.id, sandwiched.id));
    await db()
      .update(leaveRequests)
      // The breakdown is what says which days count; the days asked for stay as they were.
      .set({ breakdown: asked!.breakdown.map((d) => ({ ...d, portion: 'full', milliDays: 1000 })) })
      .where(eq(leaveRequests.id, sandwiched.id));
    pin(() => NOW);

    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    periodId = period!.id;
    await as(hr, (s) => saveCodeSet(s, { effectiveFrom: '2026-01-01', codes: CODES }));
    await as(hr, (s) =>
      saveMusterLayout(s, { key: 'company', name: 'Company muster', definition: LAYOUT }),
    );
  }, 600_000);
  afterAll(async () => {
    pin(null);
    registerAttendanceBridge();
    await store?.cleanup();
    await t?.drop();
  });

  describe('the muster', () => {
    const dates: string[] = [];
    for (
      let d = new Date('2026-09-26T00:00:00Z');
      dates.length < 30;
      d.setUTCDate(d.getUTCDate() + 1)
    )
      dates.push(d.toISOString().slice(0, 10));
    const working = new Set(workingDays(TEST_PERIOD.from, TEST_PERIOD.to, [HOLIDAY]));
    const offCode = (date: string) => (date === HOLIDAY ? 'PH' : working.has(date) ? null : 'RD');
    const special: Record<string, string> = {
      [CL_DAY]: 'SH',
      [HALF_DAY]: 'HD',
      [SL_DAY]: 'ML',
      [OD_DAY]: 'FD',
      [ABSENT_DAY]: 'AB',
    };
    const ashaDays = dates.map((d) => offCode(d) ?? special[d] ?? 'PR');
    const dayHeadings = dates.map((d) => {
      const month = d.slice(5, 7) === '09' ? 'Sep' : 'Oct';
      return `${d.slice(8)}-${month}`;
    });

    it('has the header, parameter block and legend of the company’s form', async () => {
      const view = await preview();
      const sheet = await render(view);
      const flat = sheet.above.map((r) => r.filter(Boolean));
      expect(flat[0]).toEqual(['MUS Demo Close Private Limited', 'Doc No: DEMO-HR-ATT-01']);
      expect(flat[1]).toEqual(['Site Attendance Sheet', 'Rev No: 03']);
      expect(flat[2]).toEqual(['Invented site, for tests']);
      expect(flat[3]).toEqual(['PROVISIONAL: period not closed']);
      expect(flat.slice(4, 10)).toEqual([
        ['Cycle opens', '26-Sep-26'],
        ['Pay month', 'Oct-26'],
        ['Counting from', '26-Sep-26'],
        ['Counting to', '25-Oct-26'],
        ['Days in cycle', '30'],
        ['Days to pay', '30'],
      ]);
      const legend = flat.slice(10).flat();
      expect(legend).toEqual([
        'Codes',
        'PR = On the job',
        'WH = Home working',
        'FD = Field duty',
        'HD = Part day',
        'AB = Not in',
        'RD = Rest day',
        'PH = Public holiday',
        'FH = Floating holiday',
        'TL = Time in lieu',
        'OL = Other leave',
        'NP = Unpaid days',
        'AL = Annual leave',
        'ML = Medical leave',
        'SH = Short leave',
      ]);
      // "Page n of m" is in the print header, on the right, with the document control values.
      expect(sheet.sheet.headerFooter.oddHeader).toContain('Doc No: DEMO-HR-ATT-01');
      expect(sheet.sheet.headerFooter.oddHeader).toContain('Rev No: 03');
      expect(sheet.sheet.headerFooter.oddHeader).toContain('Page &P of &N');
    });

    it('has the company’s columns in order, with one per date of the cycle', async () => {
      const sheet = await render(await preview());
      const before = LAYOUT.columns.findIndex((c) => c.source === 'days');
      expect(sheet.headings).toEqual([
        ...LAYOUT.columns.slice(0, before).map((c) => c.heading),
        ...dayHeadings,
        ...LAYOUT.columns.slice(before + 1).map((c) => c.heading),
      ]);
    });

    it('lists everyone employed in the cycle, before any pay run, with their days in codes', async () => {
      const sheet = await render(await preview());
      expect(sheet.rows.filter((r) => /^MUS\d{3}$/.test(r[1] ?? ''))).toHaveLength(7);
      const at = sheet.headings.indexOf(dayHeadings[0]!);
      expect(sheet.person('MUS004').slice(at, at + 30)).toEqual(ashaDays);
      expect(sheet.person('MUS005')[at + dates.indexOf(LWP_DAY)]).toBe('NP');
      // The joiner has nothing before the joining day, the leaver nothing after the last.
      const chetan = sheet.person('MUS006').slice(at, at + 30);
      expect(chetan.slice(0, dates.indexOf('2026-10-12')).every((c) => c === '')).toBe(true);
      expect(chetan[dates.indexOf('2026-10-12')]).toBe('PR');
      const dev = sheet.person('MUS007').slice(at, at + 30);
      expect(dev.slice(dates.indexOf('2026-10-21')).every((c) => c === '')).toBe(true);
    });

    it('shows status, joining and leaving only where they apply, and the free columns', async () => {
      const sheet = await render(await preview());
      expect(sheet.value('MUS004', 'No.')).toBe('4');
      expect(sheet.value('MUS004', 'Person')).toBe(fx.names.asha);
      expect(sheet.value('MUS004', 'Standing')).toBe('Working');
      expect(sheet.value('MUS004', 'Joined on')).toBe('');
      expect(sheet.value('MUS006', 'Joined on')).toBe('12-Oct-26');
      expect(sheet.value('MUS007', 'Standing')).toBe('Gone');
      expect(sheet.value('MUS007', 'Final day')).toBe('20-Oct-26');
      expect(sheet.value('MUS004', 'Final day')).toBe('');
      expect(sheet.value('MUS004', 'Unit group')).not.toBe('');
      expect(sheet.value('MUS004', 'Place')).toContain(' - ');
      expect(sheet.value('MUS004', 'Watched by')).toBe(fx.names.lead);
      expect(sheet.value('MUS004', 'Note')).toBe('');
      const asha = fx.persons.asha;
      for (const [field, value] of [
        ['remarks', 'On the north site'],
        ['id_card', 'Yes'],
        ['remarks_2', 'Checked'],
      ] as const)
        await as(hr, (s) => saveMusterNote(s, { ...request(), personId: asha, field, value }));
      const after = await render(await preview());
      expect(after.value('MUS004', 'Note')).toBe('On the north site');
      expect(after.value('MUS004', 'Note', 1)).toBe('Checked');
      expect(after.value('MUS004', 'Badge given')).toBe('Yes');
    });

    it('adds up the leave columns from the ledger and the totals from the codes', async () => {
      // Two days of Meera's earned leave, paid instead of taken, left the balance in this cycle.
      const before = await render(await preview());
      const earned = await typeId('EL');
      await db().insert(leaveLedgerEntries).values({
        orgId: t.orgId,
        personId: fx.persons.director,
        leaveTypeId: earned,
        kind: 'debit',
        milliDays: -2000,
        effectiveOn: '2026-10-05',
        sourceType: 'encashment',
        sourceId: randomUUID(),
        idempotencyKey: 'muster-test-encashment',
      });
      const sheet = await render(await preview());
      expect(before.value('MUS001', 'Days cashed')).toBe('0');
      expect(sheet.value('MUS001', 'Days cashed')).toBe('2');
      expect(Number(sheet.value('MUS001', 'Leave end'))).toBe(
        Number(before.value('MUS001', 'Leave end')) - 2,
      );
      const balance = async (code: string, upTo: (date: string) => boolean) => {
        const leaveTypeId = await typeId(code);
        const lines = await as(hr, (s) => ledgerFor(s, { personId: fx.persons.asha, leaveTypeId }));
        return lines.filter((l) => upTo(l.effectiveOn)).reduce((n, l) => n + l.milliDays, 0) / 1000;
      };
      const opening = (code: string) => balance(code, (d) => d < TEST_PERIOD.from);
      const closing = (code: string) => balance(code, (d) => d <= TEST_PERIOD.to);
      expect(sheet.value('MUS004', 'SH start')).toBe(String(await opening('CL')));
      expect(sheet.value('MUS004', 'AL start')).toBe(String(await opening('EL')));
      const started = (await opening('CL')) + (await opening('SL')) + (await opening('EL'));
      const ended = (await closing('CL')) + (await closing('SL')) + (await closing('EL'));
      expect(sheet.value('MUS004', 'Leave start')).toBe(String(started));
      expect(sheet.value('MUS004', 'Leave end')).toBe(String(ended));
      expect(sheet.value('MUS004', 'Leave used')).toBe('2.5');
      // What was earned in the cycle is what the other three leave over.
      expect(Number(sheet.value('MUS004', 'Leave earned'))).toBe(ended - started + 2.5);

      const count = (...codes: string[]) => ashaDays.filter((c) => codes.includes(c)).length;
      const worked = count('PR');
      const headings = [
        'On job',
        'Field',
        'Job+Field',
        'Rest',
        'Holidays',
        'Med+Short',
        'In lieu',
        'Off days',
        'Part days',
        'Missed',
        'All leave',
      ];
      expect(Object.fromEntries(headings.map((h) => [h, sheet.value('MUS004', h)]))).toEqual({
        'On job': String(worked),
        Field: '1',
        'Job+Field': String(worked + 1),
        Rest: String(count('RD')),
        Holidays: '1',
        'Med+Short': '2',
        'In lieu': '0',
        'Off days': String(count('RD') + 1 + 2),
        'Part days': '1',
        Missed: '1',
        'All leave': '2.5',
      });
      expect(sheet.value('MUS004', 'Days in')).toBe(String(worked + 1 + 0.5));
      expect(sheet.value('MUS004', 'Gaps')).toBe('1');
      expect(sheet.value('MUS005', 'Unpaid')).toBe('1');

      const whole = await rowsOf();
      addsUp(whole);
      usedIsShown(whole);
      await debited(whole);
      // Leave without a balance (bereavement, unpaid) shows on the grid and is not "used". The
      // weekend the bereavement leave counted shows as leave.
      const dev = whole.people.find((p) => p.personId === fx.persons.dev)!;
      expect(SANDWICH.map((d) => dev.days[whole.dates.indexOf(d)])).toEqual([
        'OL',
        'OL',
        'OL',
        'OL',
      ]);
      expect(dev.taken).not.toHaveProperty('BL');
      const bala = whole.people.find((p) => p.personId === fx.persons.bala)!;
      expect(bala.days[whole.dates.indexOf(LWP_DAY)]).toBe('NP');
      expect(bala.taken).not.toHaveProperty('LOP');
      // Before those days have come, approved leave already shows.
      const early = await rowsOf(periodId, ist('2026-10-05', '10:00'));
      usedIsShown(early);
      const ahead = early.people.find((p) => p.personId === fx.persons.dev)!;
      expect(SANDWICH.map((d) => ahead.days[early.dates.indexOf(d)])).toEqual([
        'OL',
        'OL',
        'OL',
        'OL',
      ]);

      // A layout whose leave columns name no types adds up the same way: unpaid and bereavement
      // days are in no balance column.
      const unnamed: MusterLayout = {
        ...LAYOUT,
        columns: [
          column('serial', 'No.'),
          column('employee_code', 'Staff code'),
          column('leave_opening', 'S'),
          column('leave_credited', 'C'),
          column('leave_taken', 'U'),
          column('leave_encashment', 'P'),
          column('leave_other', 'O'),
          column('leave_closing', 'E'),
        ],
      };
      const plain = await render(
        await as(hr, (s) => previewMuster(s, { ...request(), definition: unnamed }, { now: NOW })),
      );
      for (const code of ['MUS001', 'MUS004', 'MUS005', 'MUS007']) {
        const at = (heading: string) => Number(plain.value(code, heading));
        expect(at('S') + at('C') - at('U') - at('P') + at('O'), code).toBe(at('E'));
      }
    });

    it('adds up across a leave year’s end, on a cycle from the 26th to the 25th', async () => {
      const earned = await typeId('EL');
      const entry = (kind: string, milliDays: number, effectiveOn: string, sourceType: string) => ({
        orgId: t.orgId,
        personId: fx.persons.head,
        leaveTypeId: earned,
        kind,
        milliDays,
        effectiveOn,
        sourceType,
        sourceId: randomUUID(),
        idempotencyKey: `muster-test-year-end-${kind}`,
      });
      // The old year's lapse on its last day, then a manual change and days paid out.
      await db()
        .insert(leaveLedgerEntries)
        .values([
          entry('expiry', -3000, '2026-03-31', 'year_end'),
          entry('adjustment', -500, '2026-04-06', 'adjustment'),
          entry('debit', -1000, '2026-04-08', 'encashment'),
        ]);
      const [april] = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: '2026-04-01', to: '2026-04-01' }),
      );
      expect(april).toMatchObject({ fromDate: '2026-03-26', toDate: '2026-04-25' });
      const sheet = await rowsOf(april!.id);
      const head = sheet.people.find((p) => p.personId === fx.persons.head)!;
      expect(head.other['EL']).toBe(-3500);
      expect(head.encashed!['EL']).toBe(1000);
      addsUp(sheet);
      await debited(sheet);
    });

    it('takes days, loss of pay and payable days from period close, before and after it', async () => {
      const expected = async (closed: boolean) => {
        const result = closed
          ? await as(admin, (s) => payableDays(s, { periodId }))
          : await as(admin, (s) => previewPayableDays(s, { periodId }, { now: NOW }));
        return new Map(result.people.map((x) => [x.personId, x]));
      };
      const check = async (closed: boolean) => {
        const view = await preview();
        const sheet = await render(view);
        const figures = await expected(closed);
        expect(figures.size).toBe(7);
        for (const [key, code] of [
          ['asha', 'MUS004'],
          ['bala', 'MUS005'],
          ['chetan', 'MUS006'],
          ['dev', 'MUS007'],
        ] as const) {
          const f = figures.get(fx.persons[key])!;
          expect(sheet.value(code, 'To be paid'), key).toBe(f.paidDays);
          expect(sheet.value(code, 'Unpaid for pay'), key).toBe(f.lopDays);
          expect(sheet.value(code, 'Pay days'), key).toBe(f.daysEmployed);
        }
        return view;
      };
      const before = await check(false);
      expect(before.document.provisional).toBe('PROVISIONAL: period not closed');
      // Unpaid leave is not payable.
      expect((await expected(false)).get(fx.persons.bala)!.paidDays).toBe('29');

      const converted = await as(hr, (s) =>
        convertRemainingAbsences(s, { periodId, reason: 'Absent without leave.' }, { now: NOW }),
      );
      expect(converted).toEqual({ converted: 1, failed: 0 });
      await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
      for (const who of ['lead', 'head', 'director'] as const)
        await as(login[who], (s) => signOff(s, { periodId }, { now: NOW }));
      await as(hr, (s) => signOff(s, { periodId, groupKey: 'hr' }, { now: NOW }));
      // The director's late arrivals of the cycle cost a deduction nobody has decided.
      const remove = registerLateCloseItems();
      const open = await as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }));
      expect(open.checks.find((c) => c.key === 'late_deductions_open')).toMatchObject({
        count: 1,
        items: [{ personId: fx.persons.director, date: '2026-10-22' }],
      });
      await expect(as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }))).rejects.toThrow();
      // Someone who may see late arrivals only for their own team learns how many, not who.
      const executive = await alsoAs(login.lead, 'hr_executive', 'team');
      try {
        const seen = await as(executive.actor, (s) =>
          preCloseChecks(s, { periodId }, { now: NOW }),
        );
        expect(seen.checks.find((c) => c.key === 'late_deductions_open')).toMatchObject({
          count: 1,
          items: [],
        });
      } finally {
        await executive.end();
      }
      // Closed without the check, as a period closed before it existed was.
      remove();
      const close = await as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }));
      await approve(admin, close.id);

      const after = await check(true);
      expect(after.document.provisional).toBeNull();
      expect((await expected(true)).get(fx.persons.asha)!.paidDays).toBe('29');
    });

    it('applies a code set from its date only, and takes a new one only for later days', async () => {
      // The one saved set starts on 1 January: the day before keeps the default codes.
      expect(await as(hr, (s) => codeSetOn(s, '2025-12-31'))).toBeNull();
      const save = (effectiveFrom: string) =>
        as(hr, (s) => saveCodeSet(s, { effectiveFrom, codes: CODES }));
      await expect(save('2026-01-01')).rejects.toThrow('errors.attendance.versionOrder');
      // The cycle is closed by now: no new version may rewrite it.
      await expect(save(TEST_PERIOD.to)).rejects.toThrow('errors.attendance.codesClosed');
    });

    it('is made as a restricted Excel file, and queued as a PDF', async () => {
      const deps = { store: store.store };
      const excel = await as(hr, (s) =>
        requestMuster(s, { ...request(), layoutKey: 'company', format: 'xlsx' }, deps, {
          now: NOW,
        }),
      );
      expect(excel).toMatchObject({ status: 'ready', rows: 7, provisional: false });
      const pdf = await as(hr, (s) =>
        requestMuster(s, { ...request(), layoutKey: 'company', format: 'pdf' }, deps, {
          now: NOW,
        }),
      );
      expect(pdf.status).toBe('queued');

      // A login that may make musters and see only its own days paid out.
      const [role] = await db()
        .insert(roles)
        .values({ orgId: t.orgId, key: 'muster_only', name: 'Muster only' })
        .returning({ id: roles.id });
      await db()
        .insert(rolePermissions)
        .values({ orgId: t.orgId, roleId: role!.id, permission: 'statutory.muster.read' });
      const list = (actor: Actor) =>
        as(actor, (s) => listMusterFiles(s, { legalEntityId: fx.entityId }));
      const own = await alsoAs(login.lead, 'muster_only', 'all');
      try {
        const sheet = await render(
          await as(own.actor, (s) =>
            previewMuster(s, { ...request(), layoutKey: 'company' }, { now: NOW }),
          ),
        );
        expect(sheet.value('MUS003', 'Days cashed')).toBe('0');
        expect(sheet.value('MUS001', 'Days cashed')).toBe('');
        // HR's two files show others' days paid out: kept back, and said to be.
        expect(await list(own.actor)).toEqual({ files: [], withheld: 2 });
        await expect(
          as(own.actor, (s) => downloadMuster(s, { fileId: excel.id }, deps)),
        ).rejects.toBeInstanceOf(NotFoundError);
        // What they made themselves they can always find and open.
        const mine = await as(own.actor, (s) =>
          requestMuster(s, { ...request(), layoutKey: 'company', format: 'xlsx' }, deps, {
            now: NOW,
          }),
        );
        const listed = await list(own.actor);
        expect(listed.files.map((f) => f.id)).toEqual([mine.id]);
        expect(listed.withheld).toBe(2);
        await expect(
          as(own.actor, (s) => downloadMuster(s, { fileId: mine.id }, deps)),
        ).resolves.toMatchObject({ fileName: expect.any(String) });
      } finally {
        await own.end();
      }
      // HR still has all three, their own two and the one made above.
      const all = await list(hr);
      expect(all.files).toHaveLength(3);
      expect(all.withheld).toBe(0);

      await expect(
        as(login.asha, (s) => previewMuster(s, { ...request(), layoutKey: 'company' })),
      ).rejects.toBeInstanceOf(AccessDeniedError);
    });

    it('draws the PDF with its header, block, legend, columns, codes, totals and page numbers', async () => {
      const renderer = createChromiumPdfRenderer();
      try {
        const swept = await runMusterSweep(db(), { deps: { store: store.store, renderer } });
        expect(swept).toEqual({ rendered: 1, failed: 0 });
      } finally {
        await renderer.close();
      }
      const [file] = await db()
        .select()
        .from(statutoryMusterFiles)
        .where(
          and(eq(statutoryMusterFiles.format, 'pdf'), eq(statutoryMusterFiles.status, 'ready')),
        );
      const { bytes } = await as(systemActor(t.orgId), (s) =>
        readDocument(s, file!.documentId!, {}, { store: store.store }),
      );
      const pages = await pdfPages(bytes);
      // Words wrap inside narrow cells, so everything is compared without its spaces.
      const bare = (text: string) => text.replace(/\s+/g, '');
      const all = bare(pages.map((p) => p.text).join(' '));
      const has = (text: string) => expect(all).toContain(bare(text));

      expect(pages.flatMap((p) => p.outside)).toEqual([]);
      // A3 landscape (1191 by 842 points), and words and dates printed whole, not letter by letter.
      for (const page of pages) {
        expect(Math.round(page.width)).toBeGreaterThan(1180);
        expect(Math.round(page.height)).toBeLessThan(850);
      }
      const words = pages.map((p) => p.text).join(' ');
      for (const word of ['Asha', 'Pillai', 'MUS004', 'Unit', 'Days', '26-Sep', '25-Oct'])
        expect(words).toContain(word);
      // Each sheet says which document and page it is, and says it once.
      pages.forEach((page, i) => {
        for (const line of [
          'Doc No: DEMO-HR-ATT-01',
          'Rev No: 03',
          `Page ${i + 1} of ${pages.length}`,
        ])
          expect(bare(page.text).split(bare(line)).length - 1, `${line}, sheet ${i + 1}`).toBe(1);
      });
      has('MUS Demo Close Private Limited');
      for (const line of LAYOUT.titleLines) has(line);
      for (const [label, value] of [
        ['Cycle opens', '26-Sep-26'],
        ['Pay month', 'Oct-26'],
        ['Counting from', '26-Sep-26'],
        ['Counting to', '25-Oct-26'],
        ['Days in cycle', '30'],
        ['Days to pay', '30'],
      ])
        has(`${label} ${value}`);
      for (const entry of CODES) has(`${entry.code} = ${entry.name}`);
      const view = await preview();
      // The sheets carry the columns in the company's order; the first ones are repeated on each.
      const inOrder = (from: number, parts: readonly (string | number)[]) =>
        parts.reduce<number>((at, part) => {
          const found = all.indexOf(bare(String(part)), at);
          expect(found, String(part)).toBeGreaterThanOrEqual(0);
          return found + bare(String(part)).length;
        }, from);
      inOrder(0, view.document.headings);
      const asha = view.document.rows.find((r) => r[1] === 'MUS004')!;
      inOrder(
        all.indexOf(bare(`${asha[0]}${asha[1]}`)),
        asha.filter((cell) => cell !== ''),
      );
      has(ashaDays.join(''));
      // Her totals, by their headings' order at the end of the row.
      has(asha.slice(-5).join(''));
      expect(all.split('MUS004').length - 1).toBeGreaterThanOrEqual(2);
    });

    it('prints on A4 only when the date columns are day numbers', async () => {
      await expect(
        as(hr, (s) =>
          saveMusterLayout(s, {
            key: 'small',
            name: 'On A4',
            definition: { ...LAYOUT, paper: 'A4' },
          }),
        ),
      ).rejects.toThrow('errors.statutory.musterInvalid');
      const view = await as(hr, (s) =>
        previewMuster(
          s,
          { ...request(), definition: { ...LAYOUT, paper: 'A4', dayHeading: 'D' } },
          { now: NOW },
        ),
      );
      const renderer = createChromiumPdfRenderer();
      try {
        const pages = await pdfPages(
          await renderer.render({
            html: musterHtml(view.document, renderer.fontCss),
            header: { right: ['A4'] },
            page: { size: 'A4', orientation: 'landscape', marginMm: MUSTER_MARGIN_MM },
          }),
        );
        expect(pages.flatMap((p) => p.outside)).toEqual([]);
        for (const page of pages) expect(Math.round(page.width)).toBeLessThan(850);
        // One sheet carries all thirty day numbers in a row.
        const row = view.document.headings
          .filter((_h, i) => view.document.kinds[i] === 'day')
          .join('');
        expect(pages.some((p) => p.text.replace(/\s+/g, '').includes(row))).toBe(true);
      } finally {
        await renderer.close();
      }
    });

    it('holds only the people a scoped HR executive may see, and tells nothing of the rest', async () => {
      const deps = { store: store.store };
      const everyone = await as(hr, (s) => listMusterFiles(s, { legalEntityId: fx.entityId }));
      // The lead is also made an HR executive for their own team.
      const scoped = await alsoAs(login.lead, 'hr_executive', 'team');
      try {
        const entities = await as(scoped.actor, (s) => musterEntities(s));
        expect(entities.map((e) => e.id)).toEqual([fx.entityId]);
        const view = await as(scoped.actor, (s) =>
          previewMuster(s, { ...request(), layoutKey: 'company' }, { now: NOW }),
        );
        const codes = view.document.rows.map((r) => r[1]);
        expect(codes).toEqual(expect.arrayContaining(['MUS004', 'MUS005', 'MUS006']));
        for (const other of ['MUS001', 'MUS002', 'MUS007']) expect(codes).not.toContain(other);
        const sheet = await render(view);
        expect(sheet.rows.flat()).not.toContain(fx.names.dev);
        // The file made of everyone is neither listed nor opened.
        expect(await as(scoped.actor, (s) => listMusterFiles(s, request()))).toEqual({
          files: [],
          withheld: 0,
        });
        await expect(
          as(scoped.actor, (s) => downloadMuster(s, { fileId: everyone.files.at(-1)!.id }, deps)),
        ).rejects.toBeInstanceOf(NotFoundError);
        const own = await as(scoped.actor, (s) =>
          requestMuster(s, { ...request(), layoutKey: 'company', format: 'xlsx' }, deps, {
            now: NOW,
          }),
        );
        expect(own.rows).toBe(codes.length);
        const listed = await as(scoped.actor, (s) => listMusterFiles(s, request()));
        expect(listed.files.map((f) => f.id)).toEqual([own.id]);
        await expect(
          as(scoped.actor, (s) =>
            saveMusterNote(s, {
              ...request(),
              personId: fx.persons.dev,
              field: 'remarks',
              value: 'Not theirs',
            }),
          ),
        ).rejects.toBeInstanceOf(NotFoundError);
      } finally {
        await scoped.end();
      }
    });

    it('shows the company’s codes on the attendance screens', async () => {
      const mine = await as(login.asha, (s) => myMonth(s, { month: '2026-10' }, { now: NOW }));
      expect(mine.codes?.byDate[CL_DAY]).toEqual({ code: 'SH', name: 'Short leave' });
      expect(mine.codes?.byDate[HALF_DAY]?.code).toBe('HD');
      const grid = await as(login.lead, (s) =>
        teamGrid(s, { from: CL_DAY, to: OD_DAY }, { now: NOW }),
      );
      const asha = grid.people.find((p) => p.personId === fx.persons.asha)!;
      expect(asha.cells[SL_DAY]).toMatchObject({ code: 'ML', codeName: 'Medical leave' });
      expect(asha.cells[OD_DAY]?.code).toBe('FD');
    });
  });

  // September 2026: Tuesday the 1st to Friday the 4th, then the next week.
  describe('late arrivals', () => {
    const lateOn = async (key: TeamKey, ...dates: string[]) => {
      for (const date of dates) await punch(key, date, '10:30', '18:30');
      await as(hr, (s) =>
        recomputeForPeople(
          s,
          { personIds: [fx.persons[key]], from: dates[0]!, to: dates.at(-1)! },
          { now: NOW },
        ),
      );
    };
    const review = async (key: TeamKey, month = '2026-09', actor = hr) =>
      (await as(actor, (s) => lateReview(s, { month, personId: fx.persons[key] }, { now: NOW })))
        .people[0];
    const clBalance = async (key: TeamKey) =>
      (await as(hr, (s) => balancesFor(s, { personId: fx.persons[key], asOf: TODAY }))).find(
        (b) => b.code === 'CL',
      )!.balanceMilli;

    it('keeps each month to itself', async () => {
      // The demo rule: two free, every two more cost half a day of casual leave.
      await lateOn('bala', '2026-08-31');
      await lateOn('bala', '2026-09-01', '2026-09-02', '2026-09-03');
      expect((await review('bala', '2026-08'))!.arrivals).toHaveLength(1);
      const three = (await review('bala'))!;
      expect(three.arrivals.map((a) => a.state)).toEqual([
        'within_allowance',
        'within_allowance',
        'counted',
      ]);
      expect(three.deductions).toEqual([]);
    });

    it('proposes a deduction and takes nothing until a manager confirms it', async () => {
      await lateOn('bala', '2026-09-04');
      const before = await clBalance('bala');
      const person = (await review('bala'))!;
      expect(person.deductions).toEqual([
        expect.objectContaining({
          ordinal: 1,
          date: '2026-09-04',
          arrivalDates: ['2026-09-03', '2026-09-04'],
          status: 'proposed',
          leaveMilli: 500,
          lopMilli: 0,
          blocked: null,
        }),
      ]);
      expect(await clBalance('bala')).toBe(before);
      await expect(
        as(login.bala, (s) =>
          confirmLateDeduction(s, { personId: fx.persons.bala, month: '2026-09', ordinal: 1 }),
        ),
      ).rejects.toBeInstanceOf(AccessDeniedError);
      await as(login.lead, (s) =>
        confirmLateDeduction(
          s,
          { personId: fx.persons.bala, month: '2026-09', ordinal: 1 },
          { now: NOW },
        ),
      );
      const [decision] = await db()
        .select()
        .from(attendanceLateDecisions)
        .where(eq(attendanceLateDecisions.personId, fx.persons.bala));
      expect(decision).toMatchObject({ decision: 'confirmed', leaveMilli: 500, lopMilli: 0 });
      const [adjustment] = await db()
        .select()
        .from(leaveAdjustments)
        .where(eq(leaveAdjustments.id, decision!.leaveAdjustmentId!));
      expect(adjustment).toMatchObject({ milliDays: -500, status: 'pending' });
      // The leave module's own second person decides the balance change.
      await approve(hr, adjustment!.id);
      expect(await clBalance('bala')).toBe(before - 500);
      // The muster of the cycle the debit is dated in counts it as leave used.
      const [next] = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: TODAY, to: TODAY }),
      );
      const sheet = await rowsOf(next!.id);
      const bala = sheet.people.find((p) => p.personId === fx.persons.bala)!;
      expect(bala.taken['CL']).toBe(500);
      expect(bala.other['CL']).toBe(0);
      addsUp(sheet);
      usedIsShown(sheet, { [fx.persons.bala]: { CL: 500 } });
      await debited(sheet);

      // Given back in a later cycle: there it is a change to the balance, and nothing is "used".
      await as(hr, (s) =>
        reverseLateDeduction(
          s,
          {
            personId: fx.persons.bala,
            month: '2026-09',
            ordinal: 1,
            reason: 'Given back, for the test.',
          },
          { now: NOW },
        ),
      );
      const [given] = await db()
        .select()
        .from(attendanceLateDecisions)
        .where(eq(attendanceLateDecisions.personId, fx.persons.bala));
      const later = ist('2026-12-01', '10:00');
      pin(() => later);
      await approve(admin, given!.reversalAdjustmentId!, later);
      pin(() => NOW);
      const [december] = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: '2026-12-01', to: '2026-12-01' }),
      );
      const after = await rowsOf(december!.id, later);
      const back = after.people.find((p) => p.personId === fx.persons.bala)!;
      expect(back.taken['CL']).toBe(0);
      expect(back.other['CL']).toBe(500);
      addsUp(after);
      usedIsShown(after);
      await expect(
        as(login.lead, (s) =>
          confirmLateDeduction(
            s,
            { personId: fx.persons.bala, month: '2026-09', ordinal: 1 },
            { now: NOW },
          ),
        ),
      ).rejects.toThrow('errors.attendance.lateDecided');
    });

    it('withdraws the proposal once a day is corrected, and waits while the correction does', async () => {
      await lateOn('asha', '2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04');
      expect((await review('asha'))!.deductions).toHaveLength(1);
      const then = ist('2026-09-10', '10:00');
      const correction = await as(login.asha, (s) =>
        requestRegularisation(
          s,
          {
            workDate: '2026-09-04',
            kind: 'wrong_time',
            requestedIn: ist('2026-09-04', '09:00').toISOString(),
            reason: 'The gate reader was down at nine.',
          },
          { now: then },
        ),
      );
      expect((await review('asha'))!.deductions[0]!.blocked).toBe('correction_pending');
      await expect(
        as(hr, (s) =>
          confirmLateDeduction(
            s,
            { personId: fx.persons.asha, month: '2026-09', ordinal: 1 },
            { now: NOW },
          ),
        ),
      ).rejects.toThrow('errors.attendance.lateCorrectionPending');
      await approve(login.lead, correction.id, then);
      const after = (await review('asha'))!;
      expect(after.deductions).toEqual([]);
      expect(after.arrivals.map((x) => x.date)).toEqual(['2026-09-01', '2026-09-02', '2026-09-03']);
    });

    it('asks for loss of pay when no casual leave is left, and records it through the leave module', async () => {
      const leaveTypeId = await typeId('CL');
      const left = await clBalance('head');
      const drain = await as(hr, (s) =>
        requestAdjustment(s, {
          personId: fx.persons.head,
          leaveTypeId,
          milliDays: -left,
          reason: 'Balance used up, for the test.',
        }),
      );
      await approve(admin, drain.id);
      await lateOn('head', '2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04');
      const input = { personId: fx.persons.head, month: '2026-09', ordinal: 1 };
      const nothingLeft = {
        availableMilli: async () => 0,
        debitLeave: async () => {
          throw new Error('nothing to take');
        },
        creditLeave: async () => {
          throw new Error('nothing to give back');
        },
        debitStatuses: async () => new Map<string, string>(),
      };
      try {
        // Without a way to record it, the loss of pay cannot be confirmed.
        registerLateLedger(nothingLeft);
        expect((await review('head'))!.deductions[0]).toMatchObject({
          leaveMilli: 0,
          lopMilli: 500,
          blocked: 'lop_way_missing',
        });
        await expect(as(hr, (s) => confirmLateDeduction(s, input, { now: NOW }))).rejects.toThrow(
          'errors.attendance.lateLopWayMissing',
        );
      } finally {
        registerAttendanceBridge();
      }
      // With the leave module's own way in, as the product runs.
      await as(hr, (s) => confirmLateDeduction(s, input, { now: NOW }));
      const [made] = await db()
        .select()
        .from(attendanceLateDecisions)
        .where(eq(attendanceLateDecisions.personId, fx.persons.head));
      const entries = await db()
        .select()
        .from(leaveLossOfPay)
        .where(eq(leaveLossOfPay.personId, fx.persons.head));
      expect(entries).toEqual([
        expect.objectContaining({
          source: 'penalty',
          kind: 'entry',
          workDate: '2026-09-04',
          milliDays: 500,
          // One reference per decision: a repeat of it adds nothing.
          ref: `attendance.late:${made!.id}`,
        }),
      ]);
      expect(made!.lossOfPayId).toBe(entries[0]!.id);
    });

    it('sets a proposal aside with a reason', async () => {
      await lateOn('director', '2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04');
      const input = { personId: fx.persons.director, month: '2026-09', ordinal: 1 };
      await expect(
        as(hr, (s) => dismissLateDeduction(s, { ...input, reason: 'no' }, { now: NOW })),
      ).rejects.toThrow('errors.attendance.reasonLength');
      await as(hr, (s) =>
        dismissLateDeduction(s, { ...input, reason: 'Road closed that week.' }, { now: NOW }),
      );
      expect((await review('director'))!.deductions[0]).toMatchObject({
        status: 'dismissed',
        reason: 'Road closed that week.',
      });
    });

    it('cannot be applied once the period of the day is closed', async () => {
      const person = (await review('director', '2026-10'))!;
      expect(person.deductions[0]).toMatchObject({ date: '2026-10-22', blocked: 'period_closed' });
      await expect(
        as(hr, (s) =>
          confirmLateDeduction(
            s,
            { personId: fx.persons.director, month: '2026-10', ordinal: 1 },
            { now: NOW },
          ),
        ),
      ).rejects.toThrow('errors.attendance.periodClosed');
    });

    it('never lets a person decide their own, and keeps it open until it is taken', async () => {
      await lateOn('lead', '2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06');
      const input = { personId: fx.persons.lead, month: '2026-08', ordinal: 1 };
      const openOnes = () =>
        as(systemActor(t.orgId), (s) =>
          openLateDeductions(
            s,
            { from: '2026-08-01', to: '2026-08-31', personIds: [fx.persons.lead] },
            { now: NOW },
          ),
        );
      expect(await openOnes()).toEqual([
        { personId: fx.persons.lead, date: '2026-08-06', ordinal: 1, kind: 'undecided' },
      ]);
      // Even as an HR administrator the lead cannot decide about themselves.
      const own = await alsoAs(login.lead, 'hr_admin', 'all');
      try {
        expect((await review('lead', '2026-08', own.actor))!.deductions[0]!.blocked).toBe('own');
        await expect(
          as(own.actor, (s) => confirmLateDeduction(s, input, { now: NOW })),
        ).rejects.toThrow('errors.attendance.lateOwn');
        await expect(
          as(own.actor, (s) =>
            dismissLateDeduction(s, { ...input, reason: 'My own case.' }, { now: NOW }),
          ),
        ).rejects.toThrow('errors.attendance.lateOwn');
      } finally {
        await own.end();
      }
      await as(hr, (s) => confirmLateDeduction(s, input, { now: NOW }));
      expect((await openOnes()).map((x) => x.kind)).toEqual(['awaiting_approval']);
    });

    it('marks a decision for review when a day is corrected later, and HR gives it back', async () => {
      const input = { personId: fx.persons.lead, month: '2026-08', ordinal: 1 };
      const giveBack = (actor: Actor) =>
        as(actor, (s) =>
          reverseLateDeduction(s, { ...input, reason: 'The day was corrected.' }, { now: NOW }),
        );
      await expect(giveBack(hr)).rejects.toThrow('errors.attendance.lateDebitPending');
      const made = async () =>
        (
          await db()
            .select()
            .from(attendanceLateDecisions)
            .where(eq(attendanceLateDecisions.personId, fx.persons.lead))
        )[0]!;
      // The decision carries its evidence.
      expect(await made()).toMatchObject({
        arrivalDates: ['2026-08-05', '2026-08-06'],
        allowanceDates: ['2026-08-03', '2026-08-04'],
        versionIds: ['attendance_late_policy:demo:1'],
      });
      const before = await clBalance('lead');
      await approve(admin, (await made()).leaveAdjustmentId!);
      expect(await clBalance('lead')).toBe(before - 500);

      const then = ist('2026-08-10', '10:00');
      const correction = await as(login.lead, (s) =>
        requestRegularisation(
          s,
          {
            workDate: '2026-08-06',
            kind: 'wrong_time',
            requestedIn: ist('2026-08-06', '09:00').toISOString(),
            reason: 'The gate reader was down at nine.',
          },
          { now: then },
        ),
      );
      await approve(login.head, correction.id, then);
      const stands = (await review('lead', '2026-08'))!.deductions[0]!;
      expect(stands).toMatchObject({ status: 'confirmed', date: '2026-08-06', leaveMilli: 500 });
      expect(stands.needsReview.map((c) => c.kind)).toEqual(['day_corrected', 'no_longer_due']);
      // A manager may confirm, but only HR gives back.
      await expect(giveBack(login.head)).rejects.toBeInstanceOf(AccessDeniedError);
      await giveBack(hr);
      const waiting = (await review('lead', '2026-08'))!.deductions[0]!;
      expect(waiting).toMatchObject({ status: 'reversed', giveBackStatus: 'pending' });
      await approve(admin, (await made()).reversalAdjustmentId!);
      expect(await clBalance('lead')).toBe(before);
    });

    it('decides many in one call, leaving and naming those it cannot', async () => {
      await lateOn('asha', '2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04');
      await lateOn('dev', '2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04');
      const one = (key: TeamKey, ordinal = 1) => ({
        personId: fx.persons[key],
        month: '2026-06',
        ordinal,
      });
      const outcome = await as(hr, (s) =>
        decideLateDeductions(
          s,
          {
            decisions: [
              { ...one('asha'), choice: 'confirm' },
              { ...one('dev'), choice: 'dismiss', reason: 'The road was closed.' },
              { ...one('dev', 2), choice: 'confirm' },
            ],
          },
          { now: NOW },
        ),
      );
      expect(outcome.map((x) => x.refused)).toEqual([null, null, 'errors.attendance.lateNotDue']);
      expect((await review('asha', '2026-06'))!.deductions[0]!.status).toBe('confirmed');
      expect((await review('dev', '2026-06'))!.deductions[0]!.status).toBe('dismissed');
      await expect(
        as(login.asha, (s) =>
          decideLateDeductions(s, { decisions: [{ ...one('dev'), choice: 'confirm' }] }),
        ),
      ).rejects.toBeInstanceOf(AccessDeniedError);
    });

    // Last of the late tests: it changes the rule from July on.
    it('judges each day by the rule in force on it when the rule changes in a month', async () => {
      await lateOn('bala', '2026-07-01', '2026-07-02', '2026-07-03', '2026-07-06');
      const input = { personId: fx.persons.bala, month: '2026-07', ordinal: 1 };
      await as(hr, (s) => confirmLateDeduction(s, input, { now: NOW }));
      const made = async () =>
        (
          await db()
            .select()
            .from(attendanceLateDecisions)
            .where(eq(attendanceLateDecisions.personId, fx.persons.bala))
        ).find((d) => d.monthFrom === '2026-07-01')!;
      await approve(admin, (await made()).leaveAdjustmentId!);
      // From the 6th a group is three arrivals.
      await changePolicy('attendance_late_policy', '2026-07-06', {
        late_arrivals_per_deduction: lookup(['grade', 'location'], 'count', '3'),
      });
      const marked = (await review('bala', '2026-07'))!;
      expect(marked.ruleChanged).toBe(true);
      expect(marked.deductions[0]!.needsReview.map((c) => c.kind)).toEqual([
        'no_longer_due',
        'policy_changed',
      ]);
      await as(hr, (s) =>
        reverseLateDeduction(s, { ...input, reason: 'The rule changed.' }, { now: NOW }),
      );
      await approve(admin, (await made()).reversalAdjustmentId!);
      // The third counted arrival under the new rule makes a new group, proposed beside the old one.
      await lateOn('bala', '2026-07-13');
      const again = (await review('bala', '2026-07'))!.deductions;
      expect(again.map((d) => d.status)).toEqual(['reversed', 'proposed']);
      expect(again[1]).toMatchObject({
        date: '2026-07-13',
        arrivalDates: ['2026-07-03', '2026-07-06', '2026-07-13'],
      });
    });
  });

  describe('the correction window', () => {
    const ask = (date: string, now: Date) =>
      as(login.bala, (s) => correctionWindow(s, { personId: fx.persons.bala, date }, { now }));

    it('counts calendar days with no cut-off until the policy says otherwise', async () => {
      expect(await ask('2026-10-22', NOW)).toMatchObject({
        lastDay: '2026-11-21',
        unit: 'calendar',
        cutOffDate: null,
        open: true,
      });
    });

    it('can count working days and stop at the period’s cut-off, and says the last day', async () => {
      await changePolicy('attendance_policy', '2026-10-01', {
        regularisation_window_days: lookup(['grade'], 'count', '10'),
      });
      await changePolicy('attendance_late_policy', '2026-10-01', {
        correction_window_unit: lookup(['grade', 'location'], 'text', 'working'),
        correction_until_cutoff: lookup(['grade', 'location'], 'boolean', 'true'),
      });
      // Ten working days after 22 October would reach November; the cycle’s cut-off is 30 October.
      expect(await ask('2026-10-22', NOW)).toMatchObject({
        lastDay: '2026-10-30',
        unit: 'working',
        days: 10,
        cutOffDate: '2026-10-30',
        open: true,
      });
      const late = ist('2026-11-02', '10:00');
      expect((await ask('2026-10-22', late))!.open).toBe(false);
      await expect(
        as(login.bala, (s) =>
          requestRegularisation(
            s,
            { workDate: '2026-10-22', kind: 'wfh', reason: 'Worked from home that day.' },
            { now: late },
          ),
        ),
      ).rejects.toThrow('errors.attendance.outsideWindow');
    });
  });

  // Last: these change the leave and the employments the tests above read.
  describe('the muster, after leave changes', () => {
    /** The open cycle after the closed one: 26 October to 25 November. */
    const nextCycle = async () =>
      (
        await as(hr, (s) => periodsFor(s, { legalEntityId: fx.entityId, from: TODAY, to: TODAY }))
      )[0]!.id;
    const casualLeave = async (who: 'asha' | 'bala', date: string) => {
      const leaveTypeId = await typeId('CL');
      const made = await as(login[who], (s) =>
        applyForLeave(
          s,
          {
            leaveTypeId,
            fromDate: date,
            toDate: date,
            startPortion: 'full',
            endPortion: 'full',
            reason: 'Family matter at home.',
          },
          { now: NOW },
        ),
      );
      await approve(login.lead, made.id);
      return made.id;
    };

    it('writes a closed cycle’s leave as it was recorded up to its close', async () => {
      const period = await as(hr, (s) => getPeriod(s, periodId));
      expect(period.status).toBe('closed');
      const atClose = await rowsOf();
      const later = new Date(period.closedAt!.getTime() + 60_000);
      // Recorded after the close and dated inside the cycle: a late accrual, and leave taken back.
      await db()
        .insert(leaveLedgerEntries)
        .values({
          orgId: t.orgId,
          personId: fx.persons.head,
          leaveTypeId: await typeId('EL'),
          kind: 'credit',
          milliDays: 1000,
          effectiveOn: '2026-10-01',
          sourceType: 'accrual',
          idempotencyKey: 'muster-test-late-accrual',
          createdAt: later,
        });
      const bereavement = await typeId('BL');
      await db()
        .update(leaveRequests)
        .set({ status: 'cancelled', updatedAt: later })
        .where(
          and(
            eq(leaveRequests.personId, fx.persons.dev),
            eq(leaveRequests.leaveTypeId, bereavement),
          ),
        );
      // As things stand today, both are there.
      const today = await as(hr, (s) =>
        leaveTaken(s, { from: atClose.from, to: atClose.to, personIds: [fx.persons.dev] }),
      );
      expect(today.days).toEqual([]);
      expect((await rowsOf()).people).toEqual(atClose.people);
    });

    it('drops a sandwiched day given back when the neighbouring leave is cancelled', async () => {
      const friday = await casualLeave('asha', '2026-11-13');
      const monday = await casualLeave('asha', '2026-11-16');
      // The weekend between counted with the Monday, because of the Friday.
      const [asked] = await db().select().from(leaveRequests).where(eq(leaveRequests.id, monday));
      const weekend = ['2026-11-14', '2026-11-15'].map((date) => ({
        date,
        portion: 'full',
        milliDays: 1000,
        skipped: null,
        label: null,
        bridge: friday,
      }));
      await db()
        .update(leaveRequests)
        .set({ breakdown: [...weekend, ...asked!.breakdown] })
        .where(eq(leaveRequests.id, monday));
      const dates = ['2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16'];
      const read = async () => {
        const sheet = await rowsOf(await nextCycle());
        const asha = sheet.people.find((p) => p.personId === fx.persons.asha)!;
        addsUp(sheet);
        await debited(sheet);
        return { days: dates.map((d) => asha.days[sheet.dates.indexOf(d)]), asha };
      };

      const counted = await read();
      expect(counted.days).toEqual(['SH', 'SH', 'SH', 'SH']);
      expect(counted.asha.taken['CL']).toBe(4000);
      await as(login.asha, (s) => cancelLeave(s, { requestId: friday }, { now: NOW }));
      const given = await read();
      expect(given.days).toEqual([null, null, null, 'SH']);
      expect(given.asha.taken['CL']).toBe(1000);
      expect(given.asha.other['CL']).toBe(0);
    });

    it('keeps leave dated after a leaver’s last day off the grid and out of "used"', async () => {
      await casualLeave('bala', '2026-11-12');
      await db()
        .update(employments)
        .set({ endDate: '2026-11-11' })
        .where(eq(employments.personId, fx.persons.bala));
      const sheet = await rowsOf(await nextCycle());
      const bala = sheet.people.find((p) => p.personId === fx.persons.bala)!;
      expect(bala.lastDay).toBe('2026-11-11');
      expect(bala.days[sheet.dates.indexOf('2026-11-12')]).toBeNull();
      // Used: the two late half days dated in this cycle (September's arrivals, and July's, which an
      // earlier test also gave back the same day). Other changes: the day after leaving, less that
      // half day given back.
      expect(bala.taken['CL']).toBe(1000);
      expect(bala.other['CL']).toBe(-500);
      addsUp(sheet);
      // The lead's August deduction was approved on the same day, so it is in this cycle too.
      usedIsShown(sheet, { [fx.persons.bala]: { CL: 1000 }, [fx.persons.lead]: { CL: 500 } });
      // And the sheet itself says why, so that HR acts on it.
      const view = await as(hr, async (s) =>
        previewMuster(
          s,
          { ...request(), periodId: await nextCycle(), layoutKey: 'company' },
          { now: NOW },
        ),
      );
      const note = `${fx.names.bala}: approved leave dated outside the days employed is not counted as used.`;
      expect(view.document.notes).toEqual([expect.stringContaining(note)]);
      const printed = await render(view);
      expect(printed.above.flat()).toContain(view.document.notes![0]);
    });
  });
});
