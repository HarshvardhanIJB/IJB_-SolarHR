import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, sql } from '@solarhr/db/orm';
import {
  absenceCases,
  absenceDispatches,
  absencePayChoices,
  attendanceDailyRecords,
  approvalRequests,
  auditLog,
  documents,
  documentUploadIntents,
  exitCases,
  leaveLossOfPay,
  notificationDeliveries,
  people,
  settlements,
  payrollRunPeople,
  employments,
  absenceEnquiries,
} from '@solarhr/db';
import {
  approveRequest,
  sendBackRequest,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { storeDocument } from '@solarhr/core/documents';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { setObjectStore } from '@solarhr/core/storage';
import { recomputeDays } from '@solarhr/module-attendance';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { simplePdf } from '@solarhr/module-joining';
import { convertAbsenceToLossOfPay, reverseLossOfPay } from '@solarhr/module-leave';
import {
  addOneOffPeople,
  approveRun,
  createRun,
  excludePerson,
  getVariance,
  liftHold,
  listAdjustmentTypes,
  listRunPeople,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
  requestAdjustment,
  requestHold,
  runChecks,
  runComputeSweep,
  sendBackRun,
  sendForVerification as sendRun,
  verifyRun,
  openingPaySource,
  registerOpeningPaySource,
  resetOpeningPaySource,
} from '@solarhr/module-payroll-run';
import { moveSeat } from '@solarhr/module-org';
import { includeListed } from '@solarhr/module-payroll-run/testing';
import { addEmployeeLogin, addWorkedDay, workingDays } from '@solarhr/module-period-close/testing';
import {
  approveSettlement,
  getSettlement,
  getSettlementFigures,
  recomputeSettlement,
  sendBackSettlement,
  sendForVerification,
  verifySettlement,
  waiveNoticeDays,
} from '@solarhr/module-settlements';
import {
  addBank,
  at,
  closeAttendancePeriod,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from '@solarhr/module-settlements/testing';
import {
  absenceDocumentLink,
  absenceCandidates,
  recordEnquiry,
  chooseAbsencePay,
  decideAbsencePay,
  decideExit,
  decideReturn,
  getAbsenceCase,
  getExit,
  recordDelivery,
  listAbsenceCases,
  myAbsence,
  openAbsenceCase,
  overrideClearance,
  prepareNotice,
  proposeAbsenceExit,
  proposeReturn,
  recordDispatch,
  recordReply,
  replyToAbsence,
  resign,
  requestAbsenceUpload,
  resubmitExit,
  resubmitReturn,
  runAbsenceNotices,
  setOffboardingClockOverride,
  withdrawExit,
} from './index';
import { seedOffboardingForTest } from './testing';

/*
 * Absence without notice, told with the real day engine, pay run, settlement and approvals on three
 * invented people. Bala stops coming, is sent a notice and returns. Asha stops coming in October:
 * the run is blocked until a second person approves how she is paid, she is sent three notices and her services
 * are ended for abandonment; the settlement is paid by a supplementary run of the month already
 * locked, and the run reproduces its figures exactly. Dev sends a resignation from his sign-in.
 * Every date is fixed and the clocks are pinned.
 */

const gate = await databaseTestGate();
const fakeRenderer = {
  fontCss: '',
  render: async () => Buffer.from(simplePdf('Invented notice', ['An invented notice.'])),
};
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
};

describe.skipIf(!gate.available)('absence without notice (database)', { timeout: 300_000 }, () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  let hrExec: Actor;
  let hrAdmin: Actor;
  let director: Actor;
  let devLogin: Actor;
  let clock = at('2026-09-16');
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const deps = () => ({ store: store.store, now: () => clock });
  const today = (date: string) => {
    clock = at(date);
    pinAllClocks(clock);
    setOffboardingClockOverride(() => clock);
  };
  type Key = 'asha' | 'bala' | 'chetan' | 'dev' | 'head' | 'lead';
  const person = (key: Key) => st.team.fx.persons[key];
  /**
   * Writes past the table guards, as only a test may: to set up a state the services never leave.
   */
  async function force(sql: string, values: unknown[]): Promise<void> {
    const client = await t.client.pool.connect();
    try {
      await client.query('begin');
      await client.query('set local session_replication_role = replica');
      await client.query(sql, values);
      await client.query('commit');
    } finally {
      client.release();
    }
  }

  /** Days the person worked, then the day records over the whole range: the rest are absences. */
  async function attendance(key: Key, from: string, to: string, last: string) {
    for (const date of workingDays(from, last, ['2026-10-02']))
      await addWorkedDay(db(), t.orgId, person(key), date, '09:00', '18:00');
    await as(st.team.hr, (s) =>
      recomputeDays(s, { personIds: [person(key)], from, to, now: clock }),
    );
  }

  /** Uploads a scan as HR would: a signed URL, the bytes, then the completed upload's id. */
  async function upload(
    caseId: string,
    purpose: 'proof' | 'reply' | 'note' | 'enquiry' | 'charge_sheet' = 'proof',
    by?: Actor,
  ): Promise<string> {
    const bytes = simplePdf('Receipt', ['An invented postal receipt.']);
    const ticket = await as(by ?? hrExec, (s) =>
      requestAbsenceUpload(
        s,
        {
          caseId,
          purpose,
          fileName: 'receipt.pdf',
          mediaType: 'application/pdf',
          sizeBytes: bytes.length,
        },
        deps(),
      ),
    );
    if (store.kind === 's3') {
      const response = await fetch(ticket.url, {
        method: 'PUT',
        body: new Uint8Array(bytes),
        headers: ticket.headers,
      });
      expect(response.ok).toBe(true);
    } else {
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await store.store.put(intent!.storageKey, bytes, { contentType: 'application/pdf' });
    }
    return ticket.intentId;
  }

  async function prepared(caseId: string): Promise<string> {
    const notice = await as(hrExec, (s) => prepareNotice(s, { caseId }));
    await runAbsenceNotices(db(), { renderer: fakeRenderer, ...deps() });
    return notice.id;
  }

  /** The person is marked present on a day, as if they had turned up; the returned call undoes it. */
  async function seen(
    key: 'asha',
    date: string,
    markedAs: 'present' | 'work_from_home' = 'present',
  ): Promise<() => Promise<void>> {
    const mark = (status: 'present' | 'work_from_home' | 'absent') =>
      db()
        .update(attendanceDailyRecords)
        .set({ status })
        .where(
          and(
            eq(attendanceDailyRecords.personId, person(key)),
            eq(attendanceDailyRecords.workDate, date),
          ),
        );
    await mark(markedAs);
    return async () => {
      await mark('absent');
    };
  }

  /** Day records worked out over a range, as the nightly job would: without them nothing is known. */
  async function recorded(key: Key, from: string, to: string): Promise<void> {
    await as(st.team.hr, (s) =>
      recomputeDays(s, { personIds: [person(key)], from, to, now: clock }),
    );
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    setObjectStore(store.store);
    await seedSettlementsForTest(t);
    await seedOffboardingForTest(t);
    st = await startStory(t, { prefix: 'ABS', clock: at('2026-09-16') });
    today('2026-09-16');
    // The story leaves `dev` without a bank account on purpose; here the runs must go through.
    await addBank(st, 'dev', 7, 4242);
    // The demo's HR executive is limited to the demo company; this one covers the team's too.
    hrExec = await (
      await createCompStaff(t, { name: 'Hema Executive Demo-Absence', roleKey: 'hr_executive' })
    ).actor();
    hrAdmin = await t.actor('hradmin');
    director = await t.actor('director');
    devLogin = await addEmployeeLogin(t, { name: st.team.fx.names.dev, personId: person('dev') });
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    setOffboardingClockOverride(null);
    setObjectStore(undefined);
    await store?.cleanup();
    await t?.drop();
  });

  let balaCase = '';
  it('opens a case only for a person absent long enough, once, and never for oneself', async () => {
    await attendance('bala', '2026-08-26', '2026-09-15', '2026-09-04');
    // The last day attended was worked from home: it counts as attendance does count it.
    await db()
      .update(attendanceDailyRecords)
      .set({ status: 'work_from_home' })
      .where(
        and(
          eq(attendanceDailyRecords.personId, person('bala')),
          eq(attendanceDailyRecords.workDate, '2026-09-04'),
        ),
      );
    today('2026-09-09');
    expect(await refusal(as(hrExec, (s) => openAbsenceCase(s, { personId: person('bala') })))).toBe(
      'errors.offboarding.notAbsentLongEnough',
    );
    const listed = async () =>
      (await as(hrExec, (s) => absenceCandidates(s))).rows.map((r) => r.personId);
    // Three working days away: fewer than the policy asks.
    expect(await listed()).not.toContain(person('bala'));
    today('2026-09-16');
    // The list is the policy's own threshold over the attendance records: the leave module's
    // warning has never run here and is not asked.
    expect(await listed()).toContain(person('bala'));
    // Nobody opens a case about themself.
    const [before] = await db()
      .select({ userId: people.userId })
      .from(people)
      .where(eq(people.id, person('bala')));
    await db()
      .update(people)
      .set({ userId: hrExec.userId })
      .where(eq(people.id, person('bala')));
    expect(await refusal(as(hrExec, (s) => openAbsenceCase(s, { personId: person('bala') })))).toBe(
      'errors.offboarding.ownAbsence',
    );
    await db()
      .update(people)
      .set({ userId: before!.userId })
      .where(eq(people.id, person('bala')));
    // Two working days have passed with no record (the daily job stood still): no case is opened
    // over them, though the list shows the person as of the last record.
    today('2026-09-18');
    expect(await refusal(as(hrExec, (s) => openAbsenceCase(s, { personId: person('bala') })))).toBe(
      'errors.offboarding.daysUnknown',
    );
    today('2026-09-16');
    balaCase = (await as(hrExec, (s) => openAbsenceCase(s, { personId: person('bala') }))).id;
    expect(await refusal(as(hrExec, (s) => openAbsenceCase(s, { personId: person('bala') })))).toBe(
      'errors.offboarding.absenceOpen',
    );
    const view = await as(hrExec, (s) => getAbsenceCase(s, balaCase));
    expect(view).toMatchObject({
      stage: 'open',
      lastAttendedOn: '2026-09-04',
      absentFrom: '2026-09-05',
    });
    // Who has no right to cases sees none, and the person not HR's side of their own.
    expect(await refusal(as(st.employees.bala, (s) => getAbsenceCase(s, balaCase)))).toBe(
      'errors.core.accessDenied',
    );
    expect(await refusal(as(st.preparer, (s) => listAbsenceCases(s, { open: true })))).toBe(
      'errors.core.accessDenied',
    );
  });

  it('never counts a queued e-mail, and needs proof for post and a witness by hand', async () => {
    const noticeId = await prepared(balaCase);
    const sent = {
      noticeId,
      address: '14 Invented Lane, Pune',
      sentOn: '2026-09-16',
    };
    expect(
      await as(hrExec, (s) =>
        recordDispatch(s, { ...sent, address: 'bala@example.invalid', channel: 'email' }, deps()),
      ),
    ).toMatchObject({ replyDueOn: null, emailQueued: 1 });
    expect(
      await refusal(
        as(hrExec, (s) => recordDispatch(s, { ...sent, channel: 'registered_post' }, deps())),
      ),
    ).toBe('errors.offboarding.postProof');
    expect(
      await refusal(as(hrExec, (s) => recordDispatch(s, { ...sent, channel: 'by_hand' }, deps()))),
    ).toBe('errors.offboarding.witnessNeeded');
    let view = await as(hrExec, (s) => getAbsenceCase(s, balaCase));
    expect(view.progress).toMatchObject({ nextStep: 1, canPrepare: false, complete: false });
    expect(view.notices[0]!.dispatches.map((d) => d.counts)).toEqual([false]);
    // The e-mail is queued for delivery, to nobody's surprise: nothing says it was sent.
    expect(view.trail.map((e) => e.kind)).toContain('notice_email_queued');
    expect(await db().select().from(notificationDeliveries)).not.toEqual([]);

    const uploadId = await upload(balaCase);
    expect(
      await as(hrExec, (s) =>
        recordDispatch(
          s,
          { ...sent, channel: 'registered_post', trackingNumber: 'RX123456789IN', uploadId },
          deps(),
        ),
      ),
    ).toEqual({ replyDueOn: '2026-09-23' });
    expect(await refusal(as(hrExec, (s) => prepareNotice(s, { caseId: balaCase })))).toBe(
      'errors.offboarding.replyTimeRunning',
    );
    view = await as(hrExec, (s) => getAbsenceCase(s, balaCase));
    expect(view.notices[0]!.dispatches[1]).toMatchObject({
      address: '14 Invented Lane, Pune',
      trackingNumber: 'RX123456789IN',
      counts: true,
    });
    // The address is sealed where it is stored.
    const [stored] = await db().select().from(absenceDispatches).limit(1);
    expect(stored!.addressEnc).not.toContain('Invented Lane');
  });

  it('shows the person only the notices sent to them and their own replies', async () => {
    await as(st.employees.bala, (s) =>
      replyToAbsence(s, { caseId: balaCase, text: 'I was in hospital and am back tomorrow.' }),
    );
    const [mine] = await as(st.employees.bala, (s) => myAbsence(s));
    expect(mine).toMatchObject({ id: balaCase, open: true, absentFrom: '2026-09-05' });
    expect(mine!.notices.map((n) => n.step)).toEqual([1]);
    expect(mine!.replies.map((r) => r.text)).toEqual(['I was in hospital and am back tomorrow.']);
    expect(Object.keys(mine!)).not.toContain('note');
    const link = await as(st.employees.bala, (s) =>
      absenceDocumentLink(
        s,
        { caseId: balaCase, documentId: mine!.notices[0]!.documentId },
        deps(),
      ),
    );
    expect(link.url).toBeTruthy();
    // The postal receipt is HR's.
    const view = await as(hrExec, (s) => getAbsenceCase(s, balaCase));
    const proof = view.notices[0]!.dispatches[1]!.proofDocumentId!;
    expect(
      await refusal(
        as(st.employees.bala, (s) =>
          absenceDocumentLink(s, { caseId: balaCase, documentId: proof }, deps()),
        ),
      ),
    ).toBe('errors.core.notFound');
  });

  it('keeps HR’s note of a call, and what HR typed about a reply, to HR', async () => {
    const call = {
      caseId: balaCase,
      way: 'phone' as const,
      receivedOn: '2026-09-16',
      text: 'HR thinks the story does not add up.',
    };
    // A file asked for as the person’s own cannot be filed as HR’s note.
    const asReply = await upload(balaCase, 'reply');
    expect(
      await refusal(as(hrExec, (s) => recordReply(s, { ...call, uploadId: asReply }, deps()))),
    ).toBe('errors.core.notFound');
    const note = await upload(balaCase, 'note');
    await as(hrExec, (s) => recordReply(s, { ...call, uploadId: note }, deps()));
    const [mine] = await as(st.employees.bala, (s) => myAbsence(s));
    expect(mine!.replies.at(-1)).toMatchObject({ way: 'phone', text: '', documentId: null });
    expect(JSON.stringify(mine)).not.toContain('does not add up');
  });

  it('closes as returned once every absent day is decided and a second person approves', async () => {
    const proposal = { caseId: balaCase, returnedOn: '2026-09-16', note: 'Seen on site.' };
    expect(await refusal(as(hrExec, (s) => proposeReturn(s, proposal)))).toBe(
      'errors.offboarding.daysUndecided',
    );
    const view = await as(hrExec, (s) => getAbsenceCase(s, balaCase));
    for (const day of view.days)
      await as(st.team.hr, (s) =>
        convertAbsenceToLossOfPay(s, {
          personId: person('bala'),
          date: day.date,
          reason: 'Absent without leave.',
        }),
      );
    await as(hrAdmin, (s) => proposeReturn(s, proposal));
    expect(
      await refusal(as(hrExec, (s) => decideReturn(s, { caseId: balaCase, action: 'approve' }))),
    ).toBe('errors.core.accessDenied');
    // Who proposed it, although an approver by role, cannot approve it.
    expect(
      await refusal(as(hrAdmin, (s) => decideReturn(s, { caseId: balaCase, action: 'approve' }))),
    ).not.toBe('NOT REFUSED');
    // Sent back, the request stays; only its maker sends it again, and then it can be approved.
    const asked = await as(hrAdmin, (s) => getAbsenceCase(s, balaCase));
    await as(st.approver, (s) =>
      sendBackRequest(s, asked.approvalRequestId!, { comment: 'Say who saw them.' }),
    );
    expect(await as(hrAdmin, (s) => getAbsenceCase(s, balaCase))).toMatchObject({
      stage: 'deciding',
      returnSentBack: true,
      can: { approve: false, resubmit: true },
    });
    await as(hrAdmin, (s) => resubmitReturn(s, { ...proposal, note: 'Seen by the site lead.' }));
    await as(st.approver, (s) => decideReturn(s, { caseId: balaCase, action: 'approve' }));
    const closed = await as(hrExec, (s) => getAbsenceCase(s, balaCase));
    expect(closed).toMatchObject({ stage: 'returned', closedOn: '2026-09-16' });
    expect(closed.trail.map((e) => e.kind)).toEqual(
      expect.arrayContaining(['opened', 'notice_sent', 'reply', 'return_proposed', 'returned']),
    );
    const [decision] = await db()
      .select()
      .from(documents)
      .where(eq(documents.title, 'Decision on an absence'));
    expect(decision).toMatchObject({ ownerEntityId: person('bala'), subjectUserId: null });
  });

  it('links a resignation the person sent from their own sign-in, and reopens if taken back', async () => {
    await attendance('lead', '2026-08-26', '2026-09-15', '2026-09-04');
    const caseId = (await as(hrExec, (s) => openAbsenceCase(s, { personId: person('lead') }))).id;
    const theirs = await as(st.team.managers.lead, (s) => resign(s, { note: 'Moving away.' }));
    const linked = await as(hrAdmin, (s) => proposeAbsenceExit(s, { caseId, outcome: 'resigned' }));
    expect(linked.exitCaseId).toBe(theirs.id);
    // Days still to come are not yet served by the calendar alone: the approver sees the count.
    const [own] = await db().select().from(exitCases).where(eq(exitCases.id, theirs.id));
    expect(own).toMatchObject({ noticeUnserved: false, noticeByAttendance: true });
    expect(own!.proposedLastDay > '2026-09-16').toBe(true);
    const seenByApprover = await as(st.approver, (s) => getExit(s, theirs.id));
    expect(seenByApprover.absence).toMatchObject({
      caseId,
      unserved: null,
      attended: { absent: 0 },
    });
    expect(seenByApprover.absence!.attended!.toCome).toBeGreaterThan(0);
    // The manager accepts; whoever put it on the absence case cannot also approve it.
    const [request] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, theirs.id));
    await as(st.team.managers.head, (s) => approveRequest(s, request!.id, { comment: null }));
    expect(
      await refusal(as(hrAdmin, (s) => approveRequest(s, request!.id, { comment: null }))),
    ).toBe('errors.offboarding.proposedAbsence');
    expect(await as(hrExec, (s) => getAbsenceCase(s, caseId))).toMatchObject({
      stage: 'deciding',
      outcome: 'resigned',
      outcomeOn: '2026-09-16',
    });
    await as(st.team.managers.lead, (s) => withdrawExit(s, theirs.id));
    expect(await as(hrExec, (s) => getAbsenceCase(s, caseId))).toMatchObject({ stage: 'open' });
    // They came back after all: the case is closed, so later pay runs are not held for it.
    const view = await as(hrExec, (s) => getAbsenceCase(s, caseId));
    for (const day of view.days)
      await as(st.team.hr, (s) =>
        convertAbsenceToLossOfPay(s, {
          personId: person('lead'),
          date: day.date,
          reason: 'Absent without leave.',
        }),
      );
    await as(hrExec, (s) => proposeReturn(s, { caseId, returnedOn: '2026-09-16' }));
    await as(st.approver, (s) => decideReturn(s, { caseId, action: 'approve' }));
  });

  let ashaCase = '';
  let ashaRun = '';
  let ashaPaid = 0n;
  it('blocks the pay run until a second person approves how the days worked are paid', async () => {
    today('2026-10-15');
    await attendance('asha', '2026-09-26', '2026-10-14', '2026-10-06');
    ashaCase = (
      await as(hrExec, (s) => openAbsenceCase(s, { personId: person('asha'), source: 'alert' }))
    ).id;

    today('2026-10-26');
    await as(st.team.hr, (s) =>
      recomputeDays(s, {
        personIds: [person('asha')],
        from: '2026-10-15',
        to: '2026-10-25',
        now: clock,
      }),
    );
    const run = await as(st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-10' }),
    );
    ashaRun = run.id;
    // What holds the run; the warning of months left unpaid (this story ran no September) is not it.
    const absenceChecks = async () =>
      (await as(st.preparer, (s) => runChecks(s, { runId: run.id }))).checks
        .filter((c) => c.key.startsWith('absence_') && c.key !== 'absence_owed')
        .map((c) => [c.key, c.severity, c.items.length]);
    expect(await absenceChecks()).toEqual([['absence_pay_choice', 'blocking', 1]]);
    // Held pay would block the settlement later: the hold is lifted first.
    const hold = await as(st.preparer, (s) =>
      requestHold(s, { runId: run.id, personId: person('asha'), reason: 'Not coming to work.' }),
    );
    const [asked] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, hold.id));
    await as(st.approver, (s) => approveRequest(s, asked!.id, { comment: null }));
    expect(await absenceChecks()).toEqual([['absence_held', 'blocking', 1]]);
    await as(st.preparer, (s) => liftHold(s, hold.id));
    // Paying the days worked records loss of pay, which needs the right to record it.
    const ask = (actor: Actor, choice: 'pay_worked' | 'leave_out', reason: string) =>
      as(actor, (s) => chooseAbsencePay(s, { caseId: ashaCase, month: '2026-10', choice, reason }));
    const agree = (actor: Actor, choiceId: string) =>
      as(actor, (s) => decideAbsencePay(s, { choiceId, action: 'approve' }));
    expect(await refusal(ask(hrExec, 'pay_worked', 'Pay what was worked.'))).toBe(
      'errors.core.accessDenied',
    );
    // Asked is not decided: the run waits, and whoever asked cannot agree to it.
    const out = await ask(hrExec, 'leave_out', 'Not yet heard from.');
    expect(await absenceChecks()).toEqual([['absence_pay_waiting', 'blocking', 1]]);
    await agree(st.approver, out.id);
    expect(await absenceChecks()).toEqual([['absence_leave_out', 'blocking', 1]]);
    const worked = await ask(hrAdmin, 'pay_worked', 'Pay what was worked.');
    expect(await refusal(agree(hrAdmin, worked.id))).not.toBe('NOT REFUSED');
    const lossOfPayDays = async () =>
      (
        await db()
          .select({ id: leaveLossOfPay.id })
          .from(leaveLossOfPay)
          .where(eq(leaveLossOfPay.personId, person('asha')))
      ).length;
    // Nothing is recorded until it is agreed.
    expect(await lossOfPayDays()).toBe(0);
    await agree(st.approver, worked.id);
    expect(await lossOfPayDays()).toBeGreaterThan(10);
    expect(await absenceChecks()).toEqual([]);
    const [superseded] = await db()
      .select({ status: absencePayChoices.status })
      .from(absencePayChoices)
      .where(eq(absencePayChoices.id, out.id));
    expect(superseded!.status).toBe('superseded');
    // A loss of pay taken back leaves a day undecided, and the run waits again.
    const [entry] = await db()
      .select()
      .from(leaveLossOfPay)
      .where(eq(leaveLossOfPay.personId, person('asha')))
      .limit(1);
    await as(st.team.hr, (s) =>
      reverseLossOfPay(s, { entryId: entry!.id, reason: 'Recorded in error.' }),
    );
    expect(await absenceChecks()).toEqual([['absence_days_undecided', 'blocking', 1]]);
    await agree(st.approver, (await ask(hrAdmin, 'pay_worked', 'Pay what was worked.')).id);
    expect(await absenceChecks()).toEqual([]);
    // Days after the cut-off are the next run's: absent and undecided, they do not hold this one.
    today('2026-11-02');
    await recorded('asha', '2026-10-26', '2026-11-01');
    expect(await absenceChecks()).toEqual([]);
    today('2026-10-26');

    // Attendance is closed (the helper adds nobody's day for Asha) and the run is locked.
    await closeAttendancePeriod(t, st.team, {
      from: '2026-09-26',
      to: '2026-10-25',
      absences: workingDays('2026-09-26', '2026-10-25', ['2026-10-02']).map((date) => ({
        person: 'asha' as const,
        date,
      })),
      holidays: ['2026-10-02'],
      now: clock,
    });
    // Approved, and then the choice is put in question: neither waiting nor agreed lets it lock.
    await toApproved(ashaRun);
    const tryLock = () => as(st.preparer, (s) => lockRun(s, { runId: ashaRun }));
    const second = await ask(hrAdmin, 'leave_out', 'Second thoughts.');
    expect(await refusal(tryLock())).toBe('errors.payrollRun.absenceBlocking');
    await agree(st.approver, second.id);
    expect(await refusal(tryLock())).toBe('errors.payrollRun.stale');
    await as(st.preparer, (s) =>
      sendBackRun(s, { runId: ashaRun, comment: 'The pay choice changed.' }),
    );
    await agree(st.approver, (await ask(hrAdmin, 'pay_worked', 'Pay what was worked.')).id);
    await lock(ashaRun);
    const rows = await as(st.preparer, (s) => listRunPeople(s, { runId: ashaRun }));
    ashaPaid = BigInt(rows.find((r) => r.personId === person('asha'))!.net!);
    expect(ashaPaid).toBeGreaterThan(0n);
    // A month already run cannot have its choice changed under it.
    expect(
      await refusal(
        as(hrAdmin, (s) =>
          chooseAbsencePay(s, {
            caseId: ashaCase,
            month: '2026-10',
            choice: 'leave_out',
            reason: 'Changed our minds.',
          }),
        ),
      ),
    ).toBe('errors.offboarding.payMonthLocked');
  });

  /** Computes a run and takes it through checking and approval to locked. */
  async function lock(runId: string): Promise<void> {
    await toApproved(runId);
    await as(st.preparer, (s) => lockRun(s, { runId }));
  }

  async function toApproved(runId: string): Promise<void> {
    await as(st.preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    await as(st.preparer, (s) => sendRun(s, { runId }));
    const variance = await as(st.verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(st.verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    await as(st.verifier, (s) => verifyRun(s, { runId }));
    await as(st.approver, (s) => approveRun(s, { runId }));
  }

  /** Pays someone salary for days worked by a locked one-off of the month; what it came to, net. */
  async function payDaysWorked(key: Key, month: string, amount: string): Promise<bigint> {
    const run = await as(st.preparer, (s) =>
      createRun(s, {
        payGroupId: st.team.payGroupId,
        kind: 'supplementary',
        month,
        label: 'Days worked, not paid',
        payDate: `${month}-28`,
      }),
    );
    expect(
      await as(st.preparer, (s) => addOneOffPeople(s, { runId: run.id, personIds: [person(key)] })),
    ).toBe(1);
    const type = (await as(st.preparer, (s) => listAdjustmentTypes(s))).find(
      (x) => x.key === 'salary_days_worked',
    )!;
    const entered = await as(st.preparer, (s) =>
      requestAdjustment(s, {
        runId: run.id,
        personId: person(key),
        typeId: type.id,
        amount,
        reason: 'Days worked and not paid.',
      }),
    );
    const [asked] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entered.id));
    await as(st.approver, (s) => approveRequest(s, asked!.id, { comment: null }));
    await lock(run.id);
    const rows = await as(st.preparer, (s) => listRunPeople(s, { runId: run.id }));
    return BigInt(rows.find((r) => r.personId === person(key))!.net!);
  }

  it('pays more days of the locked month as a one-off while the case is open', async () => {
    // ₹2,000 less provident fund at 12 %.
    expect(await payDaysWorked('asha', '2026-10', '200000')).toBe(1_760_00n);
  });

  it('ends services for abandonment only after every notice, approved by a second person', async () => {
    const send = async (sentOn: string, channel: 'registered_post' | 'by_hand') => {
      today(sentOn);
      const noticeId = await prepared(ashaCase);
      const uploadId = channel === 'registered_post' ? await upload(ashaCase) : null;
      return as(hrExec, (s) =>
        recordDispatch(
          s,
          {
            noticeId,
            channel,
            address: '7 Invented Road, Pune',
            sentOn,
            uploadId,
            trackingNumber: channel === 'registered_post' ? 'RX000000001IN' : null,
            witness: channel === 'by_hand' ? 'Lata Invented' : null,
          },
          deps(),
        ),
      );
    };
    expect((await send('2026-10-26', 'registered_post')).replyDueOn).toBe('2026-11-02');
    expect(
      await refusal(
        as(hrExec, (s) => proposeAbsenceExit(s, { caseId: ashaCase, outcome: 'abandoned' })),
      ),
    ).toBe('errors.offboarding.noticesIncomplete');
    today('2026-11-03');
    const second = await prepared(ashaCase);
    const early = {
      noticeId: second,
      channel: 'by_hand' as const,
      witness: 'Lata Invented',
      address: '7 Invented Road, Pune',
    };
    expect(
      await refusal(
        as(hrExec, (s) => recordDispatch(s, { ...early, sentOn: '2026-11-02' }, deps())),
      ),
    ).toBe('errors.offboarding.sentTooSoon');
    expect(
      await as(hrExec, (s) => recordDispatch(s, { ...early, sentOn: '2026-11-03' }, deps())),
    ).toEqual({ replyDueOn: '2026-11-10' });
    // The third letter is made on the 12th: it cannot be said to have gone out on the 11th.
    today('2026-11-12');
    const third = await prepared(ashaCase);
    const last = { ...early, noticeId: third };
    expect(
      await refusal(
        as(hrExec, (s) => recordDispatch(s, { ...last, sentOn: '2026-11-11' }, deps())),
      ),
    ).toBe('errors.offboarding.sentBeforeLetter');
    // Nor can the row be written round the service.
    await expect(
      db()
        .insert(absenceDispatches)
        .values({
          orgId: t.orgId,
          caseId: ashaCase,
          noticeId: third,
          personId: person('asha'),
          channel: 'by_hand',
          sentOn: '2026-11-11',
          addressEnc: 'x',
          witness: 'Lata Invented',
        }),
    ).rejects.toSatisfy((error) => {
      // The guard's own words, however the driver wraps them.
      const { message, cause } = error as Error & { cause?: Error };
      return `${message} ${cause?.message ?? ''}`.includes('before its letter was made');
    });
    expect(
      await as(hrExec, (s) => recordDispatch(s, { ...last, sentOn: '2026-11-12' }, deps())),
    ).toEqual({ replyDueOn: '2026-11-22' });
    today('2026-11-23');
    const ending = {
      caseId: ashaCase,
      outcome: 'abandoned' as const,
      lastDay: '2026-10-06',
    };
    // Nothing on record since the October close: that is not the same as not having come.
    expect(await refusal(as(hrAdmin, (s) => proposeAbsenceExit(s, ending)))).toBe(
      'errors.offboarding.daysUnknown',
    );
    await recorded('asha', '2026-10-26', '2026-11-22');
    // The demo policy holds a domestic enquiry: nothing is proposed until it is on record.
    expect(await refusal(as(hrAdmin, (s) => proposeAbsenceExit(s, ending)))).toBe(
      'errors.offboarding.enquiryNeeded',
    );
    const shownCase = () => as(hrExec, (s) => getAbsenceCase(s, ashaCase));
    expect((await shownCase()).enquiry).toEqual({ record: null, canRecord: true });
    // Where the policy holds none, the step is neither shown nor asked: the next thing wanted of a
    // proposal is its last day, and there is nothing to record.
    const policyHolds = (value: 'required' | 'not_required') =>
      force(
        `update absence_cases set terms = jsonb_set(terms, '{enquiry}', to_jsonb($1::text))
          where id = $2`,
        [value, ashaCase],
      );
    await policyHolds('not_required');
    expect((await shownCase()).enquiry).toBeNull();
    expect(
      await refusal(
        as(hrAdmin, (s) => proposeAbsenceExit(s, { caseId: ashaCase, outcome: 'abandoned' })),
      ),
    ).toBe('errors.offboarding.lastDayNeeded');
    const held = {
      caseId: ashaCase,
      heldOn: '2026-11-23',
      heldBy: 'Meera Invented, enquiry officer',
      attended: false,
      response: null,
      finding: 'Away without leave since 7 October; did not attend or answer.',
    };
    const nothing = '00000000-0000-4000-8000-000000000000';
    expect(
      await refusal(as(hrExec, (s) => recordEnquiry(s, { ...held, uploadId: nothing }, deps()))),
    ).toBe('errors.offboarding.noEnquiryStep');
    await policyHolds('required');

    // The administrator records it, and so is not the one to decide on it.
    const uploadId = await upload(ashaCase, 'enquiry', hrAdmin);
    const chargeUpload = await upload(ashaCase, 'charge_sheet', hrAdmin);
    const record = (datedOn: string, heldOn = held.heldOn) =>
      as(hrAdmin, (s) =>
        recordEnquiry(
          s,
          { ...held, heldOn, uploadId, chargeSheet: { uploadId: chargeUpload, datedOn } },
          deps(),
        ),
      );
    // Not before the first notice was served (on the 26th of October).
    expect(await refusal(record('2026-10-16', '2026-10-20'))).toBe(
      'errors.offboarding.badEnquiryDate',
    );
    // A charge sheet comes before the enquiry it charges for.
    expect(await refusal(record('2026-11-24'))).toBe('errors.offboarding.badChargeSheetDate');
    await record('2026-11-16');
    const onRecord = {
      heldOn: '2026-11-23',
      attended: false,
      response: null,
      finding: held.finding,
      chargeSheet: { datedOn: '2026-11-16' },
    };
    expect((await shownCase()).enquiry!.record).toMatchObject(onRecord);
    // A finding that cannot be opened is said so; the rest of the case is still shown.
    const [sealed] = await db()
      .select()
      .from(absenceEnquiries)
      .where(eq(absenceEnquiries.caseId, ashaCase));
    const keep = (value: string) =>
      force(`update absence_enquiries set finding_enc = $1 where id = $2`, [value, sealed!.id]);
    await keep('not-a-sealed-value');
    expect((await shownCase()).enquiry!.record).toMatchObject({
      finding: null,
      heldBy: held.heldBy,
    });
    await keep(sealed!.findingEnc);

    // Nor can services be said to have ended before a day they attended.
    expect(
      await refusal(
        as(hrAdmin, (s) =>
          proposeAbsenceExit(s, {
            ...ending,
            lastDay: '2026-10-05',
            lastDayReason: 'Left at noon the day before.',
          }),
        ),
      ),
    ).toBe('errors.offboarding.lastDayEarly');
    // Seen since the absence began: their services are not ended.
    const undo = await seen('asha', '2026-11-20');
    expect(await refusal(as(hrAdmin, (s) => proposeAbsenceExit(s, ending)))).toBe(
      'errors.offboarding.cameBack',
    );
    await undo();

    // The executive proposes; the administrator, who recorded the enquiry, cannot approve.
    const { exitCaseId } = await as(hrExec, (s) => proposeAbsenceExit(s, ending));
    expect(
      await refusal(as(hrAdmin, (s) => decideExit(s, { caseId: exitCaseId, action: 'approve' }))),
    ).toBe('errors.offboarding.enquiryRecorder');
    // The approver reads it with the exit.
    expect((await as(st.approver, (s) => getExit(s, exitCaseId))).absence!.enquiry).toMatchObject(
      onRecord,
    );
    // The person sees nothing of the exit before it is decided.
    expect((await as(st.employees.asha, (s) => myAbsence(s)))[0]!.open).toBe(true);
    // Taken back by whoever proposed it, before approval, the case is open again and may be
    // proposed anew.
    await as(hrExec, (s) => withdrawExit(s, exitCaseId));
    expect(await as(hrExec, (s) => getAbsenceCase(s, ashaCase))).toMatchObject({
      stage: 'open',
      exitCaseId: null,
    });
    const again = await as(hrAdmin, (s) => proposeAbsenceExit(s, ending));
    // Who proposed it holds the right to approve exits, and still cannot approve this one.
    expect(
      await refusal(
        as(hrAdmin, (s) => decideExit(s, { caseId: again.exitCaseId, action: 'approve' })),
      ),
    ).not.toBe('NOT REFUSED');
    const decide = (input: Omit<Parameters<typeof decideExit>[1], 'caseId'>) =>
      as(st.approver, (s) => decideExit(s, { caseId: again.exitCaseId, ...input }));
    // Sent back, it is sent again on the same request and the case goes on waiting.
    await decide({ action: 'send_back', comment: 'Check the last day.' });
    expect(await as(hrExec, (s) => getAbsenceCase(s, ashaCase))).toMatchObject({
      stage: 'deciding',
      exitCaseId: again.exitCaseId,
    });
    await as(hrAdmin, (s) => resubmitExit(s, { caseId: again.exitCaseId }));
    // Notice after an absence is the policy's: the approver is shown it and cannot waive it.
    const shown = await as(st.approver, (s) => getExit(s, again.exitCaseId));
    expect(shown.can.setLastDay).toBe(false);
    expect(shown.absence!.unserved).toMatchObject({ recover: true, gratuityForfeited: false });
    expect(BigInt(shown.absence!.unserved!.amount!)).toBeGreaterThan(0n);
    const noSalary: Actor = {
      ...st.approver,
      grants: st.approver.grants.filter((g) => g.permission !== 'sensitive.salary.reveal'),
    };
    const hidden = await as(noSalary, (s) => getExit(s, again.exitCaseId));
    expect(hidden.absence!.unserved).toMatchObject({
      recover: true,
      amount: null,
      amountHidden: true,
    });
    expect(
      await refusal(decide({ action: 'approve', release: 'waiver', releaseReason: 'Let it go.' })),
    ).toBe('errors.offboarding.absenceRelease');
    // Turning up between the proposal and the approval stops it too.
    const gone = await seen('asha', '2026-11-20', 'work_from_home');
    expect(await refusal(decide({ action: 'approve' }))).toBe('errors.offboarding.cameBack');
    await gone();
    await decide({ action: 'approve' });

    const [exit] = await db().select().from(exitCases).where(eq(exitCases.id, again.exitCaseId));
    expect(exit).toMatchObject({
      reason: 'abandonment',
      stage: 'approved',
      approvedLastDay: '2026-10-06',
      noticeUnserved: true,
    });
    const view = await as(hrExec, (s) => getAbsenceCase(s, ashaCase));
    expect(view).toMatchObject({ stage: 'abandoned', exitStage: 'approved' });
    const actions = await db()
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.entityId, ashaCase));
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'offboarding.absence.opened',
        'offboarding.absence.pay_chosen',
        'offboarding.absence.notice_sent',
        'offboarding.absence.enquiry_recorded',
        'offboarding.absence.exit_proposed',
        'offboarding.absence.abandoned',
      ]),
    );
  });

  it('settles with the month already paid, and the supplementary run reproduces the figures', async () => {
    const [exit] = await db()
      .select()
      .from(exitCases)
      .where(
        and(
          eq(exitCases.personId, person('asha')),
          eq(exitCases.reason, 'abandonment'),
          eq(exitCases.stage, 'approved'),
        ),
      );
    const settlementId = exit!.settlementId!;
    expect(exit!.settlementProblem).toBeNull();
    // With no case behind the exit the answers are unknown, and the settlement says so.
    const link = (exitId: string | null) =>
      force('update absence_cases set exit_case_id = $1 where id = $2', [exitId, ashaCase]);
    await link(null);
    await as(st.preparer, (s) => recomputeSettlement(s, { id: settlementId }));
    const unknown = await as(st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Checking the figures.' }),
    );
    expect(unknown.problems).toContain('ABSENCE_TERMS_MISSING');
    await link(exit!.id);
    await as(st.preparer, (s) => recomputeSettlement(s, { id: settlementId }));
    const figures = await as(st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Checking the figures.' }),
    );
    expect(figures.problems).toEqual([]);
    const result = figures.result!;
    expect(result.status).toBe('ok');
    expect(result.notice).toMatchObject({ servedDays: 0, treatment: 'recover' });
    // What the run paid after 6 October comes back. By hand: the run paid 17 of 31 days, net
    // ₹31,307. For 1 to 6 October (6 of 31): basic 5,806 + HRA 2,323 + conveyance 2,800 and mobile
    // 750 (not prorated) + special 2,797 = 14,476, less PF 1,122, ESI 71 and PT 200 = ₹13,083.
    const back = result.items.find((i) => i.code === 'paid_after_leaving')!;
    expect(back.kind).toBe('recovery');
    // The one-off for days worked in October paid ₹1,760 more of the same month: ₹18,224 from the
    // run and that ₹1,760 are ₹19,984. Left out, it would be paid a second time.
    expect(ashaPaid).toBe(3130700n);
    expect(back.amount).toBe(1998400n);

    await as(hrAdmin, (s) =>
      overrideClearance(s, { caseId: exit!.id, reason: 'Nothing was issued to her.' }),
    );
    await as(st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    await as(st.verifier, (s) => verifySettlement(s, { id: settlementId }));
    await as(st.approver, (s) => approveSettlement(s, { id: settlementId }));

    today('2026-11-25');
    const supplementary = await as(st.preparer, (s) =>
      createRun(s, {
        payGroupId: st.team.payGroupId,
        kind: 'supplementary',
        month: '2026-10',
        label: 'Settlement after abandonment',
        payDate: '2026-11-25',
      }),
    );
    expect(
      await as(st.preparer, (s) =>
        addOneOffPeople(s, { runId: supplementary.id, personIds: [person('asha')] }),
      ),
    ).toBe(1);
    // The lock refuses a run whose figures differ from the approved settlement.
    await lock(supplementary.id);
    await as(st.releaser, (s) =>
      recordPayment(
        s,
        { runId: supplementary.id, paidOn: '2026-11-25', bankReference: 'INV-REF-1' },
        { now: clock },
      ),
    );
    const [row] = await db().select().from(settlements).where(eq(settlements.id, settlementId));
    expect(row!.status).toBe('paid');
    expect(row!.paidRunId).toBe(supplementary.id);
  });

  it('takes a resignation sent from the sign-in as an exit from the last day attended', async () => {
    today('2026-11-16');
    await attendance('dev', '2026-10-26', '2026-11-15', '2026-11-04');
    const devCase = (await as(hrExec, (s) => openAbsenceCase(s, { personId: person('dev') }))).id;
    const resigning = { caseId: devCase, outcome: 'resigned' as const, lastDay: '2026-11-04' };
    expect(await refusal(as(hrExec, (s) => proposeAbsenceExit(s, resigning)))).toBe(
      'errors.offboarding.resignationNotRecorded',
    );
    await as(devLogin, (s) =>
      replyToAbsence(s, { caseId: devCase, text: 'I resign. I have taken another job.' }),
    );
    const [reply] = (await as(hrExec, (s) => getAbsenceCase(s, devCase))).replies;
    const { exitCaseId } = await as(hrExec, (s) =>
      proposeAbsenceExit(s, { ...resigning, replyId: reply!.id }),
    );
    // The month closes, with loss of pay on the days after, before the exit is approved.
    today('2026-11-26');
    await closeAttendancePeriod(t, st.team, {
      from: '2026-10-26',
      to: '2026-11-25',
      absences: workingDays('2026-10-26', '2026-11-25', ['2026-11-11']).map((date) => ({
        person: 'dev' as const,
        date,
      })),
      holidays: ['2026-11-11'],
      now: clock,
    });
    const [request] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, exitCaseId))
      .orderBy(desc(approvalRequests.createdAt));
    await as(hrAdmin, (s) => approveRequest(s, request!.id, { comment: null }));
    const [exit] = await db().select().from(exitCases).where(eq(exitCases.id, exitCaseId));
    expect(exit).toMatchObject({
      reason: 'resignation',
      approvedLastDay: '2026-11-04',
      noticeUnserved: true,
    });
    // Loss of pay after the last day is not taken twice: the days worked in the month are paid.
    await as(st.preparer, (s) => recomputeSettlement(s, { id: exit!.settlementId! }));
    const { result } = await as(st.preparer, (s) =>
      getSettlementFigures(s, { id: exit!.settlementId!, reason: 'Checking the figures.' }),
    );
    // Paid for 1 to 4 November: the days after the last day are neither paid nor taken as loss.
    expect(result!.engine.facts.time).toMatchObject({
      employedTo: '2026-11-04',
      employedDays: '4',
      lopDays: '0',
      payableDays: '4',
    });
    const [closed] = await db().select().from(absenceCases).where(eq(absenceCases.id, devCase));
    expect(closed).toMatchObject({ stage: 'resigned', outcomeOn: '2026-11-16' });
    expect(await as(director, (s) => listAbsenceCases(s, { open: true }))).toEqual([]);
  });

  it('keeps the notice count the approver saw, and says when attendance later differs', async () => {
    today('2026-12-14');
    // November's run, so that what is owed later is only what an absence left unpaid. Dev's last
    // month is the settlement's to pay.
    const november = await as(st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-11' }),
    );
    await as(st.preparer, (s) =>
      excludePerson(s, {
        runId: november.id,
        personId: person('dev'),
        reason: 'Paid by the final settlement.',
      }),
    );
    await lock(november.id);
    // Not seen since the 25th: nothing of December's attendance period is there to be paid.
    await attendance('chetan', '2026-11-26', '2026-12-13', '2026-11-25');
    const login = await addEmployeeLogin(t, {
      name: st.team.fx.names.chetan,
      personId: person('chetan'),
    });
    const caseId = (await as(hrExec, (s) => openAbsenceCase(s, { personId: person('chetan') }))).id;
    // Leaving at the year end, so that December is the settlement's to pay and not a month whose
    // pay run it waits for.
    const theirs = await as(login, (s) =>
      resign(s, {
        note: 'Going home.',
        lastDay: '2026-12-31',
        releaseReason: 'Asked for this day.',
      }),
    );
    await as(hrExec, (s) => proposeAbsenceExit(s, { caseId, outcome: 'resigned' }));
    const shown = await as(st.approver, (s) => getExit(s, theirs.id));
    const served = shown.absence!.attended!.served;
    expect(served).toBeGreaterThan(0);
    const [request] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, theirs.id));
    // The manager accepts, whoever that is in the story.
    let accepted = false;
    for (const manager of [
      st.team.managers.lead,
      st.team.managers.head,
      st.team.managers.director,
    ]) {
      const answer = await refusal(
        as(manager, (s) => approveRequest(s, request!.id, { comment: null })),
      );
      accepted = answer === 'NOT REFUSED';
      if (accepted) break;
    }
    expect(accepted).toBe(true);
    const decide = (noticeServedSeen: number) =>
      as(st.approver, (s) =>
        decideExit(s, { caseId: theirs.id, action: 'approve', noticeServedSeen }),
      );
    expect(await refusal(decide(served + 1))).toBe('errors.offboarding.noticeChanged');
    await decide(served);
    const [exit] = await db().select().from(exitCases).where(eq(exitCases.id, theirs.id));
    // Asked for before the notice runs out: the approval keeps it as an early release.
    expect(exit).toMatchObject({
      stage: 'approved',
      noticeServedAtApproval: served,
      approvedLastDay: '2026-12-31',
      release: 'early_release',
      releaseReason: 'Asked for this day.',
      noticeUnserved: false,
    });

    // A week on, days that were still to come have passed without them.
    today('2026-12-21');
    await recorded('chetan', '2026-12-14', '2026-12-20');
    const id = exit!.settlementId!;
    await as(st.preparer, (s) => recomputeSettlement(s, { id }));
    expect((await as(st.preparer, (s) => getSettlement(s, { id }))).warnings).toContain(
      'NOTICE_ATTENDANCE_CHANGED',
    );
    const { result } = await as(st.preparer, (s) =>
      getSettlementFigures(s, { id, reason: 'Checking the figures.' }),
    );
    // Counted again: fewer days served than were approved, and the difference is named.
    expect(result!.notice.servedDays).toBeLessThan(served);
    expect((await as(st.preparer, (s) => getSettlement(s, { id }))).noticeExtra.days).toBe(
      served - result!.notice.servedDays,
    );
    // While the notice period still runs nothing is sent on: the days to come would pass as served.
    await as(hrAdmin, (s) =>
      overrideClearance(s, { caseId: exit!.id, reason: 'Nothing was issued to them.' }),
    );
    expect(await refusal(as(st.preparer, (s) => sendForVerification(s, { id })))).toBe(
      'errors.settlements.noticeStillRunning',
    );
  });

  let headCase = '';
  let januaryRun = '';
  /** The paid days December's close record gives the head, which is what is owed for it. */
  let decemberPaid = 0;
  /** What January's run still names as owed after an absence. */
  async function owedNamed(): Promise<(string | null)[]> {
    const { checks } = await as(st.preparer, (s) => runChecks(s, { runId: januaryRun }));
    const items = checks.find((c) => c.key === 'absence_owed')?.items ?? [];
    return items.filter((i) => i.personId === person('head')).map((i) => i.detail);
  }
  it('runs the reply time from delivery where the case says so, and keeps the version filed', async () => {
    today('2026-12-22');
    await attendance('head', '2026-11-26', '2026-12-21', '2026-11-27');
    headCase = (await as(hrExec, (s) => openAbsenceCase(s, { personId: person('head') }))).id;
    // The company's answer on this case: the time to reply runs from delivery.
    await force(
      `update absence_cases set terms = jsonb_set(terms, '{replyClockFrom}', '"delivery"')
        where id = $1`,
      [headCase],
    );
    const noticeId = await prepared(headCase);
    const post = async (trackingNumber: string) => {
      const uploadId = await upload(headCase);
      return as(hrExec, (s) =>
        recordDispatch(
          s,
          {
            noticeId,
            channel: 'registered_post',
            address: '3 Invented Street, Pune',
            sentOn: clock.toISOString().slice(0, 10),
            trackingNumber,
            uploadId,
          },
          deps(),
        ),
      );
    };
    const view = () => as(hrExec, (s) => getAbsenceCase(s, headCase));
    expect(await post('RX000000002IN')).toEqual({ replyDueOn: null });
    const first = (await view()).notices[0]!.dispatches[0]!;
    await as(hrExec, (s) =>
      recordDelivery(s, { dispatchId: first.id, outcome: 'returned', on: '2026-12-22' }),
    );
    // Come back undelivered, it counts for nothing and starts no clock.
    let shown = await view();
    expect(shown.notices[0]!.replyDueOn).toBeNull();
    expect(shown.notices[0]!.dispatches[0]).toMatchObject({
      counts: false,
      delivery: { outcome: 'returned', on: '2026-12-22' },
    });
    expect(shown.progress).toMatchObject({ canPrepare: false, complete: false });

    await post('RX000000003IN');
    today('2026-12-23');
    const second = (await view()).notices[0]!.dispatches[1]!;
    await as(hrExec, (s) =>
      recordDelivery(s, { dispatchId: second.id, outcome: 'delivered', on: '2026-12-23' }),
    );
    shown = await view();
    expect(shown.notices[0]!.replyDueOn).toBe('2026-12-30');
    expect(shown.notices[0]!.dispatches[1]!.proofChanged).toBe(false);

    // The receipt is replaced afterwards: the case says so and still opens the one it recorded.
    const documentId = shown.notices[0]!.dispatches[1]!.proofDocumentId!;
    await as(hrAdmin, (s) =>
      storeDocument(
        s,
        {
          typeKey: 'absence_record',
          documentId,
          ownerEntityType: 'people.person',
          ownerEntityId: person('head'),
          title: 'Receipt',
          fileName: 'receipt-again.pdf',
          mediaType: 'application/pdf',
          bytes: simplePdf('Receipt', ['Another invented receipt.']),
        },
        deps(),
      ),
    );
    expect((await view()).notices[0]!.dispatches[1]!.proofChanged).toBe(true);
    const link = await as(hrExec, (s) =>
      absenceDocumentLink(s, { caseId: headCase, documentId }, deps()),
    );
    expect(link.fileName).toBe('receipt.pdf');
  });

  it('keeps naming the days a person who came back is still owed for', async () => {
    today('2026-12-28');
    await recorded('head', '2026-12-22', '2026-12-27');
    const asked = await as(hrAdmin, (s) =>
      chooseAbsencePay(s, {
        caseId: headCase,
        month: '2026-12',
        choice: 'leave_out',
        reason: 'No day worked this month.',
      }),
    );
    await as(st.approver, (s) => decideAbsencePay(s, { choiceId: asked.id, action: 'approve' }));
    const december = workingDays('2026-11-26', '2026-12-25', ['2026-12-25']);
    await closeAttendancePeriod(t, st.team, {
      from: '2026-11-26',
      to: '2026-12-25',
      absences: (['head', 'chetan'] as const).flatMap((key) =>
        december.map((date) => ({ person: key, date })),
      ),
      holidays: ['2026-12-25'],
      now: clock,
    });
    const run = await as(st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-12' }),
    );
    await as(st.preparer, (s) =>
      excludePerson(s, { runId: run.id, personId: person('head'), reason: 'Away without notice.' }),
    );
    // Chetan's December is their leaving month: the settlement pays it.
    await as(st.preparer, (s) =>
      excludePerson(s, {
        runId: run.id,
        personId: person('chetan'),
        reason: 'Paid by the final settlement.',
      }),
    );
    await lock(run.id);

    // Left out of December's locked run, it cannot now be asked to be paid as days worked: that is
    // a pay run's to do. (The case's dates are moved for the question only: no day of December was
    // attended.)
    const [dates] = await db().select().from(absenceCases).where(eq(absenceCases.id, headCase));
    const attendedUntil = (last: string, from: string) =>
      force(`update absence_cases set last_attended_on = $1, absent_from = $2 where id = $3`, [
        last,
        from,
        headCase,
      ]);
    await attendedUntil('2026-12-01', '2026-12-02');
    expect(
      await refusal(
        as(hrAdmin, (s) =>
          chooseAbsencePay(s, {
            caseId: headCase,
            month: '2026-12',
            choice: 'pay_worked',
            reason: 'Pay what was worked.',
          }),
        ),
      ),
    ).toBe('errors.offboarding.monthLeftOut');
    await attendedUntil(dates!.lastAttendedOn, dates!.absentFrom);

    // Back at work from the 28th: four days of December worked and not paid.
    today('2027-01-04');
    await attendance('head', '2026-12-28', '2027-01-03', '2026-12-31');
    const view = await as(hrExec, (s) => getAbsenceCase(s, headCase));
    for (const day of view.days.filter((d) => d.date < '2026-12-28' && d.state === 'undecided'))
      await as(st.team.hr, (s) =>
        convertAbsenceToLossOfPay(s, {
          personId: person('head'),
          date: day.date,
          reason: 'Absent without leave.',
        }),
      );
    await as(hrAdmin, (s) => proposeReturn(s, { caseId: headCase, returnedOn: '2026-12-28' }));
    await as(st.approver, (s) => decideReturn(s, { caseId: headCase, action: 'approve' }));

    const next = await as(st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2027-01' }),
    );
    januaryRun = next.id;
    // December's run was locked without them, and the close record gives them paid days: that
    // figure, and no other, is what is said to be owed.
    const [was] = (
      await db().execute<{ milli: number }>(
        sql`select s.paid_days_milli as milli from period_close_snapshot_people s
            join payroll_runs r on r.attendance_period_id = s.period_id
            where r.id = ${run.id}::uuid and s.person_id = ${person('head')}::uuid
            order by s.created_at desc limit 1`,
      )
    ).rows;
    decemberPaid = Number(was!.milli) / 1000;
    const owed = `December 2026: ${decemberPaid} paid days from 26 November to 25 December, not paid: left out of the locked run`;
    expect(await owedNamed()).toEqual([owed]);
    // Nothing to pay is the close record's to say: no paid day, and nothing is owed.
    const paidDays = async (milli: number) =>
      force(
        `update period_close_snapshot_people set paid_days_milli = $1
          where person_id = $2 and period_id = (select attendance_period_id from payroll_runs where id = $3)`,
        [milli, person('head'), run.id],
      );
    await paidDays(0);
    expect(await owedNamed()).toEqual([]);
    await paidDays(Number(was!.milli));
    // With no figure for them in the close record, what is due cannot be told.
    const moveRecord = (from: string, to: string) =>
      force(
        `update period_close_snapshot_people set person_id = $1
          where person_id = $2 and period_id = (select attendance_period_id from payroll_runs where id = $3)`,
        [to, from, run.id],
      );
    const nobody = '00000000-0000-4000-8000-00000000abcd';
    await moveRecord(person('head'), nobody);
    expect(await owedNamed()).toEqual([
      'December 2026: not known (no close record for the person)',
    ]);
    await moveRecord(nobody, person('head'));

    // The span starts at the month last attended: a month paid by no run is named even where the
    // absence itself began in the next one.
    const fresh = () => as(hrExec, (s) => getAbsenceCase(s, headCase));
    const months = async () => (await fresh()).owed.map((o) => [o.month, o.state]);
    await attendedUntil('2026-09-30', '2026-10-01');
    // Every day of September on record: its run is simply still to be locked.
    await recorded('head', '2026-08-26', '2026-09-30');
    const september = async () => (await fresh()).owed.find((o) => o.month === '2026-09');
    expect(await september()).toMatchObject({ state: 'not_run', unknown: 0, noRun: false });
    // A day with no record is said while attendance can still be put right, run or no run.
    const [missing] = await db()
      .delete(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.personId, person('head')),
          eq(attendanceDailyRecords.workDate, '2026-09-15'),
        ),
      )
      .returning();
    expect(await september()).toMatchObject({ state: 'unknown', unknown: 1 });
    await db().insert(attendanceDailyRecords).values(missing!);
    // With no pay group of the case's company taking them, which run it is cannot be told.
    const company = (id: string) =>
      force(`update absence_cases set legal_entity_id = $1 where id = $2`, [id, headCase]);
    const [mineNow] = await db().select().from(absenceCases).where(eq(absenceCases.id, headCase));
    await company(nobody);
    expect(
      (await as(hrAdmin, (s) => getAbsenceCase(s, headCase))).owed.find(
        (o) => o.month === '2026-09',
      ),
    ).toMatchObject({ state: 'unknown', noRun: true, unknown: 0 });
    await company(mineNow!.legalEntityId!);
    // The old system paid September: the approved opening figures release it.
    const real = openingPaySource();
    registerOpeningPaySource({
      coverage: async (_s, query) =>
        new Map(
          query.personIds.map((id) => [
            id,
            id === person('head')
              ? [
                  {
                    id: nobody,
                    legalEntityId: mineNow!.legalEntityId!,
                    kind: 'figures' as const,
                    months: ['2026-09'],
                  },
                ]
              : [],
          ]),
        ),
      months: async () => new Map(),
      monthsBetween: async () => [],
    });
    expect(await september()).toBeUndefined();
    if (real) registerOpeningPaySource(real);
    else resetOpeningPaySource();
    await attendedUntil(dates!.lastAttendedOn, dates!.absentFrom);

    // A transfer as the product makes one: the live row keeps its id and takes the new seat, and
    // the old seat is written as a closed row naming it. Nothing owed is lost by it.
    const [job] = await db()
      .select()
      .from(employments)
      .where(eq(employments.id, dates!.employmentId));
    const seat = '00000000-0000-4000-8000-00000000beef';
    await force(`insert into positions (id, org_id, code) values ($1, $2, 'TEST-MOVE')`, [
      seat,
      t.orgId,
    ]);
    await force(
      `insert into position_versions (org_id, position_id, effective_from, title, designation_id,
         department_id, grade_id, legal_entity_id, location_id, cost_centre_id,
         reports_to_position_id)
       select org_id, $1, '2026-01-01', title, designation_id, department_id, grade_id,
         legal_entity_id, location_id, cost_centre_id, reports_to_position_id
       from position_versions where position_id = $2 and effective_to is null`,
      [seat, job!.positionId],
    );
    await as(hrAdmin, (s) =>
      moveSeat(s, {
        employmentId: job!.id,
        toPositionId: seat,
        onDate: '2026-12-01',
        reason: 'Moved for the test.',
      }),
    );
    expect(await months()).toContainEqual(['2026-12', 'owed']);
    // The service began before the move: a day of the old seat's time with no record is seen.
    const [before] = await db()
      .delete(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.personId, person('head')),
          eq(attendanceDailyRecords.workDate, '2026-11-27'),
        ),
      )
      .returning();
    expect((await fresh()).owed.find((o) => o.month === '2026-12')).toMatchObject({
      state: 'unknown',
      unknown: 1,
    });
    await db().insert(attendanceDailyRecords).values(before!);
    await force(`update employments set position_id = $2, start_date = $3 where id = $1`, [
      job!.id,
      job!.positionId,
      job!.startDate,
    ]);
    await force(`delete from employments where continued_by_employment_id = $1`, [job!.id]);

    // Another job's row in December's locked run releases nothing of this one: not a second job
    // beside it, nor one taken up after leaving it in the same month.
    const other = '00000000-0000-4000-8000-00000000c0de';
    await force(
      `insert into employments (id, org_id, person_id, position_id, start_date, source)
       values ($1, $2, $3, $4, '2026-01-01', 'test-other')`,
      [other, t.orgId, person('head'), seat],
    );
    const [leftOut] = await db()
      .select()
      .from(payrollRunPeople)
      .where(
        and(eq(payrollRunPeople.runId, run.id), eq(payrollRunPeople.personId, person('head'))),
      );
    await force(
      `update payroll_run_people set employment_id = $1, state = 'included', reason = null
        where id = $2`,
      [other, leftOut!.id],
    );
    expect(await months()).toContainEqual(['2026-12', 'owed']);
    // Rehired after leaving in mid-December, and paid for the new job that month.
    await force(`update employments set start_date = '2026-12-20' where id = $1`, [other]);
    await force(`update employments set end_date = '2026-12-15' where id = $1`, [job!.id]);
    expect(await months()).toContainEqual(['2026-12', 'owed']);
    await force(
      `update payroll_run_people set employment_id = $1, state = 'excluded', reason = $2
        where id = $3`,
      [job!.id, leftOut!.reason, leftOut!.id],
    );
    await force(`update employments set end_date = $2 where id = $1`, [job!.id, job!.endDate]);
    await force(`delete from employments where id = $1`, [other]);

    // A leaver is in no later run's rows: the run of their pay group names the month all the same.
    const [mine] = await db()
      .delete(payrollRunPeople)
      .where(
        and(eq(payrollRunPeople.runId, januaryRun), eq(payrollRunPeople.personId, person('head'))),
      )
      .returning();
    // With no row, January's run does not pay them either, and it is still to be locked.
    expect(await owedNamed()).toEqual([owed, 'January 2027: its pay run has still to be locked']);
    await db().insert(payrollRunPeople).values(mine!);
    // Owed whatever the case ended as, not only after a return.
    await force(`update absence_cases set stage = 'superseded' where id = $1`, [headCase]);
    expect(await owedNamed()).toHaveLength(1);
    await force(`update absence_cases set stage = 'returned' where id = $1`, [headCase]);
    // Owed is what the records and the runs say, not what was chosen: with the choice refused, as
    // when HR only leaves the person out on the run itself, the month is owed all the same.
    const choice = (status: string) =>
      force(`update absence_pay_choices set status = $1 where id = $2`, [status, asked.id]);
    await choice('rejected');
    expect(await owedNamed()).toEqual([owed]);
    await choice('approved');
    // A day nothing is known of is said as unknown, never counted as nothing.
    const [gone] = await db()
      .delete(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.personId, person('head')),
          eq(attendanceDailyRecords.workDate, '2026-12-02'),
        ),
      )
      .returning();
    expect(await owedNamed()).toEqual([
      'December 2026: not known (1 days with no attendance record)',
    ]);
    // The two sources disagree here: the closed period's record still gives paid days, while
    // attendance knows nothing of one. The unknown wins, on the case as on the run.
    const unsure = (await as(hrExec, (s) => getAbsenceCase(s, headCase))).owed.find(
      (o) => o.month === '2026-12',
    )!;
    expect(unsure).toMatchObject({ state: 'unknown', unknown: 1 });
    expect(unsure.days).toBe(decemberPaid);
    // Put back as it was: the period is closed, so nothing would work the day out again.
    await db().insert(attendanceDailyRecords).values(gone!);
  });

  it('holds the settlement until a pay run has paid the months left out', async () => {
    today('2027-01-04');
    // Leaving in January, so that December is the one month before it.
    const theirs = await as(st.team.managers.head, (s) =>
      resign(s, {
        note: 'Moving on.',
        lastDay: '2027-01-29',
        releaseReason: 'Asked for this day.',
      }),
    );
    const [request] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, theirs.id));
    for (const manager of [st.team.managers.director, st.team.managers.lead]) {
      const answer = await refusal(
        as(manager, (s) => approveRequest(s, request!.id, { comment: null })),
      );
      if (answer === 'NOT REFUSED') break;
    }
    await as(st.approver, (s) => decideExit(s, { caseId: theirs.id, action: 'approve' }));
    const [exit] = await db().select().from(exitCases).where(eq(exitCases.id, theirs.id));
    const id = exit!.settlementId!;
    const compute = async () => {
      await as(st.preparer, (s) => recomputeSettlement(s, { id }));
      return as(st.preparer, (s) => getSettlement(s, { id }));
    };
    const held = await compute();
    expect(held.problems).toContain('LEFT_OUT_OWED');
    expect(held.owedMonths).toEqual([
      {
        month: '2026-12-01',
        state: 'owed',
        days: decemberPaid,
        from: '2026-11-26',
        to: '2026-12-25',
        unknown: 0,
        noRun: false,
      },
    ]);
    // The leaving month is the settlement's once there is one; cancelled, it is named again.
    const named = async () =>
      (await as(hrExec, (s) => getAbsenceCase(s, headCase))).owed.map((o) => o.month);
    expect(await named()).not.toContain('2027-01');
    const stood = async (status: string) =>
      force(`update settlements set status = $1 where id = $2`, [status, id]);
    await stood('cancelled');
    expect(await named()).toContain('2027-01');
    await stood('draft');
    expect(held.resultStatus).toBe('blocked');

    // A supplementary run of that month pays it, and only then do both let go.
    const supplementary = await as(st.preparer, (s) =>
      createRun(s, {
        payGroupId: st.team.payGroupId,
        kind: 'supplementary',
        month: '2026-12',
        label: 'Left out while away',
        payDate: '2027-01-04',
      }),
    );
    // Both were left out of December's run by hand, so both are listed. HR includes Head; Chetan's
    // December is the settlement's, so he stays left out.
    const listed = async () =>
      new Map(
        (await as(st.preparer, (s) => listRunPeople(s, { runId: supplementary.id }))).map((r) => [
          r.personId,
          r.state,
        ]),
      );
    expect(await listed()).toEqual(
      new Map([
        [person('head'), 'excluded'],
        [person('chetan'), 'excluded'],
      ]),
    );
    await includeListed(db(), st.preparer, supplementary.id, [person('head')]);
    await lock(supplementary.id);
    expect((await listed()).get(person('chetan'))).toBe('excluded');
    const free = await compute();
    expect(free.problems).not.toContain('LEFT_OUT_OWED');
    expect(free.owedMonths).toEqual([]);
    expect(await owedNamed()).toEqual([]);
  });

  it('will not approve a settlement until the days found absent are recovered or waived', async () => {
    today('2027-01-20');
    const [exit] = await db()
      .select()
      .from(exitCases)
      .where(and(eq(exitCases.personId, person('chetan')), eq(exitCases.reason, 'resignation')));
    const id = exit!.settlementId!;
    await recorded('chetan', '2026-12-21', exit!.approvedLastDay!);
    const toVerified = async () => {
      await as(st.preparer, (s) => recomputeSettlement(s, { id }));
      await as(st.preparer, (s) => sendForVerification(s, { id }));
      await as(st.verifier, (s) => verifySettlement(s, { id }));
    };
    const attended = (date: string, status: 'present' | 'absent') =>
      db()
        .update(attendanceDailyRecords)
        .set({ status })
        .where(
          and(
            eq(attendanceDailyRecords.personId, person('chetan')),
            eq(attendanceDailyRecords.workDate, date),
          ),
        );
    const shown = () => as(st.preparer, (s) => getSettlement(s, { id }));
    const approve = (recoverNoticeDays?: number) =>
      as(st.approver, (s) => approveSettlement(s, { id, recoverNoticeDays }));
    await attended('2026-12-15', 'present');
    await toVerified();
    const found = (await shown()).noticeExtra.days;
    expect(found).toBeGreaterThan(0);
    // A page naming another number is refused: what is recovered is what was read.
    expect(await refusal(approve(found + 1))).toBe('errors.settlements.noticeDaysChanged');
    // Attendance changed after checking: figures that no longer hold are not approved.
    await attended('2026-12-16', 'present');
    expect(await refusal(approve(found))).toBe('errors.settlements.stale');
    await attended('2026-12-16', 'absent');
    expect(await refusal(approve())).toBe('errors.settlements.noticeDaysDecision');
    await as(st.approver, (s) => waiveNoticeDays(s, { id, reason: 'Agreed with the site head.' }));
    expect((await shown()).status).toBe('draft');
    await toVerified();
    expect((await shown()).noticeExtra).toMatchObject({ days: 0, decision: 'waive' });
    // One more day turns out absent than the waiver was given for: it is asked again.
    await as(st.approver, (s) => sendBackSettlement(s, { id, comment: 'Attendance corrected.' }));
    await attended('2026-12-15', 'absent');
    await toVerified();
    expect((await shown()).noticeExtra).toMatchObject({ days: found + 1, decision: null });
    expect(await refusal(approve())).toBe('errors.settlements.noticeDaysDecision');
    // The page as it was before the last change still says the old number.
    expect(await refusal(approve(found))).toBe('errors.settlements.noticeDaysChanged');
    await approve(found + 1);
    expect((await shown()).status).toBe('approved');
  });
});
