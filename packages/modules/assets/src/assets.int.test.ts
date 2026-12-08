import { eq } from '@solarhr/db/orm';
import { assetEvents, assetHoldings, assets, auditLog, notifications } from '@solarhr/db';
import {
  approveRequest,
  ConflictError,
  NotFoundError,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assetRecoveriesFor,
  clearanceView,
  createAsset,
  exportRegister,
  getAsset,
  issueHandover,
  listAssets,
  listHandovers,
  myAssets,
  openClearance,
  outstandingAssets,
  prepareHandover,
  reportProblem,
  requestWriteOff,
  returnHolding,
  runAssetReminders,
  setClearanceDate,
  setClearanceLine,
  signHandover,
  submitClearance,
} from './index';
import { demoAssetId, departmentOnly, seedAssetsForTest } from './testing';

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('assets (database)', () => {
  let t: Awaited<ReturnType<typeof createSeededTestDatabase>>;
  let storage: TestObjectStore;
  let hrAdmin: Actor;
  let hrExec: Actor;
  let holder: Actor; // Sameer Demo-Patil, POS-0005, Engineering
  let holderId: string;

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const type = (code: string) => demoAssetId(`type:${code}`);
  const stock = (tag: string) => demoAssetId(`asset:${tag}`);
  const deps = () => ({ store: storage.store });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    await seedAssetsForTest(t);
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
    holder = await t.actor('employee');
    holderId = t.id('person:POS-0005');
  });

  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  it('refuses a second asset with the same tag or serial number, whatever the case', async () => {
    const base = { typeId: type('LAPTOP'), name: 'Another notebook' };
    await expect(
      as(hrAdmin, (s) => createAsset(s, { ...base, tag: 'dhe-lt-001', serialNo: 'NEW-1' })),
    ).rejects.toMatchObject({ code: 'errors.assets.tagTaken' });
    await expect(
      as(hrAdmin, (s) => createAsset(s, { ...base, tag: 'DHE-LT-900', serialNo: 'demo-lt-5001' })),
    ).rejects.toMatchObject({ code: 'errors.assets.serialTaken' });
    await expect(
      as(hrAdmin, (s) => createAsset(s, { ...base, tag: 'DHE-LT-900' })),
    ).rejects.toMatchObject({ code: 'errors.assets.serialRequired' });
  });

  it('issues a standard kit in one action and the holder signs for it', async () => {
    const kit = await as(hrExec, (s) => prepareHandover(s, { personId: holderId }));
    const chosen = kit.kits.find((k) => k.name === 'Engineer on site')!;
    const prepared = await as(hrExec, (s) =>
      prepareHandover(s, { personId: holderId, kitId: chosen.id }),
    );
    const issued = await as(hrExec, (s) =>
      issueHandover(
        s,
        {
          personId: holderId,
          kitId: chosen.id,
          items: prepared.items.map((i) => ({
            typeId: i.typeId,
            assetId: i.assetId,
            quantity: i.quantity,
            accessLevel: i.accessLevel,
          })),
        },
        deps(),
      ),
    );
    expect(issued.acknowledgement).toBe('requested');
    const before = await as(holder, (s) => myAssets(s));
    expect(before.held.map((h) => h.typeCode).sort()).toEqual([
      'EMAIL',
      'HELMET',
      'LAPTOP',
      'PHONE',
    ]);
    expect(before.handovers[0]!.signing).toBe('pending');
    await as(holder, (s) =>
      signHandover(
        s,
        { handoverId: issued.id, method: 'typed', typedName: 'Sameer Demo-Patil' },
        deps(),
      ),
    );
    const after = await as(holder, (s) => myAssets(s));
    expect(after.handovers[0]!.status).toBe('acknowledged');
    const [laptop] = await t.client.db
      .select()
      .from(assets)
      .where(eq(assets.id, stock('DHE-LT-001')));
    expect(laptop).toMatchObject({ status: 'issued', custodianPersonId: holderId });
    const told = await t.client.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, holder.userId!));
    expect(told.map((n) => n.eventKey)).toContain('assets.handover.issued');
  });

  it('does not let a person issue to themselves, or issue what is not in stock', async () => {
    await expect(
      as(hrExec, (s) =>
        issueHandover(
          s,
          { personId: t.id('person:POS-0003'), items: [{ typeId: type('HELMET') }] },
          deps(),
        ),
      ),
    ).rejects.toMatchObject({ code: 'errors.assets.ownItems' });
    await expect(
      as(hrExec, (s) =>
        issueHandover(
          s,
          {
            personId: t.id('person:POS-0007'),
            items: [{ typeId: type('LAPTOP'), assetId: stock('DHE-LT-001') }],
          },
          deps(),
        ),
      ),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('keeps the history of issue and return', async () => {
    await as(hrExec, (s) =>
      issueHandover(
        s,
        {
          personId: t.id('person:POS-0007'),
          items: [{ typeId: type('TOOLKIT'), assetId: stock('DHE-TK-001') }],
        },
        deps(),
      ),
    );
    const [holding] = await t.client.db
      .select()
      .from(assetHoldings)
      .where(eq(assetHoldings.assetId, stock('DHE-TK-001')));
    await as(hrExec, (s) =>
      returnHolding(s, { holdingId: holding!.id, condition: 'damaged', note: 'Handle broken' }),
    );
    const asset = await as(hrAdmin, (s) => getAsset(s, stock('DHE-TK-001')));
    expect(asset.status).toBe('under_repair');
    expect(asset.history.map((h) => h.kind).sort()).toEqual(['issued', 'returned']);
    // A closed holding cannot be rewritten, even by the owner of the database.
    await expect(
      t.client.db
        .update(assetHoldings)
        .set({ outcome: 'held', returnedOn: null })
        .where(eq(assetHoldings.id, holding!.id)),
    ).rejects.toThrow();
  });

  it('shows a department-scoped user only their department’s assets', async () => {
    const engineering = departmentOnly(await t.actor('manager'), t.id('department:ENG'), [
      'assets.register.read',
      'assets.register.manage',
    ]);
    const finance = departmentOnly(await t.actor('manager'), t.id('department:FIN'), [
      'assets.register.read',
      'assets.register.manage',
      'assets.recovery.read',
    ]);
    const seen = await as(engineering, (s) => listAssets(s));
    expect(seen.map((a) => a.tag).sort()).toEqual(['DHE-LT-001', 'DHE-PH-001']);
    expect(await as(finance, (s) => listAssets(s))).toEqual([]);
    await expect(as(finance, (s) => getAsset(s, stock('DHE-LT-001')))).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await as(finance, (s) => listHandovers(s))).toEqual([]);
    await expect(
      as(finance, (s) => outstandingAssets(s, { personId: holderId })),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      as(finance, (s) => assetRecoveriesFor(s, { personId: holderId })),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('lets only the holder report a loss', async () => {
    const held = await as(holder, (s) => myAssets(s));
    const phone = held.held.find((h) => h.typeCode === 'PHONE')!;
    await expect(
      as(await t.actor('interviewer'), (s) =>
        reportProblem(s, {
          holdingId: phone.id,
          kind: 'lost',
          occurredOn: held.today,
          description: 'Not mine to report',
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    await as(holder, (s) =>
      reportProblem(s, {
        holdingId: phone.id,
        kind: 'lost',
        occurredOn: held.today,
        description: 'Left in a cab at the site',
      }),
    );
  });

  it('works out recoveries from the policy, needs a second person, then exposes them', async () => {
    const opened = await as(hrExec, (s) =>
      openClearance(s, { personId: holderId, clearanceDate: '2027-01-12' }),
    );
    await as(hrExec, (s) =>
      setClearanceDate(s, { clearanceId: opened.id, clearanceDate: '2027-05-02' }),
    );
    let view = await as(hrExec, (s) => clearanceView(s, holderId));
    expect(view.clearance!.lines).toHaveLength(4);
    const line = (text: string) => view.clearance!.lines.find((l) => l.description.includes(text))!;
    await expect(as(hrExec, (s) => submitClearance(s, opened.id))).rejects.toMatchObject({
      code: 'errors.assets.markAll',
    });

    // Laptop: ₹60,000 bought 12 Jan 2026, 15 whole months of 36, salvage 10 % -> ₹37,500; half when damaged.
    expect(
      await as(hrExec, (s) =>
        setClearanceLine(s, { lineId: line('Laptop').id, outcome: 'returned_damaged' }),
      ),
    ).toEqual({ computedPaise: 1_875_000n, finalPaise: 1_875_000n });
    // Phone: ₹20,000 bought 2 Mar 2026, 40 % a year, 14 months -> ₹11,200, all when not returned.
    expect(
      (
        await as(hrExec, (s) =>
          setClearanceLine(s, { lineId: line('Mobile phone').id, outcome: 'not_returned' }),
        )
      ).computedPaise,
    ).toBe(1_120_000n);
    // Helmet: no purchase record, the policy's ₹650.
    await expect(
      as(hrExec, (s) =>
        setClearanceLine(s, {
          lineId: line('Safety helmet').id,
          outcome: 'not_returned',
          finalPaise: '0',
        }),
      ),
    ).rejects.toMatchObject({ code: 'errors.assets.reasonRequired' });
    expect(
      await as(hrExec, (s) =>
        setClearanceLine(s, {
          lineId: line('Safety helmet').id,
          outcome: 'not_returned',
          finalPaise: '0',
          adjustReason: 'Past its safe life, would have been replaced',
        }),
      ),
    ).toEqual({ computedPaise: 65_000n, finalPaise: 0n });
    await as(hrExec, (s) =>
      setClearanceLine(s, { lineId: line('Company email').id, outcome: 'returned' }),
    );

    expect(await as(hrAdmin, (s) => assetRecoveriesFor(s, { personId: holderId }))).toEqual([]);
    const { approvalRequestId } = await as(hrExec, (s) => submitClearance(s, opened.id));
    // The preparer cannot approve their own clearance.
    await expect(as(hrExec, (s) => approveRequest(s, approvalRequestId))).rejects.toThrow();
    await as(hrAdmin, (s) => approveRequest(s, approvalRequestId));

    const recoveries = await as(await t.actor('payroll'), (s) =>
      assetRecoveriesFor(s, { personId: holderId }),
    );
    expect(recoveries.map((r) => [r.outcome, r.amountPaise]).sort()).toEqual([
      ['not_returned', 1_120_000n],
      ['returned_damaged', 1_875_000n],
    ]);
    expect(await as(hrAdmin, (s) => outstandingAssets(s, { personId: holderId }))).toEqual([]);
    view = await as(hrAdmin, (s) => clearanceView(s, holderId));
    expect(view.clearance).toMatchObject({ status: 'approved', totalPaise: '2995000' });
    const rows = await t.client.db.select().from(assets);
    const status = (tag: string) => rows.find((a) => a.tag === tag)!.status;
    expect(status('DHE-LT-001')).toBe('under_repair');
    expect(status('DHE-PH-001')).toBe('lost');
    const audit = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'assets.clearance.approve'));
    expect(audit).toHaveLength(1);
  });

  it('retires equipment only with a second person’s approval', async () => {
    const request = await as(hrExec, (s) =>
      requestWriteOff(s, stock('DHE-SIM-001'), { toStatus: 'retired', reason: 'Number closed' }),
    );
    const [before] = await t.client.db
      .select()
      .from(assets)
      .where(eq(assets.id, stock('DHE-SIM-001')));
    expect(before!.status).toBe('in_stock');
    await expect(
      as(hrExec, (s) => approveRequest(s, request.approvalRequestId)),
    ).rejects.toThrow();
    await as(hrAdmin, (s) => approveRequest(s, request.approvalRequestId));
    const [after] = await t.client.db
      .select()
      .from(assets)
      .where(eq(assets.id, stock('DHE-SIM-001')));
    expect(after!.status).toBe('retired');
    const events = await t.client.db
      .select()
      .from(assetEvents)
      .where(eq(assetEvents.assetId, stock('DHE-SIM-001')));
    expect(events.map((e) => e.kind)).toContain('retired');
  });

  it('exports the register the viewer may see', async () => {
    const file = await as(hrAdmin, (s) => exportRegister(s));
    expect(file.rows).toBe(5);
    expect(file.fileName).toMatch(/^asset-register-\d{4}-\d{2}-\d{2}\.xlsx$/);
  });

  it('reminds once about a warranty about to end', async () => {
    // The demo phone's warranty ends on 1 Mar 2027; it is lost, so only the laptops remain in view.
    const now = new Date('2028-12-20T10:00:00+05:30');
    const first = await runAssetReminders(t.client.db, { now });
    expect(first.warranty).toBe(2);
    expect(first.errors).toBe(0);
    const second = await runAssetReminders(t.client.db, { now });
    expect(second).toEqual({ warranty: 0, replacement: 0, errors: 0 });
  });
});
