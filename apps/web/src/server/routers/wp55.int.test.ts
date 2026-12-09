import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { seedAssetsForTest } from '@solarhr/module-assets/testing';
import { seedMovementsForTest } from '@solarhr/module-movements/testing';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

/* Who may call what on the assets, movements and record-change routes (WP-55). */

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2030-01-15';
const SIGNATURE = {
  method: 'typed' as const,
  typedName: 'Nobody Demo',
  consentAccepted: true as const,
};
const FILE = { fileName: 'a.png', mediaType: 'image/png', sizeBytes: 10 };
const ASSET = { typeId: ID, tag: 'T-1', name: 'A thing' };

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'assets.mine.get': (c) => c.assets.mine.get(),
  'assets.mine.sign': (c) => c.assets.mine.sign({ handoverId: ID, signature: SIGNATURE }),
  'assets.mine.report': (c) =>
    c.assets.mine.report({
      holdingId: ID,
      kind: 'lost',
      occurredOn: '2026-01-01',
      description: 'Gone missing',
    }),
  'assets.mine.photoRequest': (c) => c.assets.mine.photoRequest({ reportId: ID, ...FILE }),
  'assets.mine.photoComplete': (c) => c.assets.mine.photoComplete({ reportId: ID, intentId: ID }),
  'assets.options': (c) => c.assets.options(),
  'assets.register.list': (c) => c.assets.register.list(),
  'assets.register.get': (c) => c.assets.register.get({ assetId: ID }),
  'assets.register.create': (c) => c.assets.register.create(ASSET),
  'assets.register.update': (c) => c.assets.register.update({ assetId: ID, values: ASSET }),
  'assets.register.repair': (c) => c.assets.register.repair({ assetId: ID, underRepair: true }),
  'assets.register.writeOff': (c) =>
    c.assets.register.writeOff({ assetId: ID, toStatus: 'lost', reason: 'Not found anywhere' }),
  'assets.register.writeOffAsset': (c) => c.assets.register.writeOffAsset({ writeOffId: ID }),
  'assets.register.export': (c) => c.assets.register.export(),
  'assets.register.documents': (c) => c.assets.register.documents({ assetId: ID }),
  'assets.register.uploadRequest': (c) =>
    c.assets.register.uploadRequest({ assetId: ID, typeKey: 'asset_photo', title: 'x', ...FILE }),
  'assets.register.uploadComplete': (c) =>
    c.assets.register.uploadComplete({ assetId: ID, intentId: ID }),
  'assets.register.writeOffPreview': (c) => c.assets.register.writeOffPreview({ assetId: ID }),
  'assets.register.download': (c) => c.assets.register.download({ assetId: ID, documentId: ID }),
  'assets.types.list': (c) => c.assets.types.list(),
  'assets.types.save': (c) =>
    c.assets.types.save({ code: 'NEW_ONE', name: 'New one', family: 'equipment' }),
  'assets.kits.list': (c) => c.assets.kits.list(),
  'assets.kits.save': (c) => c.assets.kits.save({ name: 'A kit', items: [{ typeId: ID }] }),
  'assets.handover.list': (c) => c.assets.handover.list(),
  'assets.handover.people': (c) => c.assets.handover.people({ q: 'a' }),
  'assets.handover.prepare': (c) => c.assets.handover.prepare({ personId: ID }),
  'assets.handover.issue': (c) =>
    c.assets.handover.issue({ personId: ID, items: [{ typeId: ID }] }),
  'assets.handover.askAgain': (c) => c.assets.handover.askAgain({ handoverId: ID }),
  'assets.handover.document': (c) => c.assets.handover.document({ handoverId: ID }),
  'assets.handover.returnItem': (c) => c.assets.handover.returnItem({ holdingId: ID }),
  'assets.reports.list': (c) => c.assets.reports.list(),
  'assets.reports.close': (c) => c.assets.reports.close({ reportId: ID, resolution: 'Replaced' }),
  'assets.reports.photos': (c) => c.assets.reports.photos({ reportId: ID }),
  'assets.reports.photo': (c) => c.assets.reports.photo({ reportId: ID, documentId: ID }),
  'assets.clearance.list': (c) => c.assets.clearance.list(),
  'assets.clearance.person': (c) => c.assets.clearance.person({ clearanceId: ID }),
  'assets.clearance.get': (c) => c.assets.clearance.get({ personId: ID }),
  'assets.clearance.outstanding': (c) => c.assets.clearance.outstanding({ personId: ID }),
  'assets.clearance.recoveries': (c) => c.assets.clearance.recoveries({ personId: ID }),
  'assets.clearance.open': (c) => c.assets.clearance.open({ personId: ID }),
  'assets.clearance.setDate': (c) =>
    c.assets.clearance.setDate({ clearanceId: ID, clearanceDate: DATE }),
  'assets.clearance.setLine': (c) =>
    c.assets.clearance.setLine({ lineId: ID, outcome: 'returned' }),
  'assets.clearance.submit': (c) => c.assets.clearance.submit({ clearanceId: ID }),
  'assets.clearance.cancel': (c) => c.assets.clearance.cancel({ clearanceId: ID }),
  'movements.list': (c) => c.movements.list(),
  'movements.get': (c) => c.movements.get({ movementId: ID }),
  'movements.mine': (c) => c.movements.mine(),
  'movements.people': (c) => c.movements.people({ q: 'a' }),
  'movements.options': (c) => c.movements.options({ personId: ID }),
  'movements.propose': (c) =>
    c.movements.propose({
      personId: ID,
      kind: 'transfer',
      effectiveOn: DATE,
      reason: 'A reason to move',
    }),
  'movements.resubmit': (c) => c.movements.resubmit({ movementId: ID }),
  'movements.cancel': (c) => c.movements.cancel({ movementId: ID, reason: 'Called off' }),
  'movements.letter': (c) => c.movements.letter({ movementId: ID }),
  'movements.sign': (c) => c.movements.sign({ movementId: ID, signature: SIGNATURE }),
  'movements.payRevisions.pending': (c) => c.movements.payRevisions.pending(),
  'movements.payRevisions.handled': (c) =>
    c.movements.payRevisions.handled({ markerId: ID, reference: 'REV-1' }),
  'records.changes.mine': (c) => c.records.changes.mine(),
  'records.changes.list': (c) => c.records.changes.list(),
  'records.changes.get': (c) => c.records.changes.get({ requestId: ID }),
  'records.changes.request': (c) =>
    c.records.changes.request({ section: 'details', values: { bloodGroup: 'O+' } }),
  'records.changes.withdraw': (c) => c.records.changes.withdraw({ requestId: ID }),
  'assets.clearance.approve': (c) => c.assets.clearance.approve({ clearanceId: ID }),
  'records.changes.resubmit': (c) => c.records.changes.resubmit({ requestId: ID }),
  'records.changes.uploadRequest': (c) =>
    c.records.changes.uploadRequest({ requestId: ID, title: 'x', ...FILE }),
  'records.changes.uploadComplete': (c) =>
    c.records.changes.uploadComplete({ requestId: ID, intentId: ID }),
  'records.changes.download': (c) => c.records.changes.download({ requestId: ID, documentId: ID }),
  'records.celebrations.list': (c) => c.records.celebrations.list(),
  'records.celebrations.preference': (c) => c.records.celebrations.preference(),
  'records.celebrations.setPreference': (c) =>
    c.records.celebrations.setPreference({ hideBirthday: false }),
};

