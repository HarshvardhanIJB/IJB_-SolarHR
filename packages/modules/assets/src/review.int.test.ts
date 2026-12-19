import { and, eq, inArray, isNull, ne, sql } from '@solarhr/db/orm';
import {
  assetClearanceLines,
  assetClearances,
  auditLog,
  assetHandovers,
  assetHoldings,
  assetReports,
  assets,
  assetWriteOffs,
  employments,
  notifications,
  roleAssignments,
  roles,
} from '@solarhr/db';
import {
  approveRequest,
  getRequestDetail,
  listInbox,
  rejectRequest,
  sendBackRequest,
  withdrawRequest,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { addStaffUser } from '@solarhr/module-people/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  approveClearance,
  assetRecoveriesFor,
  CHANGED_HOLDINGS_COMMENT,
  clearanceView,
  createAsset,
  getAsset,
  issueHandover,
  openClearance,
  reportProblem,
  requestWriteOff,
  rescopeHeldAssets,
  returnHolding,
  runAssetReminders,
  setClearanceLine,
  submitClearance,
} from './index';
import { seatOfPerson } from './context';
import { demoAssetId, seedAssetsForTest } from './testing';

/* One test per finding of the code review of the assets. */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('assets: review findings (database)', () => {
  let t: Awaited<ReturnType<typeof createSeededTestDatabase>>;
  let storage: TestObjectStore;
  let hrAdmin: Actor;
  let hrExec: Actor;

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const type = (code: string) => demoAssetId(`type:${code}`);
  const person = (code: string) => t.id(`person:${code}`);
  const deps = () => ({ store: storage.store });

  /** A laptop of this test's own. */
  const laptop = async (tag: string) =>
    (
      await as(hrAdmin, (s) =>
        createAsset(s, {
          typeId: type('LAPTOP'),
          tag,
          serialNo: `${tag}-SN`,
          name: 'Review notebook',
          purchaseDate: '2025-01-01',
          purchaseValuePaise: '6000000',
        }),
      )
    ).id;
  const issue = (code: string, items: { typeId: string; assetId?: string }[]) =>
    as(hrAdmin, (s) => issueHandover(s, { personId: person(code), items }, deps()));
  const held = (code: string) =>
    t.client.db
      .select()
      .from(assetHoldings)
      .where(and(eq(assetHoldings.personId, person(code)), eq(assetHoldings.outcome, 'held')));
  /** Opens a clearance, marks everything not returned and sends it. */
  const sendClearance = async (code: string, maker = hrExec) => {
    const { id } = await as(maker, (s) => openClearance(s, { personId: person(code) }));
    const view = await as(maker, (s) => clearanceView(s, person(code)));
    for (const line of view.clearance!.lines)
      await as(maker, (s) => setClearanceLine(s, { lineId: line.id, outcome: 'not_returned' }));
    const sent = await as(maker, (s) => submitClearance(s, id));
    return { id, ...sent };
  };

  /** Leaves `userId` as the only holder of the roles that could approve. */
  const onlyApprover = async (userId: string) => {
    const approving = await t.client.db
      .select({ id: roles.id })
      .from(roles)
      .where(inArray(roles.key, ['hr_admin', 'admin']));
    await t.client.db.delete(roleAssignments).where(
      and(
        inArray(
          roleAssignments.roleId,
          approving.map((r) => r.id),
        ),
        ne(roleAssignments.userId, userId),
      ),
    );
  };
  const noticesOfNoApprover = async (userId: string) =>
    (
      await t.client.db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, userId),
            eq(notifications.eventKey, 'approvals.request.no_other_approver'),
          ),
        )
    ).length;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    await seedAssetsForTest(t);
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
  });

  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  it('keeps the person a recovery is from out of its approval', async () => {
    const subject = await addStaffUser(t, {
      name: 'Subject Demo-Assets',
      role: 'hr_admin',
      scope: 'all',
      personId: person('POS-0007'),
    });
    await issue('POS-0007', [{ typeId: type('HELMET') }]);
    const { approvalRequestId } = await sendClearance('POS-0007');
    const listed = await as(subject, (s) => listInbox(s, { entityType: 'assets.recovery' }));
    expect(listed.filter((i) => i.requestId === approvalRequestId)).toEqual([]);
    // The decision is refused too: by the engine, with the module’s own refusal behind it.
    await expect(as(subject, (s) => approveRequest(s, approvalRequestId))).rejects.toMatchObject({
      code: 'errors.approvals.subjectChecker',
    });
    // Anyone else decides it: no refusal of ours stands in their way.
    await as(hrAdmin, (s) => sendBackRequest(s, approvalRequestId, { comment: 'Check again' }));
    const view = await as(hrExec, (s) => clearanceView(s, person('POS-0007')));
    expect(view.clearance!.status).toBe('draft');
  });

  it('moves the papers about a person along with them, decided clearances included', async () => {
    const assetId = await laptop('RV-RS-1');
    await issue('POS-0008', [{ typeId: type('LAPTOP'), assetId }]);
    const [holding] = await held('POS-0008');
    const employee = await addStaffUser(t, {
      name: 'Report Demo-Person',
      role: 'employee',
      scope: 'all',
      personId: person('POS-0008'),
    });
    await as(employee, (s) =>
      reportProblem(s, {
        holdingId: holding!.id,
        kind: 'damaged',
        occurredOn: '2026-01-05',
        description: 'The hinge is cracked',
      }),
    );
    const sent = await sendClearance('POS-0008');
    await as(hrAdmin, (s) => approveRequest(s, sent.approvalRequestId));
    // As if the rows had been written while the person sat in Sales.
    const sales = t.id('department:SALES');
    for (const table of [assetHandovers, assetReports, assetClearances])
      await t.client.db
        .update(table)
        .set({ departmentId: sales })
        .where(eq(table.personId, person('POS-0008')));

    await as(hrAdmin, (s) => rescopeHeldAssets(s, person('POS-0008')));
    for (const table of [assetHandovers, assetReports, assetClearances]) {
      const rows = await t.client.db
        .select()
        .from(table)
        .where(eq(table.personId, person('POS-0008')));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map((r) => r.departmentId)).not.toContain(sales);
    }
  });

  it('issues nothing to a person who has left or whose clearance is open', async () => {
    await issue('POS-0009', [{ typeId: type('HELMET') }]);
    await as(hrExec, (s) => openClearance(s, { personId: person('POS-0009') }));
    await expect(issue('POS-0009', [{ typeId: type('HELMET') }])).rejects.toMatchObject({
      code: 'errors.assets.clearanceOpen',
    });
    await t.client.db
      .update(employments)
      .set({ endDate: '2025-12-31' })
      .where(eq(employments.personId, person('POS-0012')));
    await expect(issue('POS-0012', [{ typeId: type('HELMET') }])).rejects.toMatchObject({
      code: 'errors.assets.hasLeft',
    });
  });

  it('records what a person who has left already had, on their account and for a second person to decide', async () => {
    const who = person('POS-0012');
    const day = (offset: number) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
        new Date(Date.now() + offset * 86_400_000),
      );
    const left = day(-10);
    const since = day(-60);
    await t.client.db
      .update(employments)
      .set({ endDate: left })
      .where(eq(employments.personId, who));
    const maker = await addStaffUser(t, {
      name: 'Maker Demo-Assets',
      role: 'hr_admin',
      scope: 'all',
      personId: null,
    });
    const assetId = await laptop('RV-LATE-1');
    const reason = 'Found missing at the stock count';
    const record = (id: string, issuedOn?: string, note: string | null = reason) =>
      as(maker, (s) =>
        issueHandover(
          s,
          { personId: who, issuedOn, note, items: [{ typeId: type('LAPTOP'), assetId: id }] },
          deps(),
        ),
      );
    // Nothing new is given: no date, or one after the last day, is refused; so is no reason.
    await expect(record(assetId)).rejects.toMatchObject({ code: 'errors.assets.hasLeft' });
    await expect(record(assetId, day(-9))).rejects.toMatchObject({
      code: 'errors.assets.hasLeft',
    });
    for (const none of [null, '  no  '])
      await expect(record(assetId, since, none)).rejects.toMatchObject({
        code: 'errors.assets.reasonRequired',
      });
    expect(await held('POS-0012')).toHaveLength(0);

    /** The clearance of what is held now, decided by a second person. */
    const clear = async (outcome: 'returned' | 'not_returned') => {
      const { id } = await as(maker, (s) => openClearance(s, { personId: who }));
      const view = await as(maker, (s) => clearanceView(s, who));
      expect(view.clearance).toMatchObject({ clearanceDate: left });
      expect(view.can.recordMissing).toBe(false);
      for (const line of view.clearance!.lines)
        await as(maker, (s) => setClearanceLine(s, { lineId: line.id, outcome }));
      const { approvalRequestId } = await as(maker, (s) => submitClearance(s, id));
      await expect(as(maker, (s) => approveRequest(s, approvalRequestId))).rejects.toThrow();
      await as(hrAdmin, (s) => approveRequest(s, approvalRequestId));
    };
    const recoveries = () => as(hrAdmin, (s) => assetRecoveriesFor(s, { personId: who }));

    // Recorded on the last day itself; they are not asked to sign, and the trail says why.
    const first = await record(assetId, left);
    expect(first.acknowledgement).toBe('not_asked');
    const [trail] = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, first.id));
    expect(trail).toMatchObject({
      action: 'assets.handover.record_after_exit',
      after: { personId: who, issuedOn: left, lastDay: left, reason },
    });
    await clear('returned');
    expect(await recoveries()).toEqual([]);

    // Marked returned by mistake: recorded again, and this time recovered.
    expect((await as(maker, (s) => clearanceView(s, who))).can.recordMissing).toBe(true);
    await record(assetId, since);
    await clear('not_returned');
    const due = await recoveries();
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ clearanceDate: left, outcome: 'not_returned' });
    expect(due[0]!.amountPaise).toBeGreaterThan(0n);

    // Back in stock later: the same thing is never recovered from them twice.
    await t.client.db.update(assets).set({ status: 'in_stock' }).where(eq(assets.id, assetId));
    await expect(record(assetId, since)).rejects.toMatchObject({
      code: 'errors.assets.alreadyRecovered',
    });
    // Held by someone else since: it did come back.
    const passedOn = await laptop('RV-LATE-2');
    await issue('POS-0011', [{ typeId: type('LAPTOP'), assetId: passedOn }]);
    const other = (await held('POS-0011')).find((h) => h.assetId === passedOn)!;
    await as(hrAdmin, (s) => returnHolding(s, { holdingId: other.id, condition: 'good' }));
    await expect(record(passedOn, since)).rejects.toMatchObject({
      code: 'errors.assets.heldSince',
    });
  });

  it('keeps a clearance to what is held, and sends it back rather than approving stale lines', async () => {
    await issue('POS-0005', [{ typeId: type('HELMET') }, { typeId: type('HELMET') }]);
    const { id } = await as(hrExec, (s) => openClearance(s, { personId: person('POS-0005') }));
    const lines = async () =>
      (await as(hrExec, (s) => clearanceView(s, person('POS-0005')))).clearance!.lines;
    const [first, second] = await held('POS-0005');
    expect(await lines()).toHaveLength(2);
    await as(hrExec, (s) => returnHolding(s, { holdingId: first!.id, condition: 'good' }));
    expect(await lines()).toHaveLength(1);

    await issue('POS-0001', [{ typeId: type('HELMET') }, { typeId: type('HELMET') }]);
    const sent = await sendClearance('POS-0001');
    const [returned] = await held('POS-0001');
    await as(hrExec, (s) => returnHolding(s, { holdingId: returned!.id, condition: 'good' }));
    const toMaker = () =>
      t.client.db.select().from(notifications).where(eq(notifications.userId, hrExec.userId!));
    const before = new Set((await toMaker()).map((n) => n.id));
    // The engine's own "approve" refuses and records nothing.
    await expect(
      as(hrAdmin, (s) => approveRequest(s, sent.approvalRequestId)),
    ).rejects.toMatchObject({ code: 'errors.assets.changedSince' });
    expect(await as(hrAdmin, (s) => approveClearance(s, sent.id))).toEqual({
      outcome: 'returned',
    });

    // The history says rejected, with the reason; nowhere "approved".
    const detail = await as(hrAdmin, (s) => getRequestDetail(s, sent.approvalRequestId));
    expect(detail.request.status).toBe('rejected');
    expect(detail.trail.map((e) => e.action)).not.toContain('approve');
    expect(detail.trail.find((e) => e.action === 'reject')?.comment).toBe(CHANGED_HOLDINGS_COMMENT);
    const told = (await toMaker()).filter((n) => !before.has(n.id));
    const keys = told.map((n) => n.eventKey);
    expect(keys).toContain('approvals.request.rejected');
    expect(keys).not.toContain('approvals.request.approved');
    expect(told.find((n) => n.eventKey === 'assets.clearance.returned')?.body).toContain(
      'changed after you sent it',
    );

    const view = await as(hrExec, (s) => clearanceView(s, person('POS-0001')));
    expect(view.clearance).toMatchObject({ status: 'draft', returnedReason: 'items_changed' });
    expect(view.clearance!.lines).toHaveLength(1);
    expect(await held('POS-0001')).toHaveLength(1);
    const again = await as(hrExec, (s) => submitClearance(s, sent.id));
    expect(again.approvalRequestId).not.toBe(sent.approvalRequestId);
    await as(hrAdmin, (s) => approveRequest(s, again.approvalRequestId));
    expect(await held('POS-0001')).toHaveLength(0);
    expect(second).toBeDefined();
    expect(id).toBeDefined();
  });

  it('decides the recovery when a held thing is written off, by someone who may', async () => {
    const assetId = await laptop('RV-WO-1');
    await issue('POS-0003', [{ typeId: type('LAPTOP'), assetId }]);
    // A second approver on the route when the request is sent.
    const second = await addStaffUser(t, {
      name: 'Second Demo-Admin',
      role: 'hr_admin',
      scope: 'all',
      personId: null,
    });
    const request = await as(hrAdmin, (s) =>
      requestWriteOff(s, assetId, { toStatus: 'lost', reason: 'Stolen from a site office' }),
    );
    const without: Actor = {
      ...second,
      grants: second.grants.filter((g) => g.permission !== 'assets.write_off.approve'),
    };
    await expect(
      as(without, (s) => approveRequest(s, request.approvalRequestId)),
    ).rejects.toThrow();
    await as(second, (s) => approveRequest(s, request.approvalRequestId));
    const recoveries = await as(hrAdmin, (s) =>
      assetRecoveriesFor(s, { personId: person('POS-0003') }),
    );
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]).toMatchObject({ outcome: 'not_returned' });
    expect(recoveries[0]!.amountPaise).toBeGreaterThan(0n);

    // The money and both records it changed are on the trail, without the reason text.
    const amount = recoveries[0]!.amountPaise.toString();
    const trail = await t.client.db.select().from(auditLog);
    const find = (action: string) => trail.filter((row) => row.action === action).at(-1)!;
    expect(find('assets.write_off.request').metadata).toMatchObject({
      holderPersonId: person('POS-0003'),
      computedPaise: amount,
      recoveryPaise: amount,
      overridden: false,
      assetValuePaise: '6000000',
    });
    expect(find('assets.holding.write_off')).toMatchObject({
      before: { outcome: 'held' },
      after: { outcome: 'not_returned' },
    });
    expect(find('assets.clearance.approve').metadata).toMatchObject({
      holderPersonId: person('POS-0003'),
      recoveryPaise: amount,
      overridden: false,
      approvedBy: second.userId,
    });
    const written = JSON.stringify(trail, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    );
    expect(written).not.toContain('Stolen from a site office');
  });

  it('never truncates clearance lines, and deletes only those of a draft', async () => {
    // As the application's own role, which is what every request runs as.
    await expect(
      as(hrAdmin, (s) => s.tx.execute(sql`truncate asset_clearance_lines`)),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    const [line] = await t.client.db
      .select({ id: assetClearanceLines.id })
      .from(assetClearanceLines)
      .innerJoin(assetClearances, eq(assetClearances.id, assetClearanceLines.clearanceId))
      .where(eq(assetClearances.status, 'approved'))
      .limit(1);
    await expect(
      as(hrAdmin, (s) =>
        s.tx.delete(assetClearanceLines).where(eq(assetClearanceLines.id, line!.id)),
      ),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
  });

  it('caps a typed figure at the value of the thing', async () => {
    const assetId = await laptop('RV-CAP-1');
    await issue('POS-0004', [{ typeId: type('LAPTOP'), assetId }]);
    await as(hrExec, (s) => openClearance(s, { personId: person('POS-0004') }));
    const [line] = (await as(hrExec, (s) => clearanceView(s, person('POS-0004')))).clearance!.lines;
    const over = {
      lineId: line!.id,
      outcome: 'not_returned' as const,
      finalPaise: '6000100',
      adjustReason: 'Includes the data on it',
    };
    await expect(as(hrExec, (s) => setClearanceLine(s, over))).rejects.toMatchObject({
      code: 'errors.assets.aboveValue',
    });
    await expect(as(hrAdmin, (s) => setClearanceLine(s, over))).resolves.toBeDefined();
  });

  it('answers a tag saved twice at once in the same words', async () => {
    const values = {
      typeId: type('LAPTOP'),
      tag: 'RV-TWICE',
      serialNo: 'RV-TWICE-SN',
      name: 'Review notebook',
    };
    // The first save is held open, so the second cannot see it and reaches the index.
    let commit = () => undefined as void;
    const release = new Promise<void>((resolve) => (commit = resolve));
    let written = () => undefined as void;
    const inserted = new Promise<void>((resolve) => (written = resolve));
    const first = as(hrAdmin, async (s) => {
      await createAsset(s, values);
      written();
      await release;
    });
    await inserted;
    const second = as(hrAdmin, (s) => createAsset(s, values)).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 500));
    commit();
    await first;
    expect(await second).toMatchObject({ code: 'errors.assets.tagTaken' });
  });

  it('sends a reminder that failed on the next run, and stops long after it was due', async () => {
    await issue('POS-0008', [{ typeId: type('HELMET') }]);
    const [holding] = await held('POS-0008');
    const due = holding!.replacementDueOn!;
    const near = (days: number) =>
      new Date(Date.parse(`${due}T10:00:00+05:30`) + days * 86_400_000);
    await t.client.db.execute(
      sql.raw(`create function review_mute() returns trigger language plpgsql as
        $$ begin raise exception 'mail down'; end $$`),
    );
    await t.client.db.execute(
      sql.raw(`create trigger review_mute before insert on notifications
        for each row execute function review_mute()`),
    );
    const failed = await runAssetReminders(t.client.db, { now: near(-5) });
    expect(failed.replacement).toBe(0);
    expect(failed.errors).toBeGreaterThan(0);
    await t.client.db.execute(sql.raw('drop trigger review_mute on notifications'));
    expect((await runAssetReminders(t.client.db, { now: near(-5) })).replacement).toBeGreaterThan(
      0,
    );
    expect((await runAssetReminders(t.client.db, { now: near(-4) })).replacement).toBe(0);
    // Sixty days (the demo pack) after it was due, nothing is sent for it any more.
    await t.client.db.execute(sql.raw('delete from asset_reminders'));
    expect((await runAssetReminders(t.client.db, { now: near(400) })).replacement).toBe(0);
  });

  it('records what a thing nobody holds was worth, and never edits a decided write-off', async () => {
    const assetId = await laptop('RV-WO-2');
    const other = await addStaffUser(t, {
      name: 'Deciding Demo-Admin',
      role: 'hr_admin',
      scope: 'all',
      personId: null,
    });
    const request = await as(hrAdmin, (s) =>
      requestWriteOff(s, assetId, { toStatus: 'retired', reason: 'Beyond repair' }),
    );
    await as(other, (s) =>
      rejectRequest(s, request.approvalRequestId, { comment: 'Try a repair first' }),
    );
    const trail = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, request.id));
    for (const action of ['assets.write_off.request', 'assets.write_off.rejected'])
      expect(trail.find((row) => row.action === action)?.metadata).toMatchObject({
        assetValuePaise: '6000000',
      });

    const decided = (values: { reason?: string; departmentId?: string }) =>
      t.client.db.update(assetWriteOffs).set(values).where(eq(assetWriteOffs.id, request.id));
    await expect(decided({ reason: 'Written differently' })).rejects.toThrow();
    // Who may see it still follows a move.
    await expect(decided({ departmentId: t.id('department:SALES') })).resolves.toBeDefined();
  });

  it('does not take a seat period closed by a move for leaving', async () => {
    const personId = person('POS-0002');
    const [live] = await t.client.db
      .select()
      .from(employments)
      .where(and(eq(employments.personId, personId), isNull(employments.endDate)));
    // As a move on 1 July 2025 leaves it: the live row starts then, the earlier time is closed.
    await t.client.db
      .update(employments)
      .set({ startDate: '2025-07-01' })
      .where(eq(employments.id, live!.id));
    await t.client.db.insert(employments).values({
      orgId: t.orgId,
      personId,
      positionId: live!.positionId,
      startDate: live!.startDate,
      endDate: '2025-06-30',
      source: live!.source,
      continuedByEmploymentId: live!.id,
    });
    const seat = await as(hrAdmin, (s) => seatOfPerson(s, personId, '2025-03-01'));
    expect(seat).toMatchObject({ employmentId: live!.id, exitDate: null });
  });

  it('answers a clearance outside the approver’s scope like one that does not exist', async () => {
    const elsewhere = await addStaffUser(t, {
      name: 'Sales Demo-Approver',
      role: 'hr_admin',
      scope: 'department',
      ref: t.id('department:SALES'),
      personId: null,
    });
    // One an earlier test left open, for someone in Engineering.
    const [open] = await t.client.db
      .select({ id: assetClearances.id })
      .from(assetClearances)
      .where(eq(assetClearances.personId, person('POS-0005')));
    for (const clearanceId of [open!.id, '00000000-0000-4000-8000-00000000dead'])
      await expect(as(elsewhere, (s) => approveClearance(s, clearanceId))).rejects.toMatchObject({
        code: 'errors.core.notFound',
      });
  });

  // Last: it takes the approving roles away from everyone but the person concerned.
  it('says no one else can approve a write-off or recovery only its subject could', async () => {
    const subject = await addStaffUser(t, {
      name: 'Only Demo-Holder',
      role: 'hr_admin',
      scope: 'all',
      personId: person('POS-0011'),
    });
    const assetId = await laptop('RV-ONLY-1');
    await issue('POS-0011', [{ typeId: type('LAPTOP'), assetId }]);
    const lost = () =>
      as(hrAdmin, (s) =>
        requestWriteOff(s, assetId, { toStatus: 'lost', reason: 'Not found at the site' }),
      );
    // Someone else who is not the subject rejects the first: nothing of ours stops them.
    const other = await addStaffUser(t, {
      name: 'Other Demo-Admin',
      role: 'hr_admin',
      scope: 'all',
      personId: null,
    });
    const first = await lost();
    await as(other, (s) =>
      rejectRequest(s, first.approvalRequestId, { comment: 'Look once more' }),
    );

    await onlyApprover(subject.userId!);
    const check = async (maker: Actor, requestId: string) => {
      const detail = await as(maker, (s) => getRequestDetail(s, requestId));
      expect(detail.noOtherApprover).toBe(true);
      expect(detail.can.withdraw).toBe(true);
      expect(detail.assignments).toEqual([]);
      await expect(as(subject, (s) => approveRequest(s, requestId))).rejects.toMatchObject({
        code: 'errors.approvals.subjectChecker',
      });
      await as(maker, (s) => withdrawRequest(s, requestId));
    };

    const writeOff = await lost();
    expect((await as(hrAdmin, (s) => getAsset(s, assetId))).writeOff).toMatchObject({
      approvalRequestId: writeOff.approvalRequestId,
    });
    await check(hrAdmin, writeOff.approvalRequestId);
    expect(await noticesOfNoApprover(hrAdmin.userId!)).toBe(1);
    expect((await as(hrAdmin, (s) => getAsset(s, assetId))).writeOff).toBeNull();

    // The demo's HR executive covers one company only.
    const maker = await addStaffUser(t, {
      name: 'Maker Demo-Exec',
      role: 'hr_executive',
      scope: 'all',
      personId: null,
    });
    const clearance = await sendClearance('POS-0011', maker);
    await check(maker, clearance.approvalRequestId);
    expect(await noticesOfNoApprover(maker.userId!)).toBe(1);
    const view = await as(maker, (s) => clearanceView(s, person('POS-0011')));
    expect(view.clearance).toMatchObject({ status: 'draft', returnedReason: null });
  });
});
