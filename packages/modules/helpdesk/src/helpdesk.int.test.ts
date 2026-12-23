import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '@solarhr/db';
import { eq } from '@solarhr/db/orm';
import { withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  addNote,
  assignCase,
  closeCase,
  getCase,
  helpdeskWork,
  listCategories,
  listFaq,
  myCases,
  queue,
  raiseCase,
  reopenCase,
  reply,
  resolveCase,
  saveCategory,
  saveFaq,
  setHelpdeskClockOverride,
  suggestFaq,
} from './index';
import { addLogin, grantRole, seedHelpdeskForTest } from './testing';

/*
 * Ordinary help cases told end to end with a moved clock: a case meets and breaches its targets, the
 * clock stops while the case waits for the employee, internal notes never reach the employee, a
 * sensitive category is its owner group's alone, a resolved case reopens inside its days and not after.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm = '10:00') => new Date(`${date}T${hhmm}:00+05:30`);
let clock = at('2026-12-07');
const hours = (h: number) => new Date(at('2026-12-07').getTime() + h * 3_600_000);

describe.skipIf(!gate.available)('help cases (database)', () => {
  let t: SeededTestDatabase;
  let asha: Actor;
  let bala: Actor;
  let desk: Actor; // HR executive
  let hrAdmin: Actor;
  let payroll: Actor;
  let admin: Actor;
  let leave = '';
  let personal = '';
  let pay = '';
  let caseId = '';
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const code = async (promise: PromiseLike<unknown>): Promise<string | null> => {
    try {
      await promise;
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? (error as Error).message;
    }
  };
  const category = async (key: string) =>
    (await as(desk, (s) => listCategories(s))).find((c) => c.key === key)!.id;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedHelpdeskForTest(t);
    setHelpdeskClockOverride(() => clock);
    asha = await addLogin(t, { name: 'Asha Demo-Help', roleKey: 'employee' });
    bala = await addLogin(t, { name: 'Bala Demo-Help', roleKey: 'employee' });
    await grantRole(t, 'hrexec', 'hr_executive');
    desk = await t.actor('hrexec');
    hrAdmin = await t.actor('hradmin');
    payroll = await t.actor('payroll');
    admin = await t.actor('admin');
    leave = await category('leave');
    personal = await category('personal');
    pay = await category('pay');
  }, 300_000);

  afterAll(async () => {
    setHelpdeskClockOverride(null);
    await t?.drop();
  });

  it('opens a case and runs the first-response clock from the targets of its category', async () => {
    clock = hours(0);
    const raised = await as(asha, (s) =>
      raiseCase(s, {
        categoryId: leave,
        priority: 'normal',
        subject: 'My earned leave balance looks wrong',
        body: 'It shows three days and I expected eleven.',
      }),
    );
    caseId = raised.id;
    expect(raised.reference).toMatch(/^HD-[A-Z]{3}-[A-Z]{3}$/);
    clock = hours(3);
    let row = (await as(desk, (s) => queue(s))).find((r) => r.id === caseId)!;
    expect(row.firstResponse).toMatchObject({ state: 'running', minutes: 300 });
    expect(row.breaching).toBe(false);
    clock = hours(7);
    row = (await as(desk, (s) => queue(s))).find((r) => r.id === caseId)!;
    expect(row.firstResponse?.state).toBe('at_risk');
    clock = hours(9);
    row = (await as(desk, (s) => queue(s, { filter: 'breaching' }))).find((r) => r.id === caseId)!;
    expect(row.firstResponse).toMatchObject({ state: 'breached', minutes: -60 });
    expect(row.breaching).toBe(true);
    const work = await as(desk, (s) => helpdeskWork(s));
    expect(work.desk).toMatchObject({ open: 1, unassigned: 1, breaching: 1 });
  });

  it('breaches the first response when the answer comes late, and stops that clock', async () => {
    clock = hours(9);
    await as(desk, (s) => reply(s, { caseId, body: 'Looking at it now.', waitForEmployee: true }));
    const detail = await as(desk, (s) => getCase(s, caseId));
    expect(detail.status).toBe('waiting_employee');
    expect(detail.ownerName).not.toBeNull();
    expect(detail.firstResponse).toMatchObject({ state: 'breached', minutes: 540 });
    // The answer is done: the case is no longer "breaching" for its first response.
    expect(detail.breaching).toBe(false);
  });

  it('stops the clock while it waits for the employee and restarts it when they answer', async () => {
    clock = hours(20);
    let row = (await as(desk, (s) => queue(s))).find((r) => r.id === caseId)!;
    // Open for 9 hours, then waiting: the resolution clock still reads 9 hours.
    expect(row.resolution).toMatchObject({ state: 'running', minutes: 72 * 60 - 540 });
    clock = hours(30);
    await as(asha, (s) => reply(s, { caseId, body: 'The joining date is 1 April.' }));
    clock = hours(31);
    row = (await as(desk, (s) => queue(s))).find((r) => r.id === caseId)!;
    // 9 hours before the pause, 1 hour after the answer: 10 hours of 72.
    expect(row.resolution!.minutes).toBe(72 * 60 - 600);
    expect(row.status).toBe('open');
    // Every change of status is audited, the move into and out of waiting for the employee included.
    const actions = (
      await db()
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(eq(auditLog.entityId, caseId))
    ).map((a) => a.action);
    expect(actions).toContain('helpdesk.case.waiting_employee');
    expect(actions).toContain('helpdesk.case.open');
  });

  it('never shows the employee an internal note, and shows the desk both', async () => {
    await as(desk, (s) => addNote(s, { caseId, body: 'Employee joined mid-year: pro-rate.' }));
    const mine = await as(asha, (s) => getCase(s, caseId));
    expect(mine.messages.map((m) => m.kind)).not.toContain('internal');
    expect(JSON.stringify(mine)).not.toContain('pro-rate');
    expect(mine.can.note).toBe(false);
    const theirs = await as(desk, (s) => getCase(s, caseId));
    expect(theirs.messages.map((m) => m.kind)).toContain('internal');
    expect(await code(as(asha, (s) => addNote(s, { caseId, body: 'Sneaky.' })))).toBe(
      'errors.helpdesk.notFound',
    );
  });

  it('is reassigned by the desk, and resolved with the time the clock actually ran', async () => {
    await as(desk, (s) =>
      assignCase(s, { caseId, ownerUserId: hrAdmin.userId!, priority: 'high' }),
    );
    expect((await as(hrAdmin, (s) => getCase(s, caseId))).priority).toBe('high');
    clock = hours(40);
    await as(desk, (s) => resolveCase(s, { caseId, body: 'Corrected: eleven days.' }));
    const done = await as(asha, (s) => getCase(s, caseId));
    expect(done.status).toBe('resolved');
    // 40 hours since opening less the 21 hours it waited for the employee: 19 hours, inside 72.
    expect(done.resolution).toMatchObject({ state: 'met', minutes: 19 * 60 });
    expect(done.can.reopen).toBe(true);
  });

  it('reopens inside the days the policy gives and not after, and the resolved time does not count', async () => {
    clock = hours(24 * 6);
    await as(asha, (s) => reopenCase(s, { caseId, body: 'It still shows ten.' }));
    const reopened = await as(asha, (s) => getCase(s, caseId));
    expect(reopened.status).toBe('open');
    clock = hours(24 * 6 + 3);
    await as(desk, (s) => resolveCase(s, { caseId }));
    clock = hours(24 * 6 + 3 + 24 * 8);
    expect(await code(as(asha, (s) => reopenCase(s, { caseId, body: 'Too late.' })))).toBe(
      'errors.helpdesk.reopenWindow',
    );
    await as(asha, (s) => closeCase(s, caseId));
    expect((await as(asha, (s) => myCases(s))).find((c) => c.id === caseId)!.status).toBe('closed');
  });

  it('breaches its resolution target when it stays open past it', async () => {
    clock = hours(100);
    const raised = await as(asha, (s) =>
      raiseCase(s, {
        categoryId: leave,
        priority: 'low',
        subject: 'A slow one',
        body: 'Whenever.',
      }),
    );
    clock = hours(100 + 121);
    const row = (await as(desk, (s) => queue(s))).find((r) => r.id === raised.id)!;
    // Low priority: first response 24 hours, resolution 120 hours: both gone.
    expect(row.firstResponse?.state).toBe('breached');
    expect(row.resolution).toMatchObject({ state: 'breached', minutes: -60 });
  });

  it('keeps a sensitive category to its owner group: HR executive and payroll see nothing of it', async () => {
    clock = hours(300);
    const raised = await as(asha, (s) =>
      raiseCase(s, {
        categoryId: personal,
        subject: 'A medical matter I would rather keep private',
        body: 'Details for the HR administrator only.',
      }),
    );
    personal = raised.id;
    expect((await as(hrAdmin, (s) => queue(s))).map((r) => r.id)).toContain(personal);
    for (const other of [desk, payroll]) {
      expect(
        (await as(other, (s) => queue(s, { includeDone: true }))).map((r) => r.id),
      ).not.toContain(personal);
      expect(await code(as(other, (s) => getCase(s, personal)))).toBe('errors.helpdesk.notFound');
    }
    expect((await as(asha, (s) => myCases(s))).map((r) => r.id)).toContain(personal);
  });

  it('is nobody else’s: a colleague, the administrator and the wrong owner group do not see a case', async () => {
    const raised = await as(asha, (s) =>
      raiseCase(s, { categoryId: pay, subject: 'My payslip is missing', body: 'March.' }),
    );
    pay = raised.id;
    for (const other of [bala, admin]) {
      expect(await code(as(other, (s) => getCase(s, pay)))).toBe('errors.helpdesk.notFound');
      expect((await as(other, (s) => myCases(s))).map((r) => r.id)).not.toContain(pay);
    }
    // Payroll owns it and is a worker: sees it.
    expect((await as(payroll, (s) => queue(s))).map((r) => r.id)).toContain(pay);
  });

  it('does not make a desk worker the desk of their own case', async () => {
    const raised = await as(desk, (s) =>
      raiseCase(s, {
        categoryId: leave,
        subject: 'A question from a desk worker',
        body: 'My own leave balance.',
      }),
    );
    await as(hrAdmin, (s) =>
      addNote(s, { caseId: raised.id, body: 'Internal: about the desk worker.' }),
    );
    const own = await as(desk, (s) => getCase(s, raised.id));
    // They read it as the person who asked: no internal note, no way to resolve it, reassign it or note it.
    expect(JSON.stringify(own)).not.toContain('about the desk worker');
    expect(own.can).toMatchObject({ note: false, resolve: false, assign: false });
    expect(await code(as(desk, (s) => resolveCase(s, { caseId: raised.id })))).toBe(
      'errors.helpdesk.notFound',
    );
    expect(
      await code(as(desk, (s) => assignCase(s, { caseId: raised.id, ownerUserId: null }))),
    ).toBe('errors.helpdesk.notFound');
    expect((await as(desk, (s) => queue(s))).map((r) => r.id)).not.toContain(raised.id);
    // Somebody else on the desk still works it.
    expect((await as(hrAdmin, (s) => queue(s))).map((r) => r.id)).toContain(raised.id);
  });

  it('gives a case only to an active login that may work its category, and never to the person who asked', async () => {
    const raised = await as(asha, (s) =>
      raiseCase(s, { categoryId: leave, subject: 'Who owns this', body: 'Please.' }),
    );
    for (const owner of [bala.userId!, asha.userId!, '00000000-0000-4000-8000-0000000000ee']) {
      expect(
        await code(as(desk, (s) => assignCase(s, { caseId: raised.id, ownerUserId: owner }))),
        owner,
      ).toBe('errors.helpdesk.ownerNotAllowed');
    }
    await as(desk, (s) => assignCase(s, { caseId: raised.id, ownerUserId: hrAdmin.userId! }));
    expect((await as(hrAdmin, (s) => getCase(s, raised.id))).ownerName).not.toBeNull();
  });

  it('refuses a priority only the desk may set, and a case with no words', async () => {
    expect(
      await code(
        as(asha, (s) =>
          raiseCase(s, { categoryId: leave, priority: 'urgent', subject: 'Now!', body: 'Please.' }),
        ),
      ),
    ).toBe('errors.helpdesk.priority');
    expect(
      await code(as(asha, (s) => raiseCase(s, { categoryId: leave, subject: 'Hello', body: ' ' }))),
    ).toBe('errors.helpdesk.body');
  });

  it('offers FAQ articles while the person types, and only the desk writes them', async () => {
    const id = await as(hrAdmin, (s) =>
      saveFaq(s, {
        title: 'Where do I find my payslip?',
        body: 'Open Pay, then My payslips.',
        keywords: 'salary slip',
        published: true,
      }),
    );
    await as(hrAdmin, (s) =>
      saveFaq(s, { title: 'Draft only', body: 'Not yet published.', published: false }),
    );
    const found = await as(asha, (s) => suggestFaq(s, 'my payslip is missing'));
    expect(found.map((f) => f.id)).toEqual([id]);
    expect((await as(asha, (s) => listFaq(s))).map((f) => f.title)).toEqual([
      'Where do I find my payslip?',
    ]);
    expect(
      await code(as(asha, (s) => saveFaq(s, { title: 'Mine', body: 'Mine.', published: true }))),
    ).toBe('errors.core.accessDenied');
  });

  it('changes a category’s targets as data', async () => {
    await as(hrAdmin, (s) =>
      saveCategory(s, {
        id: leave,
        key: 'leave',
        name: 'Leave and attendance',
        ownerRoleKey: 'hr_executive',
        sensitive: false,
        active: true,
        targets: [{ priority: 'normal', firstResponseHours: 2, resolutionHours: 6 }],
      }),
    );
    clock = hours(400);
    const raised = await as(asha, (s) =>
      raiseCase(s, { categoryId: leave, subject: 'Quick one', body: 'Short question.' }),
    );
    clock = hours(403);
    const row = (await as(desk, (s) => queue(s))).find((r) => r.id === raised.id)!;
    expect(row.firstResponse).toMatchObject({ state: 'breached', minutes: -60 });
    expect(
      await code(
        as(desk, (s) =>
          saveCategory(s, {
            id: leave,
            key: 'leave',
            name: 'x x',
            ownerRoleKey: 'hr_executive',
            sensitive: false,
            active: true,
            targets: [],
          }),
        ),
      ),
    ).toBe('errors.core.accessDenied');
  });
});