/** About the caller's own record by design: no permission needed, and nothing of anyone else. */
const OWN = [
  'assets.mine.get',
  'movements.mine',
  'records.changes.mine',
  'records.changes.request',
  'records.celebrations.list',
  'records.celebrations.preference',
  'records.celebrations.setPreference',
];

describe.skipIf(!gate.available)('WP-55 router permissions (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    storage = await createTestObjectStore();
    await seedAssetsForTest(t);
    await seedPeopleRequests(t.client.db, t.orgId);
    await seedMovementsForTest(t);
  }, 180_000);
  afterAll(async () => {
    await storage?.cleanup();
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
    Object.keys(appRouter._def.procedures).filter((k) => /^(assets|movements|records)\./.test(k));

  it('has a case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers everywhere', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths())
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
  });

  it('refuses an employee everything except what is their own', async () => {
    const employee = as('employee');
    for (const path of paths()) {
      const result = await code(calls[path]!(employee));
      if (OWN.includes(path)) expect(result, path).toBe('OK');
      else expect(['FORBIDDEN', 'NOT_FOUND'], `${path}: ${result}`).toContain(result);
    }
  });

  it('gives a candidate login nothing of anyone', async () => {
    const candidate = as('candidate');
    for (const path of paths()) {
      const result = await code(calls[path]!(candidate));
      if (path === 'assets.mine.get' || path === 'movements.mine') expect(result, path).toBe('OK');
      else expect(['FORBIDDEN', 'NOT_FOUND'], `${path}: ${result}`).toContain(result);
    }
    expect((await candidate.assets.mine.get()).held).toEqual([]);
    expect(await candidate.movements.mine()).toEqual([]);
  });
});
