import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  auditLog,
  billCaptures,
  billReaderSettings,
  billReads,
  documentUploadIntents,
  documentVersions,
  expenseBills,
} from '@solarhr/db';
import {
  approveRequest,
  createDelegation,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { completeUpload, readDocument, requestOwnedUpload } from '@solarhr/core/documents';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { createPayrollTeam, type PayrollTeam } from '@solarhr/module-payroll-run/testing';
import { cameraJpeg } from './photo-fixtures';
import { scrubPhotoLocation } from './pure/photo';
import { createClaudeBillReader } from './reader/claude.server';
import { addEmployeeLogin, seedExpensesForTest } from './testing';
import {
  addBill,
  askReaderOn,
  billPhotoDownload,
  completeBillPhoto,
  completeBillUpload,
  storedUpload,
  discardBillPhoto,
  isApproverOf,
  maySeeLocation,
  createClaim,
  createStandInReader,
  decideLine,
  finishVerification,
  getClaim,
  offered,
  pendingPhotos,
  readerAvailability,
  readerSettings,
  removeBill,
  requestBillPhoto,
  requestBillUpload,
  runBillReadSweep,
  runCoordinatePurge,
  SAMPLE_MARK,
  setCoordinateRetention,
  setDuplicateReason,
  setExpensesClockOverride,
  submitClaim,
  stampPng,
  stopReading,
  sweepAbandonedBillUploads,
  switchReaderOff,
  updateBill,
  withdrawClaim,
  type BillInput,
  type BillReader,
  type PositionInput,
} from './index';

/*
 * Bills from their photos, with invented people, vendors and places: reading off, the stand-in and
 * the Claude reader (against a fake client, never the network); what a person corrects; the same
 * bill claimed twice; where a bill was captured and who is told; the two-person switch.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const clock = new Date(zonedMs('2026-09-28', '10:00', TZ));
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
/** A picture of an invented sample bill; `n` makes it a different picture. */
const sample = (name: string, n: number) => stampPng(PNG, `${SAMPLE_MARK}${name} ${n}`);
const HERE: PositionInput = { state: 'recorded', lat: 18.5211, lng: 73.8574, accuracyM: 30 };
const REFUSED: PositionInput = { state: 'none', reason: 'refused' };
const KEY = { apiKey: 'test-key-never-sent', model: 'claude-test' };
const NO_KEY = { apiKey: null, model: 'claude-test' };

const manual = (over: Partial<BillInput> = {}): BillInput => ({
  billDate: '2026-09-21',
  categoryCode: 'LOCAL_TRAVEL',
  vendor: 'Demo Cabs',
  description: 'Cab to the site',
  amountPaise: 84_000n,
  ...over,
});

describe.skipIf(!gate.available)('bill photos (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let team: PayrollTeam;
  let asha: Actor;
  let head: Actor;
  let bala: Actor;
  let lead: Actor;
  let hr: Actor;
  let admin: Actor;
  let verifier: Actor;
  let finance: Actor;
  let director: Actor;
  let claimA: string;
  let claimB: string;
  let serialA = '';
  const db = () => t.client.db;
  const deps = () => ({ store: storage.store });
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const rejection = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };

  async function upload(
    actor: Actor,
    claimId: string,
    bytes: Buffer,
    position: PositionInput = REFUSED,
    mediaType = 'image/png',
    config = KEY,
  ) {
    const { billId, ticket } = await as(actor, (s) =>
      requestBillPhoto(
        s,
        claimId,
        { fileName: 'bill', mediaType, sizeBytes: bytes.length },
        deps(),
      ),
    );
    const [intent] = await db()
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    await storage.store.put(intent!.storageKey, bytes, { contentType: mediaType });
    const photo = await as(actor, (s) =>
      completeBillPhoto(
        s,
        { claimId, billId, intentId: ticket.intentId, position },
        deps(),
        config,
      ),
    );
    // As the route does it: the refusal has committed by the time it is thrown.
    return storedUpload(photo);
  }
  const sweep = (reader: BillReader | null, timeoutMs?: number) =>
    runBillReadSweep(db(), {
      reader,
      documents: deps(),
      now: () => clock,
      ...(timeoutMs ? { timeoutMs } : {}),
    });
  const photoOf = async (actor: Actor, claimId: string, captureId: string) =>
    (await as(actor, (s) => pendingPhotos(s, claimId))).find((p) => p.captureId === captureId)!;
  const viewBill = async (actor: Actor, claimId: string, billId: string) =>
    (await as(actor, (s) => getClaim(s, claimId, clock))).bills.find((b) => b.id === billId)!;
  const storedBytes = async (captureId: string) => {
    const [capture] = await db().select().from(billCaptures).where(eq(billCaptures.id, captureId));
    return (await as(admin, (s) => readDocument(s, capture!.documentId, {}, deps()))).bytes;
  };
  beforeAll(async () => {
    storage = await createTestObjectStore();
    t = await createSeededTestDatabase();
    await seedExpensesForTest(t);
    const pinned = () => clock;
    setClockOverride(pinned);
    setExpensesClockOverride(pinned);
    team = await createPayrollTeam(t, { prefix: 'BPX', joinerStart: '2026-08-10' });
    lead = team.managers.lead;
    head = team.managers.head;
    hr = team.hr;
    admin = await t.actor('admin');
    asha = await addEmployeeLogin(t, { name: team.fx.names.asha, personId: team.fx.persons.asha });
    bala = await addEmployeeLogin(t, { name: team.fx.names.bala, personId: team.fx.persons.bala });
    const staff = async (name: string, roleKey: string) =>
      (await createCompStaff(t, { name: `${name} Demo-Bill`, roleKey })).actor();
    verifier = await staff('Vera Verifier', 'hr_executive');
    finance = await staff('Fiona Finance', 'payroll');
    director = await staff('Dina Director', 'director');
    claimA = (await as(asha, (s) => createClaim(s, { purpose: 'Demo site visit' }))).id;
    claimB = (await as(bala, (s) => createClaim(s, { purpose: 'Demo dealer meeting' }))).id;
  }, 600_000);
  afterAll(async () => {
    setClockOverride(null);
    setExpensesClockOverride(null);
    await storage?.cleanup();
    await t?.drop();
  });

  describe('with reading off', () => {
    it('is off until switched on, and not set up without a key', async () => {
      expect(await as(asha, (s) => readerAvailability(s.tx, s.actor.orgId, KEY))).toBe('off');
      expect(await as(asha, (s) => readerAvailability(s.tx, s.actor.orgId, NO_KEY))).toBe(
        'not_configured',
      );
    });

    it('keeps the capture, reads nothing and takes the line as typed', async () => {
      const photo = await upload(asha, claimA, sample('taxi', 1), HERE);
      expect(photo.reading).toBeNull();
      expect(await sweep(createStandInReader())).toEqual({
        done: 0,
        failed: 0,
        timedOut: 0,
        skipped: 0,
        problems: [],
      });
      const line = await as(asha, (s) =>
        addBill(s, claimA, manual({ captureId: photo.captureId })),
      );
      expect(line).toMatchObject({ hasFile: true });
      expect(line.fieldSources.vendor!.source).toBe('typed');
      // The same photo makes one line only.
      expect(
        await rejection(
          as(asha, (s) => addBill(s, claimA, manual({ captureId: photo.captureId }))),
        ),
      ).toContain('photoUsed');
      await as(asha, (s) => removeBill(s, line.id));
      expect(await as(asha, (s) => pendingPhotos(s, claimA))).toEqual([]);
    });
  });

  describe('switching reading on', () => {
    it('needs a second person, who is shown where the images go', async () => {
      for (const actor of [asha, finance, verifier]) {
        expect(await rejection(as(actor, (s) => askReaderOn(s)))).toContain('accessDenied');
        expect(await rejection(as(actor, (s) => setCoordinateRetention(s, 30)))).toContain(
          'accessDenied',
        );
      }
      const asked = await as(hr, (s) => askReaderOn(s));
      const view = await as(admin, (s) => readerSettings(s, KEY));
      expect(view.enabled).toBe(false);
      expect(view.statement).toContain('model provider');
      expect(view.pending).toMatchObject({ mine: false });
      expect(
        await rejection(
          as(hr, (s) =>
            approveRequest(s, asked.approvalRequestId, { comment: null }, { now: clock }),
          ),
        ),
      ).toContain('makerChecker');
      expect(await rejection(as(hr, (s) => askReaderOn(s)))).toContain('readerAlreadyAsked');
      await as(admin, (s) =>
        approveRequest(s, asked.approvalRequestId, { comment: null }, { now: clock }),
      );
      const [row] = await db().select().from(billReaderSettings);
      expect(row).toMatchObject({ enabled: true, enabledBy: hr.userId, approvedBy: admin.userId });
      expect(await rejection(as(asha, (s) => switchReaderOff(s)))).toContain('accessDenied');
    });

    it('is refused by the database without that approval', async () => {
      await db().update(billReaderSettings).set({ enabled: false });
      expect(
        await rejection(
          db()
            .update(billReaderSettings)
            .set({ enabled: true, enabledBy: finance.userId, approvedBy: director.userId }),
        ),
      ).toContain('second person');
      await db()
        .update(billReaderSettings)
        .set({ enabled: true, enabledBy: hr.userId, approvedBy: admin.userId });
    });
  });

  describe('read by the stand-in', () => {
    it('fills what is sure, leaves the doubtful empty, and keeps proposed and confirmed', async () => {
      const photo = await upload(asha, claimA, sample('taxi', 2), HERE);
      expect(photo.reading!.state).toBe('queued');
      expect(await sweep(createStandInReader({ date: '2026-09-21' }))).toMatchObject({ done: 1 });
      const read = (await photoOf(asha, claimA, photo.captureId)).reading!;
      expect(read.state).toBe('done');
      const filled = offered(read.proposed);
      expect(filled).toMatchObject({
        vendor: 'Shree Sai Travles',
        amountPaise: '84000',
        categoryCode: 'LOCAL_TRAVEL',
      });
      expect(filled.billNumber).toBeUndefined();
      expect(read.proposed.billNumber).toEqual({ value: '118', confidence: 0.4 });
      // A waiting photo is its claim's: nobody else opens, drops, completes or uses it.
      const others = [
        () => as(bala, (s) => billPhotoDownload(s, photo.captureId, deps())),
        () => as(bala, (s) => discardBillPhoto(s, photo.captureId)),
        () => as(bala, (s) => pendingPhotos(s, claimA)),
        () =>
          as(bala, (s) =>
            requestBillPhoto(
              s,
              claimA,
              { fileName: 'x.png', mediaType: 'image/png', sizeBytes: 10 },
              deps(),
            ),
          ),
        () =>
          as(bala, (s) =>
            addBill(s, claimB, manual({ vendor: 'Demo Other', captureId: photo.captureId })),
          ),
      ];
      // One at a time: a refusal nobody is waiting for yet fails the run.
      for (const attempt of others) expect(await rejection(attempt())).toContain('notFound');

      // Nothing is on the claim before the person saves it.
      expect(
        await db().select().from(expenseBills).where(eq(expenseBills.claimId, claimA)),
      ).toEqual([]);

      const line = await as(asha, (s) =>
        addBill(s, claimA, manual({ vendor: 'Shree Sai Travels', captureId: photo.captureId })),
      );
      expect(line.fieldSources.amountPaise).toMatchObject({ source: 'extracted' });
      expect(line.fieldSources.vendor!.source).toBe('typed');
      const seen = await viewBill(asha, claimA, line.id);
      expect(seen.photo!.reading!.corrections).toEqual([
        { field: 'vendor', proposed: 'Shree Sai Travles', confirmed: 'Shree Sai Travels' },
      ]);
      const [kept] = await db()
        .select()
        .from(billReads)
        .where(eq(billReads.captureId, photo.captureId));
      expect(kept!.proposed!.vendor!.value).toBe('Shree Sai Travles');
      expect(kept!.confirmed!.vendor).toBe('Shree Sai Travels');
      expect(
        await rejection(
          db().update(billReads).set({ proposed: {} }).where(eq(billReads.id, kept!.id)),
        ),
      ).toContain('is kept');
    });

    it('shows what was changed after the line was saved, too', async () => {
      const [line] = await db().select().from(expenseBills).where(eq(expenseBills.claimId, claimA));
      const typed = manual({ vendor: 'Shree Sai Travels', amountPaise: 184_000n });
      await as(asha, (s) => updateBill(s, line!.id, typed));
      expect(
        (await viewBill(asha, claimA, line!.id)).photo!.reading!.corrections.map((c) => c.field),
      ).toEqual(expect.arrayContaining(['vendor', 'amountPaise']));
      await as(asha, (s) => updateBill(s, line!.id, manual({ vendor: 'Shree Sai Travels' })));
    });

    it('stops reading when the person types instead', async () => {
      const photo = await upload(asha, claimA, sample('taxi', 12));
      await as(asha, (s) => stopReading(s, photo.captureId));
      expect(await sweep(createStandInReader())).toMatchObject({ done: 0, failed: 0 });
      expect((await photoOf(asha, claimA, photo.captureId)).reading!.state).toBe('abandoned');
      await as(asha, (s) => discardBillPhoto(s, photo.captureId));
    });

    it('hands back the reading when it finished before "type now" was pressed', async () => {
      const photo = await upload(asha, claimA, sample('meal', 40));
      expect(await sweep(createStandInReader())).toMatchObject({ done: 1 });
      const now = await as(asha, (s) => stopReading(s, photo.captureId));
      expect(now.reading).toMatchObject({ state: 'done' });
      expect(offered(now.reading!.proposed).vendor).toBe('Annapurna Demo Kitchen');
      await as(asha, (s) => discardBillPhoto(s, photo.captureId));
    });

    it('does not send a bill stopped while its file was being fetched', async () => {
      const photo = await upload(asha, claimA, sample('meal', 41));
      let sent = 0;
      const reader: BillReader = {
        provider: 'stand_in',
        model: null,
        read: async () => {
          sent += 1;
          return { vendor: { value: 'Demo Cafe', confidence: 0.9 } };
        },
      };
      // The person presses "Type now" after the worker took the reading, before the bill leaves.
      const store = Object.assign(Object.create(storage.store) as typeof storage.store, {
        get: async (key: string) => {
          await as(asha, (s) => stopReading(s, photo.captureId));
          return storage.store.get(key);
        },
      });
      expect(
        await runBillReadSweep(db(), { reader, documents: { store }, now: () => clock }),
      ).toMatchObject({ done: 0, skipped: 1 });
      expect(sent).toBe(0);
      expect((await photoOf(asha, claimA, photo.captureId)).reading!.state).toBe('abandoned');
      await as(asha, (s) => discardBillPhoto(s, photo.captureId));
    });

    it('tells HR, not the claimant, when reading fails for reasons not the bill’s', async () => {
      const refusing = (status: number): BillReader => ({
        provider: 'stand_in',
        model: null,
        read: async () => {
          throw Object.assign(new Error('a provider’s words, never stored'), { status });
        },
      });
      let n = 400;
      const read = async (reader: BillReader, who = asha, claim = claimA) => {
        const photo = await upload(who, claim, sample('meal', (n += 1)));
        const swept = await sweep(reader);
        const seen = (await photoOf(who, claim, photo.captureId)).reading!;
        await as(who, (s) => discardBillPhoto(s, photo.captureId));
        const told = (await as(hr, (s) => readerSettings(s, KEY))).problem;
        return { photo, swept, seen, told };
      };
      const good = () => read(createStandInReader());

      expect((await good()).told).toBeNull();
      // A 400 is that bill's failure: one bad picture answers it, so HR is not warned by one.
      const bad = await read(refusing(400));
      expect(bad.swept.problems).toEqual([
        { captureId: bad.photo.captureId, code: 'reader_error', errorClass: 'Error', status: 400 },
      ]);
      expect(bad.told).toBeNull();
      // Five in a row from one person are as likely five bad pictures.
      for (const status of [400, 429, 400, 400]) {
        expect((await read(refusing(status))).told).toBeNull();
      }
      // A wrong model or beta name answers 400 to everyone: with a second person in the run, said.
      expect((await read(refusing(400), bala, claimB)).told).toBe('reader_failing');
      // It is for whoever can put it right, not for everyone who may read the settings.
      expect((await as(asha, (s) => readerSettings(s, KEY))).problem).toBeNull();
      expect((await good()).told).toBeNull();

      for (const [status, code] of [
        [401, 'reader_auth'],
        [403, 'reader_auth'],
        [404, 'reader_config'],
      ] as const) {
        const refused = await read(refusing(status));
        expect(refused.swept.problems[0]).toMatchObject({ code, status });
        // The claimant is told only that it could not be read.
        expect(refused.seen).toMatchObject({ state: 'failed', errorCode: 'reader_error' });
        expect(refused.told).toBe(code);
        // A busy provider afterwards does not take the warning away; a read that works does.
        expect((await read(refusing(429))).told).toBe(code);
        expect((await good()).told).toBeNull();
      }
    });

    it('does not blame the provider for a bill that could not be fetched', async () => {
      const store = Object.assign(Object.create(storage.store) as typeof storage.store, {
        get: async () => {
          throw new TypeError('the store would not');
        },
      });
      for (const [i, who] of [asha, bala, asha, bala, asha].entries()) {
        const claim = who === asha ? claimA : claimB;
        const photo = await upload(who, claim, sample('meal', 500 + i));
        const swept = await runBillReadSweep(db(), {
          reader: createStandInReader(),
          documents: { store },
          now: () => clock,
        });
        expect(swept.problems).toEqual([
          { captureId: photo.captureId, code: 'not_sent', errorClass: 'TypeError', status: null },
        ]);
        await as(who, (s) => discardBillPhoto(s, photo.captureId));
      }
      expect((await as(hr, (s) => readerSettings(s, KEY))).problem).toBeNull();
    });

    it('does not send a bill stopped while the one before it was being read', async () => {
      const first = await upload(asha, claimA, sample('meal', 15));
      const second = await upload(asha, claimA, sample('meal', 16));
      let sent = 0;
      const reader: BillReader = {
        provider: 'stand_in',
        model: null,
        read: async () => {
          sent += 1;
          await as(asha, (s) => stopReading(s, second.captureId));
          return { vendor: { value: 'Demo Cafe', confidence: 0.9 } };
        },
      };
      expect(await sweep(reader)).toMatchObject({ done: 1 });
      expect(sent).toBe(1);
      expect((await photoOf(asha, claimA, second.captureId)).reading!.state).toBe('abandoned');
      for (const photo of [first, second]) {
        await as(asha, (s) => discardBillPhoto(s, photo.captureId));
      }
    });

    it('leaves a new read a moment when the worker has nothing to read it with', async () => {
      const photo = await upload(asha, claimA, sample('meal', 17));
      expect(await sweep(null)).toMatchObject({ skipped: 0 });
      expect((await photoOf(asha, claimA, photo.captureId)).reading!.state).toBe('queued');
      await db()
        .update(billReads)
        .set({ requestedAt: new Date(Date.now() - 120_000) })
        .where(eq(billReads.captureId, photo.captureId));
      expect(await sweep(null)).toMatchObject({ skipped: 1 });
      expect((await photoOf(asha, claimA, photo.captureId)).reading).toMatchObject({
        state: 'skipped',
        errorCode: 'not_configured',
      });
      await as(asha, (s) => discardBillPhoto(s, photo.captureId));
    });

    it('says when it could not read a bill, and the person types it', async () => {
      const photo = await upload(asha, claimA, sample('nothing-known', 3));
      expect(await sweep(createStandInReader())).toMatchObject({ failed: 1 });
      expect((await photoOf(asha, claimA, photo.captureId)).reading).toMatchObject({
        state: 'failed',
        errorCode: 'unreadable',
      });
      const line = await as(asha, (s) =>
        addBill(
          s,
          claimA,
          manual({ billNumber: 'T-77', amountPaise: 12_000n, captureId: photo.captureId }),
        ),
      );
      expect(line.fieldSources.amountPaise!.source).toBe('typed');
    });

    it('gives up on a reader that does not answer', async () => {
      const photo = await upload(asha, claimA, sample('meal', 4));
      const silent: BillReader = {
        provider: 'stand_in',
        model: null,
        read: () => new Promise(() => undefined),
      };
      expect(await sweep(silent, 50)).toMatchObject({ timedOut: 1 });
      expect((await photoOf(asha, claimA, photo.captureId)).reading!.state).toBe('timed_out');
      await as(asha, (s) =>
        addBill(
          s,
          claimA,
          manual({
            categoryCode: 'MEALS',
            vendor: 'Demo Cafe',
            billNumber: 'C-9',
            amountPaise: 30_000n,
            captureId: photo.captureId,
          }),
        ),
      );
    });
  });

  describe('read by Claude', () => {
    const answer = {
      vendor: { value: 'Demo Stationers', confidence: 0.92 },
      amount: { value: '410.00', confidence: 0.99 },
      categoryCode: { value: 'OFFICE', confidence: 0.8 },
    };
    const sent: unknown[] = [];
    const claude = () =>
      createClaudeBillReader(KEY, {
        client: {
          beta: {
            messages: {
              create: async (request: unknown) => {
                sent.push(request);
                return {
                  stop_reason: 'end_turn',
                  content: [{ type: 'text', text: JSON.stringify(answer) }],
                };
              },
            },
          },
        } as never,
      });

    it('is given the image and the categories, and no name', async () => {
      const photo = await upload(asha, claimA, sample('office', 5));
      expect(await sweep(claude())).toMatchObject({ done: 1 });
      expect((await photoOf(asha, claimA, photo.captureId)).reading!.proposed.vendor!.value).toBe(
        'Demo Stationers',
      );
      const words = JSON.stringify(sent[0]);
      expect(words).toContain('LOCAL_TRAVEL');
      expect(words).not.toContain(team.fx.names.asha);
    });

    it('is not called once switched off, and reads under way are dropped', async () => {
      const waiting = await upload(asha, claimA, sample('office', 6));
      await as(hr, (s) => switchReaderOff(s));
      expect((await photoOf(asha, claimA, waiting.captureId)).reading!.state).toBe('abandoned');
      const before = sent.length;
      // One left queued by any other road is dropped by the worker itself.
      await db()
        .update(billReads)
        .set({ state: 'queued' })
        .where(eq(billReads.captureId, waiting.captureId));
      expect(await sweep(claude())).toMatchObject({ skipped: 1 });
      expect(sent).toHaveLength(before);
      const after = await upload(asha, claimA, sample('office', 7));
      expect(after.reading).toBeNull();
    });
  });

  describe('where and when a bill was captured', () => {
    let billId: string;

    it('records the browser’s place, reads the photo’s own and blanks it in the file', async () => {
      const file = cameraJpeg({ lat: 18.6, lng: 73.9 }, 'invented-receipt');
      const photo = await upload(asha, claimA, file, HERE, 'image/jpeg');
      const [capture] = await db()
        .select()
        .from(billCaptures)
        .where(eq(billCaptures.id, photo.captureId));
      expect(capture).toMatchObject({ locationState: 'recorded', lat: 18.5211, lng: 73.8574 });
      expect(capture!.photoLat).toBeCloseTo(18.6, 4);
      expect(capture!.photoTakenAt!.toISOString()).toBe('2026-09-21T07:35:00.000Z');
      const stored = await storedBytes(photo.captureId);
      // Only the picture is kept: no camera block, owner or serial for a download or a model.
      expect(stored.includes('Exif')).toBe(false);
      expect(stored.includes('Demo Owner')).toBe(false);
      expect(stored.includes('invented-receipt')).toBe(true);
      expect(scrubPhotoLocation(stored).place).toBeNull();
      expect(photo.location).toMatchObject({
        state: 'recorded',
        place: { lat: 18.5211, lng: 73.8574, accuracyM: 30 },
        photoTakenTime: '13:05',
      });
      expect(photo.location!.photoDistanceM).toBeGreaterThan(8_000);
      billId = photo.billId;
      await as(asha, (s) =>
        addBill(
          s,
          claimA,
          manual({ billNumber: 'J-1', amountPaise: 11_100n, captureId: photo.captureId }),
        ),
      );
      // A location cannot be rewritten, only removed.
      expect(
        await rejection(
          db().update(billCaptures).set({ lat: 1 }).where(eq(billCaptures.id, photo.captureId)),
        ),
      ).toContain('only be removed');
    });

    it('refuses a photo it cannot walk, and keeps nothing of it', async () => {
      const cut = cameraJpeg({ lat: 18.6, lng: 73.9 }, 'cut').subarray(0, 100);
      const before = (await db().select().from(billCaptures)).length;
      expect(await rejection(upload(asha, claimA, Buffer.from(cut), HERE, 'image/jpeg'))).toContain(
        'unreadablePhoto',
      );
      expect(await db().select().from(billCaptures)).toHaveLength(before);
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .orderBy(desc(documentUploadIntents.createdAt))
        .limit(1);
      expect(await storage.store.get(intent!.storageKey)).toBeNull();
      // And the refusal is on the record: it did not roll back with the upload.
      expect(intent).toMatchObject({
        status: 'rejected',
        rejectionCode: 'errors.expenses.unreadablePhoto',
      });
      const trail = await db().select().from(auditLog).where(eq(auditLog.entityId, intent!.id));
      expect(trail.map((row) => row.action)).toContain('expenses.bill.upload_refused');
    });

    it('records a refusal by the document store too', async () => {
      const claim = (await as(asha, (s) => createClaim(s, { purpose: 'Demo mismatch' }))).id;
      // Said to be a PNG, and is not one.
      expect(
        await rejection(upload(asha, claim, Buffer.from('%PDF-1.4 not a picture'), HERE)),
      ).toContain('errors.documents.contentMismatch');
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .orderBy(desc(documentUploadIntents.createdAt))
        .limit(1);
      expect(intent!.status).toBe('rejected');
      const trail = await db()
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, intent!.newDocumentId));
      expect(trail.map((row) => row.action)).toContain('document.upload.reject');
    });

    it('says a PDF was not searched for a place of its own', async () => {
      const claim = (await as(asha, (s) => createClaim(s, { purpose: 'Demo PDF' }))).id;
      const file = Buffer.from('%PDF-1.4 an invented invoice');
      const pdf = await upload(asha, claim, file, HERE, 'application/pdf');
      expect(pdf.location).toMatchObject({ fileSearched: false, photoPlace: null });
      // It goes as it came.
      expect(await storedBytes(pdf.captureId)).toEqual(file);
      const picture = await upload(asha, claim, sample('meal', 22), HERE);
      expect(picture.location!.fileSearched).toBe(true);
    });

    it('records a refusal as no location', async () => {
      const photo = await upload(asha, claimA, sample('meal', 8), REFUSED);
      expect(photo.location).toMatchObject({ state: 'none', reason: 'refused', place: null });
      await db()
        .update(billCaptures)
        .set({ discardedAt: clock })
        .where(eq(billCaptures.id, photo.captureId));
    });

    it('counts the uploader and the claimant each on their own', async () => {
      const may = (actor: Actor, capturedBy: string, claimantUserId: string | null) =>
        as(actor, (s) =>
          maySeeLocation(s, {
            capturedBy,
            personId: team.fx.persons.asha,
            claimantUserId,
            approvals: null,
          }),
        );
      // Raised and photographed by HR for her: she is the claimant, not the uploader.
      expect(await may(asha, hr.userId!, asha.userId)).toBe(true);
      expect(await may(verifier, verifier.userId!, asha.userId)).toBe(true);
      expect(await may(verifier, hr.userId!, asha.userId)).toBe(false);
    });

    it('is shown to the claimant, the claim’s approver, HR admin and admin, and to nobody else', async () => {
      const seenBy = async (actor: Actor) =>
        (await viewBill(actor, claimA, billId)).photo!.location !== null;
      expect(await seenBy(asha)).toBe(true);
      expect(await seenBy(hr)).toBe(true);
      expect(await seenBy(admin)).toBe(true);
      // Before the claim is with them, the manager only reads the claim.
      expect(await seenBy(lead)).toBe(false);
      await as(asha, (s) => submitClaim(s, claimA, { now: clock }));
      serialA = (await as(asha, (s) => getClaim(s, claimA, clock))).claim.serial!;
      for (const b of await db()
        .select()
        .from(expenseBills)
        .where(eq(expenseBills.claimId, claimA))) {
        await as(verifier, (s) => decideLine(s, b.id, { decision: 'accept' }));
      }
      await as(verifier, (s) => finishVerification(s, claimA, { now: clock }));
      expect(await seenBy(lead)).toBe(true);
      expect(await seenBy(verifier)).toBe(false);
      expect(await seenBy(finance)).toBe(false);
      expect(await seenBy(director)).toBe(false);
      // Whoever acts for the approver while it is pending, and only then.
      const standsIn = () => as(head, (s) => isApproverOf(s, ['expenses.claim'], claimA));
      expect(await standsIn()).toBe(false);
      await as(lead, (s) =>
        createDelegation(s, {
          delegateId: head.userId!,
          startsOn: '2026-01-01',
          endsOn: '2026-12-31',
        }),
      );
      expect(await standsIn()).toBe(true);
      const [approval] = await db()
        .select()
        .from(approvalRequests)
        .where(and(eq(approvalRequests.entityId, claimA)))
        .orderBy(desc(approvalRequests.createdAt));
      await as(lead, (s) => approveRequest(s, approval!.id, { comment: null }, { now: clock }));
      // Afterwards too.
      expect(await seenBy(lead)).toBe(true);
    });

    it('is removed early only where the company set a period, and says so', async () => {
      const later = () => new Date(clock.getTime() + 40 * 86_400_000);
      const open = (await as(asha, (s) => createClaim(s, { purpose: 'Demo open claim' }))).id;
      const waiting = await upload(asha, open, sample('meal', 9), HERE);
      await as(asha, (s) =>
        addBill(
          s,
          open,
          manual({ vendor: 'Demo Open', amountPaise: 7_700n, captureId: waiting.captureId }),
        ),
      );
      await as(asha, (s) => submitClaim(s, open, { now: clock }));
      expect(await runCoordinatePurge(db(), { now: later })).toEqual({ removed: 0, failures: [] });
      await as(hr, (s) => setCoordinateRetention(s, 30));
      expect((await runCoordinatePurge(db(), { now: later })).removed).toBeGreaterThan(0);
      const view = await viewBill(asha, claimA, billId);
      expect(view.photo!.location).toMatchObject({
        state: 'removed',
        place: null,
        photoPlace: null,
      });
      const [kept] = await db()
        .select()
        .from(billCaptures)
        .where(eq(billCaptures.id, waiting.captureId));
      expect(kept).toMatchObject({ locationState: 'recorded', lat: 18.5211 });
    });

    it('removes the file of a bill finished after its time ran out', async () => {
      const claim = (await as(asha, (s) => createClaim(s, { purpose: 'Demo slow line' }))).id;
      const file = Buffer.from('%PDF-1.4 an invented bill, finished late');
      const { billId, ticket } = await as(asha, (s) =>
        requestBillPhoto(
          s,
          claim,
          { fileName: 'bill.pdf', mediaType: 'application/pdf', sizeBytes: file.length },
          deps(),
        ),
      );
      const intentRow = async () =>
        (
          await db()
            .select()
            .from(documentUploadIntents)
            .where(eq(documentUploadIntents.id, ticket.intentId))
        )[0]!;
      const { storageKey } = await intentRow();
      await storage.store.put(storageKey, file, { contentType: 'application/pdf' });
      const late = { store: storage.store, now: () => new Date(Date.now() + 3_600_000) };
      const done = await as(asha, (s) =>
        completeBillPhoto(
          s,
          { claimId: claim, billId, intentId: ticket.intentId, position: REFUSED },
          late,
          KEY,
        ),
      );
      expect(done).toEqual({ rejected: 'errors.documents.intentExpired' });
      expect(await storage.store.get(storageKey)).toBeNull();
      expect((await intentRow()).status).toBe('expired');
    });

    it('lets no other route finish an upload of a bill, even for the employee’s own', async () => {
      const claim = (await as(asha, (s) => createClaim(s, { purpose: 'Demo other routes' }))).id;
      const put = async (intentId: string, bytes: Buffer) => {
        const [intent] = await db()
          .select()
          .from(documentUploadIntents)
          .where(eq(documentUploadIntents.id, intentId));
        await storage.store.put(intent!.storageKey, bytes, { contentType: 'image/png' });
      };
      const generic = (intentId: string) =>
        rejection(as(asha, (s) => completeUpload(s, intentId, deps())));
      const file = sample('meal', 14);
      const picture = { fileName: 'bill.png', mediaType: 'image/png', sizeBytes: file.length };

      // A photo's upload, and an upload for a line, issued by the claim screens' routes.
      const photo = await as(asha, (s) => requestBillPhoto(s, claim, picture, deps()));
      await put(photo.ticket.intentId, file);
      expect(await generic(photo.ticket.intentId)).toContain('moduleOnly');
      // Left for its module, which finishes it.
      await as(asha, (s) =>
        completeBillPhoto(
          s,
          { claimId: claim, billId: photo.billId, intentId: photo.ticket.intentId },
          deps(),
          KEY,
        ),
      );
      const line = await as(asha, (s) =>
        addBill(s, claim, manual({ vendor: 'Demo Door', amountPaise: 6_100n })),
      );
      const forLine = await as(asha, (s) => requestBillUpload(s, line.id, picture, deps()));
      await put(forLine.intentId, file);
      expect(await generic(forLine.intentId)).toContain('moduleOnly');
    });

    it('says nothing of a file put there by another road', async () => {
      const claim = (await as(asha, (s) => createClaim(s, { purpose: 'Demo replaced' }))).id;
      const photo = await upload(asha, claim, sample('meal', 10), HERE);
      const line = await as(asha, (s) =>
        addBill(
          s,
          claim,
          manual({ vendor: 'Demo Swap', amountPaise: 6_600n, captureId: photo.captureId }),
        ),
      );
      expect((await viewBill(asha, claim, line.id)).photo!.location!.place).not.toBeNull();
      const [bill] = await db().select().from(expenseBills).where(eq(expenseBills.id, line.id));
      const versions = () =>
        db()
          .select()
          .from(documentVersions)
          .where(eq(documentVersions.documentId, bill!.documentId!));
      const other = sample('hotel', 11);
      // The employee may ask the document store for a new version of their own bill file...
      const ticket = await as(asha, (s) =>
        requestOwnedUpload(
          s,
          {
            typeKey: 'expense_bill',
            ownerEntityType: 'expenses.bill',
            ownerEntityId: line.id,
            documentId: bill!.documentId!,
            title: 'Bill',
            fileName: 'other.png',
            mediaType: 'image/png',
            sizeBytes: other.length,
            expiresOn: null,
          },
          deps(),
        ),
      );
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await storage.store.put(intent!.storageKey, other, { contentType: 'image/png' });
      // ...but not finish it there, so no version is added.
      expect(
        await rejection(as(asha, (s) => completeUpload(s, ticket.intentId, deps()))),
      ).toContain('moduleOnly');
      expect(await versions()).toHaveLength(1);
      // A version that arrives some other way (written by the server) has no capture.
      await as(asha, (s) =>
        completeUpload(s, ticket.intentId, { ...deps(), completing: 'expenses.bill' }),
      );
      const seen = (await viewBill(asha, claim, line.id)).photo!;
      expect(seen.location).toMatchObject({ state: 'none', reason: 'not_asked', place: null });
      expect(seen.reading).toBeNull();
    });
  });

  describe('the same bill twice', () => {
    const shared = () => cameraJpeg({ lat: 19.1, lng: 72.9 }, 'the shared dinner');

    it('flags the same file claimed by someone else, without naming the claim', async () => {
      const [first] = await db()
        .select()
        .from(expenseBills)
        .where(and(eq(expenseBills.claimId, claimA), eq(expenseBills.lineNo, 1)));
      const [capture] = await db()
        .select()
        .from(billCaptures)
        .where(eq(billCaptures.ownerId, first!.id));
      const bytes = await storedBytes(capture!.id);
      const photo = await upload(bala, claimB, Buffer.from(bytes), REFUSED);
      const line = await as(bala, (s) =>
        addBill(
          s,
          claimB,
          manual({ vendor: 'Another Vendor', amountPaise: 9_000n, captureId: photo.captureId }),
        ),
      );
      const mine = await viewBill(bala, claimB, line.id);
      expect(mine.duplicates).toEqual([
        { source: 'claim', match: 'file', claimId: null, label: null },
      ]);
      expect(await rejection(as(bala, (s) => submitClaim(s, claimB, { now: clock })))).toContain(
        'duplicateReasonNeeded',
      );
      expect(await rejection(as(bala, (s) => setDuplicateReason(s, line.id, 'ok')))).toContain(
        'duplicateReasonLength',
      );
      await as(bala, (s) => setDuplicateReason(s, line.id, 'We travelled together.'));
      // A reason belongs to the bill it was given for: a changed bill asks again.
      const changed = manual({ vendor: 'Another Vendor', amountPaise: 9_500n });
      await as(bala, (s) => updateBill(s, line.id, changed));
      expect((await viewBill(bala, claimB, line.id)).duplicateReason).toBeNull();
      await as(bala, (s) => setDuplicateReason(s, line.id, 'We travelled together.'));
    });

    it('flags the same vendor, number, date and amount, and names the claim to who may read it', async () => {
      // A file of its own: only what the bill says repeats.
      const photo = await upload(bala, claimB, sample('meal', 13));
      const line = await as(bala, (s) =>
        addBill(
          s,
          claimB,
          manual({
            categoryCode: 'MEALS',
            vendor: 'demo cafe',
            billNumber: 'c 9',
            amountPaise: 30_000n,
            captureId: photo.captureId,
          }),
        ),
      );
      await as(bala, (s) => setDuplicateReason(s, line.id, 'Half of the team lunch.'));
      const anHourLater = new Date(clock.getTime() + 3_600_000);
      await as(bala, (s) => submitClaim(s, claimB, { now: anHourLater }));
      const forVerifier = await viewBill(verifier, claimB, line.id);
      expect(forVerifier.duplicateReason).toBe('Half of the team lunch.');
      expect(forVerifier.duplicates).toEqual([
        {
          source: 'claim',
          match: 'details',
          claimId: claimA,
          label: expect.stringContaining(serialA),
        },
      ]);
      // The earlier claim is not flagged by the later one.
      expect(
        (await as(asha, (s) => getClaim(s, claimA, clock))).bills.flatMap((b) => b.duplicates),
      ).toEqual([]);
    });

    const attachTo = async (billId: string, bytes: Buffer) => {
      const ticket = await as(asha, (s) =>
        requestBillUpload(
          s,
          billId,
          { fileName: 'bill.png', mediaType: 'image/png', sizeBytes: bytes.length },
          deps(),
        ),
      );
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await storage.store.put(intent!.storageKey, bytes, { contentType: 'image/png' });
      storedUpload(await as(asha, (s) => completeBillUpload(s, billId, ticket.intentId, deps())));
    };

    it('keeps the reason given when an emergency claim’s file arrives late', async () => {
      const claim = (
        await as(asha, (s) =>
          createClaim(s, {
            kind: 'emergency',
            purpose: 'Demo breakdown',
            emergencyNote: 'The inverter at the demo site failed.',
          }),
        )
      ).id;
      const line = await as(asha, (s) =>
        addBill(
          s,
          claim,
          manual({
            categoryCode: 'MEALS',
            vendor: 'Demo Cafe',
            billNumber: 'C-9',
            amountPaise: 30_000n,
          }),
        ),
      );
      await as(asha, (s) => setDuplicateReason(s, line.id, 'A second round for the crew.'));
      await as(asha, (s) => submitClaim(s, claim, { now: clock }));
      await attachTo(line.id, sample('meal', 18));
      const [row] = await db().select().from(expenseBills).where(eq(expenseBills.id, line.id));
      expect(row!.duplicateReason).toBe('A second round for the crew.');
    });

    it('matches the file a bill has now, not one it replaced', async () => {
      const file = (n: number) => sample('meal', n);
      const make = async (actor: Actor, amountPaise: bigint) => {
        const claim = (await as(actor, (s) => createClaim(s, { purpose: 'Demo versions' }))).id;
        const line = await as(actor, (s) => addBill(s, claim, manual({ amountPaise })));
        return { claim, line: line.id };
      };
      const first = await make(asha, 4_100n);
      await attachTo(first.line, file(20));
      await attachTo(first.line, file(21));
      await as(asha, (s) => submitClaim(s, first.claim, { now: clock }));
      const duplicatesOf = async (n: number) => {
        const claim = (await as(bala, (s) => createClaim(s, { purpose: 'Demo versions' }))).id;
        const photo = await upload(bala, claim, file(n));
        const line = await as(bala, (s) =>
          addBill(s, claim, manual({ amountPaise: 4_200n, captureId: photo.captureId })),
        );
        const found = (await viewBill(bala, claim, line.id)).duplicates;
        await as(bala, (s) => removeBill(s, line.id));
        return found.map((d) => d.match);
      };
      expect(await duplicatesOf(20)).toEqual([]);
      expect(await duplicatesOf(21)).toEqual(['file']);
    });

    it('sees one bill handed in by two people at once', async () => {
      const make = async (actor: Actor) => {
        const claim = (await as(actor, (s) => createClaim(s, { purpose: 'Demo at once' }))).id;
        await as(actor, (s) =>
          addBill(
            s,
            claim,
            manual({ vendor: 'Demo Race', billNumber: 'R-1', amountPaise: 4_400n }),
          ),
        );
        return claim;
      };
      const mine = await make(asha);
      const theirs = await make(bala);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let handedIn!: () => void;
      const submitted = new Promise<void>((resolve) => (handedIn = resolve));
      // The first is handed in and not yet committed while the second tries.
      const first = as(asha, async (s) => {
        await submitClaim(s, mine, { now: clock });
        handedIn();
        await held;
      });
      await submitted;
      const second = rejection(
        as(bala, (s) => submitClaim(s, theirs, { now: new Date(clock.getTime() + 3_600_000) })),
      );
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      release();
      await first;
      expect(await second).toContain('duplicateReasonNeeded');
    });

    it('removes a file whose upload was never finished', async () => {
      const claim = (await as(asha, (s) => createClaim(s, { purpose: 'Demo left' }))).id;
      const file = sample('meal', 19);
      const { ticket } = await as(asha, (s) =>
        requestBillPhoto(
          s,
          claim,
          { fileName: 'bill.png', mediaType: 'image/png', sizeBytes: file.length },
          deps(),
        ),
      );
      const intentRow = async () =>
        (
          await db()
            .select()
            .from(documentUploadIntents)
            .where(eq(documentUploadIntents.id, ticket.intentId))
        )[0]!;
      const { storageKey } = await intentRow();
      await storage.store.put(storageKey, file, { contentType: 'image/png' });
      const sweepAt = (now: Date) =>
        sweepAbandonedBillUploads(db(), ['expenses.bill'], {
          now: () => now,
          store: storage.store,
        });
      await sweepAt(new Date(Date.now() - 3_600_000));
      expect(await storage.store.get(storageKey)).not.toBeNull();
      expect((await sweepAt(new Date(Date.now() + 3_600_000))).removed).toBeGreaterThan(0);
      expect(await storage.store.get(storageKey)).toBeNull();
      expect((await intentRow()).status).toBe('expired');
    });

    it('carries on past a file it cannot remove, and leaves one that is being finished', async () => {
      const claim = (await as(asha, (s) => createClaim(s, { purpose: 'Demo stuck' }))).id;
      const left: { id: string; key: string }[] = [];
      for (const n of [51, 52, 53]) {
        const file = sample('meal', n);
        const { ticket } = await as(asha, (s) =>
          requestBillPhoto(
            s,
            claim,
            { fileName: 'bill.png', mediaType: 'image/png', sizeBytes: file.length },
            deps(),
          ),
        );
        const [row] = await db()
          .select()
          .from(documentUploadIntents)
          .where(eq(documentUploadIntents.id, ticket.intentId));
        await storage.store.put(row!.storageKey, file, { contentType: 'image/png' });
        left.push({ id: ticket.intentId, key: row!.storageKey });
      }
      const [stuck, held, free] = left as [(typeof left)[0], (typeof left)[0], (typeof left)[0]];
      const store = Object.assign(Object.create(storage.store) as typeof storage.store, {
        delete: async (key: string) => {
          if (key === stuck.key) throw new TypeError('the store would not');
          await storage.store.delete(key);
        },
      });
      const later = new Date(Date.now() + 3_600_000);
      let release!: () => void;
      const holding = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const taken = new Promise<void>((resolve) => (locked = resolve));
      // As an upload being finished holds its row.
      const finishing = db().transaction(async (tx) => {
        await tx
          .select()
          .from(documentUploadIntents)
          .where(eq(documentUploadIntents.id, held.id))
          .for('update');
        locked();
        await holding;
      });
      await taken;
      const swept = await sweepAbandonedBillUploads(db(), ['expenses.bill'], {
        now: () => later,
        store,
      });
      release();
      await finishing;
      expect(swept.failures).toContainEqual({ id: stuck.id, errorClass: 'TypeError' });
      expect(await storage.store.get(free.key)).toBeNull();
      expect(await storage.store.get(held.key)).not.toBeNull();
      expect(await storage.store.get(stuck.key)).not.toBeNull();
    });

    it('finds the same photo uploaded twice after its location was blanked', async () => {
      const claim = (await as(asha, (s) => createClaim(s, { purpose: 'Demo dinner' }))).id;
      const lines: string[] = [];
      for (const amountPaise of [50_000n, 51_000n]) {
        const photo = await upload(asha, claim, shared(), REFUSED, 'image/jpeg');
        const line = await as(asha, (s) =>
          addBill(
            s,
            claim,
            manual({ categoryCode: 'MEALS', amountPaise, captureId: photo.captureId }),
          ),
        );
        lines.push(line.id);
      }
      expect((await viewBill(asha, claim, lines[0]!)).duplicates).toEqual([]);
      expect((await viewBill(asha, claim, lines[1]!)).duplicates).toMatchObject([
        { match: 'file', claimId: claim },
      ]);

      // A draft, then a withdrawn claim, claims nothing: the same file elsewhere is not flagged.
      const again = async () => {
        const next = (await as(bala, (s) => createClaim(s, { purpose: 'Demo same file' }))).id;
        const photo = await upload(bala, next, shared(), REFUSED, 'image/jpeg');
        const line = await as(bala, (s) =>
          addBill(
            s,
            next,
            manual({ categoryCode: 'MEALS', amountPaise: 52_000n, captureId: photo.captureId }),
          ),
        );
        return (await viewBill(bala, next, line.id)).duplicates;
      };
      expect(await again()).toEqual([]);
      await as(asha, (s) => withdrawClaim(s, claim));
      expect(await again()).toEqual([]);
    });
  });
});
