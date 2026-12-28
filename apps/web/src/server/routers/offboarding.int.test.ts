import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedAssetsForTest } from '@solarhr/module-assets/testing';
import { seedOffboardingForTest } from '@solarhr/module-offboarding/testing';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

/* Who may call what on the offboarding routes (WP-54). */

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2030-01-15';

/** The records the calls are about: made-up ids, or real ones for the permission test. */
interface Ids {
  caseId: string;
  personId: string;
  changeId: string;
  itemId: string;
  letterId: string;
  absenceId: string;
  noticeId: string;
  dispatchId: string;
  choiceId: string;
}
const NOWHERE: Ids = {
  caseId: ID,
  personId: ID,
  changeId: ID,
  itemId: ID,
  letterId: ID,
  absenceId: ID,
  noticeId: ID,
  dispatchId: ID,
  choiceId: ID,
};

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test. */
const calls: Record<string, (c: Caller, i: Ids) => Promise<unknown>> = {
  'offboarding.mine.get': (c) => c.offboarding.mine.get(),
  'offboarding.mine.resign': (c) => c.offboarding.mine.resign({ lastDay: DATE }),
  'offboarding.mine.withdraw': (c, i) => c.offboarding.mine.withdraw({ caseId: i.caseId }),
  'offboarding.mine.interview': (c, i) => c.offboarding.mine.interview({ caseId: i.caseId }),
  'offboarding.mine.answer': (c, i) => c.offboarding.mine.answer({ caseId: i.caseId, answers: {} }),
  'offboarding.mine.letter': (c, i) => c.offboarding.mine.letter({ letterId: i.letterId }),
  'offboarding.list': (c) => c.offboarding.list(),
  'offboarding.get': (c, i) => c.offboarding.get({ caseId: i.caseId }),
  'offboarding.forPerson': (c, i) => c.offboarding.forPerson({ personId: i.personId }),
  'offboarding.options': (c, i) => c.offboarding.options({ personId: i.personId }),
  'offboarding.candidates': (c) => c.offboarding.candidates({ q: 'a' }),
  'offboarding.absence.candidates': (c) => c.offboarding.absence.candidates(),
  'offboarding.absence.list': (c) => c.offboarding.absence.list({ open: true }),
  'offboarding.absence.get': (c, i) => c.offboarding.absence.get({ caseId: i.absenceId }),
  'offboarding.absence.open': (c, i) => c.offboarding.absence.open({ personId: i.personId }),
  'offboarding.absence.prepareNotice': (c, i) =>
    c.offboarding.absence.prepareNotice({ caseId: i.absenceId }),
  'offboarding.absence.upload': (c, i) =>
    c.offboarding.absence.upload({
      caseId: i.absenceId,
      purpose: 'proof',
      fileName: 'receipt.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 10,
    }),
  'offboarding.absence.dispatch': (c, i) =>
    c.offboarding.absence.dispatch({
      noticeId: i.noticeId,
      channel: 'by_hand',
      address: '1 Invented Road',
      sentOn: DATE,
      witness: 'A Witness',
    }),
  'offboarding.absence.recordReply': (c, i) =>
    c.offboarding.absence.recordReply({
      caseId: i.absenceId,
      way: 'post',
      receivedOn: DATE,
      text: 'Invented reply',
      uploadId: ID,
    }),
  'offboarding.absence.recordEnquiry': (c, i) =>
    c.offboarding.absence.recordEnquiry({
      caseId: i.absenceId,
      heldOn: DATE,
      heldBy: 'An enquiry officer',
      attended: false,
      response: null,
      finding: 'Invented finding.',
      uploadId: ID,
    }),
  'offboarding.absence.proposeReturn': (c, i) =>
    c.offboarding.absence.proposeReturn({ caseId: i.absenceId, returnedOn: DATE }),
  'offboarding.absence.decideReturn': (c, i) =>
    c.offboarding.absence.decideReturn({ caseId: i.absenceId, action: 'reject' }),
  'offboarding.absence.proposeExit': (c, i) =>
    c.offboarding.absence.proposeExit({ caseId: i.absenceId, outcome: 'abandoned' }),
  'offboarding.absence.choosePay': (c, i) =>
    c.offboarding.absence.choosePay({
      caseId: i.absenceId,
      month: '2030-01',
      choice: 'leave_out',
      reason: 'Away without notice',
    }),
  'offboarding.absence.retryNotice': (c, i) =>
    c.offboarding.absence.retryNotice({ noticeId: i.noticeId }),
  'offboarding.absence.delivery': (c, i) =>
    c.offboarding.absence.delivery({ dispatchId: i.dispatchId, outcome: 'delivered', on: DATE }),
  'offboarding.absence.withdrawReturn': (c, i) =>
    c.offboarding.absence.withdrawReturn({ caseId: i.absenceId }),
  'offboarding.absence.resubmitReturn': (c, i) =>
    c.offboarding.absence.resubmitReturn({ caseId: i.absenceId, returnedOn: DATE }),
  'offboarding.absence.decidePay': (c, i) =>
    c.offboarding.absence.decidePay({ choiceId: i.choiceId, action: 'reject' }),
  'offboarding.absence.withdrawPay': (c, i) =>
    c.offboarding.absence.withdrawPay({ choiceId: i.choiceId }),
  'offboarding.absence.caseOfPay': (c, i) =>
    c.offboarding.absence.caseOfPay({ choiceId: i.choiceId }),
  'offboarding.absence.document': (c, i) =>
    c.offboarding.absence.document({ caseId: i.absenceId, documentId: ID }),
  'offboarding.absence.mine': (c) => c.offboarding.absence.mine(),
  'offboarding.absence.reply': (c, i) =>
    c.offboarding.absence.reply({ caseId: i.absenceId, text: 'Invented reply' }),
  'offboarding.noticeChoices': (c) =>
    c.offboarding.noticeChoices({ reason: 'termination', lastDay: DATE }),
  'offboarding.raise': (c, i) =>
    c.offboarding.raise({
      personId: i.personId,
      reason: 'termination',
      noticeStart: DATE,
      lastDay: DATE,
    }),
  'offboarding.decide': (c, i) => c.offboarding.decide({ caseId: i.caseId, action: 'reject' }),
  'offboarding.resubmit': (c, i) => c.offboarding.resubmit({ caseId: i.caseId }),
  'offboarding.withdraw': (c, i) => c.offboarding.withdraw({ caseId: i.caseId }),
  'offboarding.resume': (c, i) =>
    c.offboarding.resume({ caseId: i.caseId, reason: 'Taken up again', lastDay: DATE }),
  'offboarding.close': (c, i) => c.offboarding.close({ caseId: i.caseId, reason: 'Left too long' }),
  'offboarding.dismiss': (c, i) => c.offboarding.dismiss({ caseId: i.caseId, reason: 'Renewed' }),
  'offboarding.change.request': (c, i) =>
    c.offboarding.change.request({ caseId: i.caseId, kind: 'withdraw', reason: 'Staying on' }),
  'offboarding.change.withdraw': (c, i) => c.offboarding.change.withdraw({ changeId: i.changeId }),
  'offboarding.change.caseOf': (c, i) => c.offboarding.change.caseOf({ changeId: i.changeId }),
  'offboarding.clearance.queue': (c) => c.offboarding.clearance.queue(),
  'offboarding.clearance.signOff': (c, i) =>
    c.offboarding.clearance.signOff({ itemId: i.itemId, status: 'cleared' }),
  'offboarding.clearance.assets': (c, i) => c.offboarding.clearance.assets({ caseId: i.caseId }),
  'offboarding.clearance.override': (c, i) =>
    c.offboarding.clearance.override({ caseId: i.caseId, reason: 'Paying before clearance' }),
  'offboarding.clearTypedExit': (c, i) =>
    c.offboarding.clearTypedExit({ personId: i.personId, reason: 'Typed by mistake' }),
  'offboarding.settlement.open': (c, i) => c.offboarding.settlement.open({ caseId: i.caseId }),
  'offboarding.restoreAccess': (c, i) =>
    c.offboarding.restoreAccess({ caseId: i.caseId, reason: 'Reinstated after appeal' }),
  'offboarding.letters.signatories': (c, i) =>
    c.offboarding.letters.signatories({ caseId: i.caseId }),
  'offboarding.letters.prepare': (c, i) =>
    c.offboarding.letters.prepare({ caseId: i.caseId, signerUserId: ID }),
  'offboarding.letters.sign': (c, i) =>
    c.offboarding.letters.sign({ letterId: i.letterId, method: 'typed', typedName: 'Nobody Demo' }),
  'offboarding.letters.link': (c, i) => c.offboarding.letters.link({ letterId: i.letterId }),
  'offboarding.interview.get': (c, i) => c.offboarding.interview.get({ caseId: i.caseId }),
  'offboarding.interview.record': (c, i) =>
    c.offboarding.interview.record({ caseId: i.caseId, answers: {} }),
  'offboarding.rehire': (c, i) =>
    c.offboarding.rehire({ caseId: i.caseId, status: 'eligible', reason: 'Good work' }),
};

