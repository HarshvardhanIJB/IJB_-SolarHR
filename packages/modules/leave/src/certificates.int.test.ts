import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { documentUploadIntents, leaveTypes } from '@solarhr/db';
import { systemActor, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { resetSeams } from '@solarhr/module-attendance';
import {
  applyForLeave,
  completeLeaveUpload,
  listLeaveDocuments,
  listLeaveRequests,
  listLeaveTypes,
  registerLeaveSeams,
  requestLeaveUpload,
  runAccrual,
  saveLeaveType,
  type LeaveDocumentKind,
} from './index';
import { grantRole, seedLeaveForTest } from './testing';
import { helpers, ist, pin } from './test-support';

/*
 * The two papers of a long sick leave: the medical certificate is asked with the request and holds its
 * approval; the fitness certificate is owed from the day the person is back, holds nothing, and shows
 * to the person and to HR until it is filed. Invented figures.
 */

const gate = await databaseTestGate();
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const asked = ist('2026-11-06', '10:00');

describe.skipIf(!gate.available)('medical and fitness certificates (database and storage)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let sameer: Actor;
  let farhan: Actor;
  let kavita: Actor;
  let sameerId: string;
  let requestId: string;
  let h: ReturnType<typeof helpers>;

  const upload = async (id: string, kind: LeaveDocumentKind, title: string) => {
    const deps = { store: storage.store };
    const ticket = await h.as(sameer, (s) =>
      requestLeaveUpload(
        s,
        id,
        { title, kind, fileName: 'paper.png', mediaType: 'image/png', sizeBytes: PNG.length },
        deps,
      ),
    );
    const [intent] = await t.client.db
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    await storage.store.put(intent!.storageKey, PNG, { contentType: 'image/png' });
    await h.as(sameer, (s) => completeLeaveUpload(s, id, ticket.intentId, deps));
  };
  const seen = async (actor: Actor) =>
    (await h.as(actor, (s) => listLeaveRequests(s, { personId: sameerId }))).find(
      (r) => r.id === requestId,
    )!;
  const apply = async (code: string, fromDate: string, toDate: string) => {
    const leaveTypeId = await h.typeId(code);
    return h.as(sameer, (s) =>
      applyForLeave(
        s,
        {
          leaveTypeId,
          fromDate,
          toDate,
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Fever',
        },
        { now: asked },
      ),
    );
  };

  beforeAll(async () => {
    storage = await createTestObjectStore();
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
    h = helpers(t);
    sameer = await grantRole(t, 'employee', 'employee');
    farhan = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    kavita = await t.actor('hradmin');
    sameerId = t.id('person:POS-0005');
    registerLeaveSeams();
    pin(() => asked);
    await h.as(kavita, (s) =>
      runAccrual(s, { from: '2026-01-01', to: '2026-11-06' }, { now: asked }),
    );
    const [sick] = await t.client.db
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(eq(leaveTypes.code, 'SL'));
    await withScope(t.client.db, systemActor(t.orgId), async (s) => {
      const type = (await listLeaveTypes(s, { asOf: '2026-02-01' })).find(
        (x) => x.id === sick!.id,
      )!;
      const v = type.version!;
      await saveLeaveType(s, {
        id: type.id,
        code: type.code,
        name: type.name,
        category: 'sick',
        effectiveFrom: '2026-02-01',
        paid: v.paid,
        halfDaysAllowed: v.halfDaysAllowed,
        documentAfterDays: 2,
        accrues: v.accrues,
        eligibleGender: null,
        eligibleEmploymentTypes: [],
        rules: { medicalWithinDays: 2, fitnessWithinDays: 3 },
      });
    });
  }, 240_000);
  afterAll(async () => {
    pin(null);
    resetSeams();
    await storage?.cleanup();
    await t?.drop();
  });

  it('asks the medical certificate within its days and holds the approval until it is filed', async () => {
    // Wednesday to Friday; the first Saturday of the month is worked.
    const request = await apply('SL', '2026-12-02', '2026-12-04');
    requestId = request.id;
    expect(request.details).toMatchObject({
      askedOn: '2026-11-06',
      backOn: '2026-12-05',
      medicalWithinDays: 2,
      fitnessWithinDays: 3,
    });
    expect((await seen(sameer)).medicalDue).toEqual({
      since: '2026-11-06',
      by: '2026-11-08',
      overdue: false,
    });
    await expect(h.approve(farhan, requestId, asked)).rejects.toMatchObject({
      code: 'errors.leave.documentRequired',
    });
    await upload(requestId, 'medical', 'Medical certificate');
    expect((await seen(sameer)).medicalDue).toBeNull();
    // The fitness certificate is not yet owed, and does not stand in the way.
    await h.approve(farhan, requestId, asked);
    expect((await seen(sameer)).fitnessDue).toBeNull();
  });

  it('shows the fitness certificate as owed from the day back, to the person and to HR', async () => {
    pin(() => ist('2026-12-04', '10:00'));
    expect((await seen(sameer)).fitnessDue).toBeNull();
    pin(() => ist('2026-12-05', '10:00'));
    const due = { since: '2026-12-05', by: '2026-12-08', overdue: false };
    expect((await seen(sameer)).fitnessDue).toEqual(due);
    expect((await seen(kavita)).fitnessDue).toEqual(due);
    pin(() => ist('2026-12-09', '10:00'));
    expect((await seen(kavita)).fitnessDue?.overdue).toBe(true);
  });

  it('is told apart from the medical one and closes what was owed', async () => {
    await upload(requestId, 'fitness', 'Fit to resume');
    expect((await seen(kavita)).fitnessDue).toBeNull();
    const papers = await h.as(kavita, (s) => listLeaveDocuments(s, requestId));
    expect(papers.map((d) => [d.title, d.kind]).sort()).toEqual([
      ['Fit to resume', 'fitness'],
      ['Medical certificate', 'medical'],
    ]);
  });

  it('takes no fitness certificate where none is asked', async () => {
    pin(() => asked);
    const casual = await apply('CL', '2026-12-09', '2026-12-09');
    await expect(upload(casual.id, 'fitness', 'Not asked')).rejects.toThrow(
      'errors.leave.noFitnessAsked',
    );
  });
});