/** About the caller's own exit by design: no HR permission needed, and nothing of anyone else. */
const OWN = ['offboarding.mine.get', 'offboarding.mine.resign', 'offboarding.absence.mine'];

const ROLES = ['admin', 'hradmin', 'hrexec', 'manager', 'interviewer', 'payroll', 'director'];

describe.skipIf(!gate.available)('offboarding router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedSettlementsForTest(t);
    await seedAssetsForTest(t);
    await seedOffboardingForTest(t);
  }, 300_000);
  afterAll(async () => {
    await t?.drop();
  });

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const as = (key: string) =>
    createCaller(
      contextFor({
        userId: t.userId(key),
        orgId: t.orgId,
        userType: key === 'candidate' ? 'candidate' : 'staff',
        twoFactorEnabled: true,
      }),
    );
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };
  const paths = () =>
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('offboarding.'));

  it('has a case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses on each of these absence routes a user who lacks the permission for its act', async () => {
    // The HR executive may not approve; the director may not record or propose; a manager does
    // not read cases. The ids lead nowhere: the refusal comes before anything is looked up.
    const refused: [procedure: string, who: string][] = [
      ['offboarding.absence.decidePay', 'hrexec'],
      ['offboarding.absence.delivery', 'director'],
      ['offboarding.absence.retryNotice', 'director'],
      ['offboarding.absence.resubmitReturn', 'director'],
      ['offboarding.absence.withdrawReturn', 'director'],
      ['offboarding.absence.withdrawPay', 'director'],
      ['offboarding.absence.recordEnquiry', 'director'],
      ['offboarding.absence.caseOfPay', 'manager'],
    ];
    for (const [procedure, who] of refused)
      expect(await code(calls[procedure]!(as(who), NOWHERE)), procedure).toBe('FORBIDDEN');
  });

  it('refuses signed-out callers everywhere', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths())
      expect(await code(calls[path]!(signedOut, NOWHERE)), path).toBe('UNAUTHORIZED');
  });

  it('refuses an employee everything but their own exit', async () => {
    const employee = as('employee');
    for (const path of paths()) {
      const result = await code(calls[path]!(employee, NOWHERE));
      if (OWN.includes(path)) expect(result, path).toBe('OK');
      else
        expect(
          ['FORBIDDEN', 'NOT_FOUND', 'BAD_REQUEST', 'CONFLICT'],
          `${path}: ${result}`,
        ).toContain(result);
    }
    // An employee reads no exit list, no case and nobody's exit interview.
    expect(await code(employee.offboarding.list())).toBe('FORBIDDEN');
    expect(await code(employee.offboarding.clearance.queue())).toBe('FORBIDDEN');
  });

  it('gives a candidate login nothing', async () => {
    const candidate = as('candidate');
    for (const path of paths()) {
      const result = await code(calls[path]!(candidate, NOWHERE));
      expect(['FORBIDDEN', 'NOT_FOUND'], `${path}: ${result}`).toContain(result);
    }
  });

  it('opens the exit list only to case readers and resignation reviewers, and the queue to clearance holders', async () => {
    const list: Record<string, string> = {};
    const queue: Record<string, string> = {};
    for (const role of ROLES) {
      list[role] = await code(as(role).offboarding.list());
      queue[role] = await code(as(role).offboarding.clearance.queue());
    }
    expect(list).toEqual({
      admin: 'OK',
      hradmin: 'OK',
      hrexec: 'OK',
      manager: 'OK',
      interviewer: 'FORBIDDEN',
      payroll: 'FORBIDDEN',
      director: 'OK',
    });
    expect(queue).toEqual({
      admin: 'OK',
      hradmin: 'OK',
      hrexec: 'OK',
      manager: 'FORBIDDEN',
      interviewer: 'FORBIDDEN',
      payroll: 'OK',
      director: 'FORBIDDEN',
    });
  });

  it('refuses a person with no rights every procedure, on records that exist', async () => {
    const hrExec = as('hrexec');
    const personId = t.id('person:POS-0007');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const { id: caseId } = await hrExec.offboarding.raise({
      personId,
      reason: 'end_of_contract',
      noticeStart: today,
      lastDay: '2030-01-15',
    });
    const insert = async (text: string, values: unknown[]) =>
      (await t.client.pool.query<{ id: string }>(`${text} returning id`, values)).rows[0]!.id;
    const real: Ids = {
      caseId,
      personId,
      absenceId: '',
      noticeId: '',
      dispatchId: '',
      choiceId: '',
      changeId: await insert(
        `insert into exit_case_changes (org_id, case_id, person_id, kind, reason, requested_by)
         values ($1, $2, $3, 'withdraw', 'Asked by someone else', $4)`,
        [t.orgId, caseId, personId, t.userId('hrexec')],
      ),
      itemId: await insert(
        `insert into exit_clearance_items
           (org_id, case_id, person_id, item_key, department, label, permission)
         values ($1, $2, $3, 'it', 'IT', 'Laptop', 'offboarding.clearance.it')`,
        [t.orgId, caseId, personId],
      ),
      letterId: await insert(
        `insert into exit_letters
           (org_id, case_id, person_id, kind, status, signer_user_id, document_id)
         values ($1, $2, $3, 'experience', 'ready', $4, gen_random_uuid())`,
        [t.orgId, caseId, personId, t.userId('director')],
      ),
    };
    real.absenceId = await insert(
      `insert into absence_cases
         (org_id, person_id, employment_id, source, opened_on, last_attended_on, absent_from,
          notice_plan, policy_version_id, terms)
       select $1, $2, e.id, 'manual', $3, '2026-01-01', '2026-01-02',
              '[{"step":1,"template":"final","replyDays":7}]'::jsonb, 'x', '{}'::jsonb
         from employments e where e.person_id = $2 limit 1`,
      [t.orgId, personId, today],
    );
    real.noticeId = await insert(
      `insert into absence_notices (org_id, case_id, person_id, step, template, made_on)
       values ($1, $2, $3, 1, 'final', $4)`,
      [t.orgId, real.absenceId, personId, today],
    );
    real.dispatchId = await insert(
      `insert into absence_dispatches
         (org_id, case_id, notice_id, person_id, channel, sent_on, address_enc,
          tracking_number, proof_document_id)
       values ($1, $2, $3, $4, 'registered_post', $5, 'x', 'RX1', gen_random_uuid())`,
      [t.orgId, real.absenceId, real.noticeId, personId, today],
    );
    real.choiceId = await insert(
      `insert into absence_pay_choices (org_id, case_id, person_id, month, choice, reason)
       values ($1, $2, $3, '2026-01-01', 'leave_out', 'Invented reason')`,
      [t.orgId, real.absenceId, personId],
    );
    // A staff login with no role at all, and nobody's record: never the person in question.
    await t.client.pool.query(`update people set user_id = null where user_id = $1`, [
      t.userId('interviewer'),
    ]);
    await t.client.pool.query(`delete from role_assignments where user_id = $1`, [
      t.userId('interviewer'),
    ]);
    const nobody = as('interviewer');
    /** Where the record itself is hidden, or only its own raiser or signer may act. */
    const HIDDEN = [
      'offboarding.mine.withdraw',
      'offboarding.mine.interview',
      'offboarding.get',
      'offboarding.forPerson',
      'offboarding.decide',
      'offboarding.resubmit',
      'offboarding.withdraw',
      'offboarding.change.withdraw',
      'offboarding.letters.sign',
      'offboarding.interview.get',
    ];
    for (const path of paths())
      expect(await code(calls[path]!(nobody, real)), path).toBe(
        HIDDEN.includes(path) ? 'NOT_FOUND' : 'FORBIDDEN',
      );
  });
});
