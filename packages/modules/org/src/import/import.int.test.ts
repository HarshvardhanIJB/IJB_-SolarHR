import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNotNull, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  auditLog,
  departments,
  employments,
  grades,
  importRuns,
  legalEntities,
  orgImportBatches,
  people,
  positions,
  positionVersions,
} from '@solarhr/db';
import { AccessDeniedError, approveRequest, rejectRequest, withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  annotatedHierarchy,
  applyFix,
  decideItems,
  getBatch,
  registerOrgModule,
  setMapping,
  submitBatch,
  uploadHierarchy,
  positionsAsOf,
  vacancies,
  type ImportMapping,
} from '../index';
import { buildFixtureWorkbook, FIXTURE } from '../testing';

registerOrgModule();
const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('hierarchy import (database)', () => {
  let t: SeededTestDatabase;
  let file: Buffer;
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, await t.actor(key), work);

  /** Upload, map remarks to the two demo entities, accept everything that needs a decision. */
  async function prepare(): Promise<string> {
    const uploaded = await as('hradmin', (s) =>
      uploadHierarchy(s, { fileName: 'hierarchy-sample.xlsx', bytes: file }),
    );
    expect(uploaded.status).toBe('created');
    const id = uploaded.batchId;
    const state = await as('hradmin', (s) => getBatch(s, id));
    const mapping: ImportMapping = {
      ...state.mapping,
      entities: { alpha: t.id('entity:DHE'), beta: t.id('entity:DHP') },
    };
    await as('hradmin', (s) => setMapping(s, id, mapping));
    const after = await as('hradmin', (s) => getBatch(s, id));
    const keys = after.plan.items
      .filter((item) => item.requiresDecision && item.status === 'open')
      .map((item) => item.key);
    await as('hradmin', (s) => decideItems(s, id, keys, 'accepted'));
    return id;
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    file = await buildFixtureWorkbook();
  });
  afterAll(() => t?.drop());

  it('is limited to people who may run imports', async () => {
    expect(
      await errorOf(as('manager', (s) => uploadHierarchy(s, { fileName: 'x.xlsx', bytes: file }))),
    ).toBeInstanceOf(AccessDeniedError);
    expect(
      await errorOf(as('hrexec', (s) => uploadHierarchy(s, { fileName: 'x.xlsx', bytes: file }))),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('shows the review list and blocks submission until every decision is made', async () => {
    const uploaded = await as('hradmin', (s) =>
      uploadHierarchy(s, { fileName: 'hierarchy-sample.xlsx', bytes: file }),
    );
    const state = await as('hradmin', (s) => getBatch(s, uploaded.batchId));
    expect(state.plan.stats.positions).toBe(FIXTURE.seats);
    expect(state.plan.stats.blocking).toBeGreaterThan(0);
    expect(await errorOf(as('hradmin', (s) => submitBatch(s, uploaded.batchId)))).toMatchObject({
      code: 'errors.org.import.openItems',
    });
    // The annotated workbook is available for download.
    const bytes = await as('hradmin', (s) => annotatedHierarchy(s, uploaded.batchId));
    expect(bytes.subarray(0, 2).toString()).toBe('PK');
    // Masked in the plan: no raw phone number reaches the client.
    expect(JSON.stringify(state.plan)).not.toContain('9000001003');
  });

  it('commits only after a second person approves, in one transaction, and flags inferred lines', async () => {
    const id = await prepare();
    // Change one proposed reporting line before submitting.
    const before = await as('hradmin', (s) => getBatch(s, id));
    const dipti = before.plan.positions.find((p) => p.title === 'Accounts Executive')!;
    const head = before.plan.positions.find((p) => p.title === 'Head - Finance')!;
    expect(dipti.reportsToInferred).toBe(true);
    await as('hradmin', (s) =>
      applyFix(s, id, { kind: 'reportsTo', row: dipti.rowNumber, value: head.rowNumber }),
    );
    const { approvalRequestId } = await as('hradmin', (s) => submitBatch(s, id));
    // Nothing is written before approval.
    const seatsBefore = (
      await t.client.db.select({ n: sql<number>`count(*)::int` }).from(positions)
    )[0]!.n;
    expect(seatsBefore).toBe(15);
    // The maker cannot approve; the second person does.
    expect(
      await errorOf(as('hradmin', (s) => approveRequest(s, approvalRequestId))),
    ).toBeInstanceOf(AccessDeniedError);
    const stillNothing = (
      await t.client.db.select({ n: sql<number>`count(*)::int` }).from(positions)
    )[0]!.n;
    expect(stillNothing).toBe(15);
    await as('admin', (s) => approveRequest(s, approvalRequestId));

    const seatsAfter = (
      await t.client.db.select({ n: sql<number>`count(*)::int` }).from(positions)
    )[0]!.n;
    expect(seatsAfter).toBe(15 + FIXTURE.seats);
    const imported = await as('hradmin', (s) => positionsAsOf(s));
    const fresh = imported.filter(
      (p) => !['POS-0001', 'POS-0002'].includes(p.code) && Number(p.code.slice(4)) > 15,
    );
    expect(fresh).toHaveLength(FIXTURE.seats);
    expect(fresh.filter((p) => p.vacant)).toHaveLength(FIXTURE.vacant);
    expect(fresh.filter((p) => p.filled)).toHaveLength(FIXTURE.filled);
    // Reporting lines: proposals stay flagged, the hand-set one does not.
    const byTitle = (title: string) => fresh.find((p) => p.title === title)!;
    expect(byTitle('Accounts Executive').reportsToInferred).toBe(false);
    expect(byTitle('Accounts Executive').reportsToPositionId).toBe(
      byTitle('Head - Finance').positionId,
    );
    expect(byTitle('Accounts Manager').reportsToInferred).toBe(true);
    // Masters created by the import.
    const [board] = await t.client.db
      .select()
      .from(departments)
      .where(eq(departments.name, 'Board'));
    expect(board).toBeTruthy();
    const [l10] = await t.client.db.select().from(grades).where(eq(grades.code, 'L10'));
    expect(l10!.rank).toBe(10);
    // The legal entity came from the mapped remark.
    expect(byTitle('Chief Executive Officer').legalEntityId).toBe(t.id('entity:DHE'));
    expect(byTitle('Store Manager').legalEntityId).toBe(t.id('entity:DHP'));
    // People and employments are separate rows; vacant seats have none.
    const imports = (
      await t.client.db
        .select({ n: sql<number>`count(*)::int` })
        .from(employments)
        .where(eq(employments.source, 'import'))
    )[0]!.n;
    expect(imports).toBe(FIXTURE.filled);
    const stored = await t.client.db.select().from(people).where(isNotNull(people.importRef));
    expect(stored.find((p) => p.fullName === 'Gauri Demo-Iyer')!.phone).toBeNull(); // short number accepted as "no phone"
    // Vacancies read from the tables.
    expect((await as('hradmin', (s) => vacancies(s))).length).toBe(3 + FIXTURE.vacant);
    // Audited: the batch lifecycle and every seat, with no personal data.
    const actions = new Set((await t.client.db.select().from(auditLog)).map((r) => r.action));
    for (const action of [
      'org.import.upload',
      'org.import.submit',
      'org.import.commit',
      'org.position.import',
      'approval.approve',
    ]) {
      expect(actions.has(action), action).toBe(true);
    }
    const everything = JSON.stringify(await t.client.db.select().from(auditLog), (_k, v) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    for (const secret of ['aarav@demo', 'Aarav', '9000001003', 'accounts@demo'])
      expect(everything).not.toContain(secret);
    const [run] = await t.client.db.select().from(importRuns);
    expect(run!.specKey).toBe('org.hierarchy');
  });

  it('does not duplicate when the same file is imported again', async () => {
    const before = (await t.client.db.select({ n: sql<number>`count(*)::int` }).from(positions))[0]!
      .n;
    const again = await as('hradmin', (s) =>
      uploadHierarchy(s, { fileName: 'copy-of-file.xlsx', bytes: file }),
    );
    expect(again.status).toBe('already_imported');
    const after = (await t.client.db.select({ n: sql<number>`count(*)::int` }).from(positions))[0]!
      .n;
    expect(after).toBe(before);
    const batches = (
      await t.client.db
        .select({ n: sql<number>`count(*)::int` })
        .from(orgImportBatches)
        .where(eq(orgImportBatches.status, 'committed'))
    )[0]!.n;
    expect(batches).toBe(1);
  });

  it('skips seats imported earlier when an edited copy of the file is imported', async () => {
    // Change one byte-level thing (a different file) with the same seats: nothing new to import.
    const edited = Buffer.from(await buildFixtureWorkbook());
    const marker = Buffer.concat([edited, Buffer.from([0])]); // different hash, still a valid zip tail
    const uploaded = await as('hradmin', (s) =>
      uploadHierarchy(s, { fileName: 'edited.xlsx', bytes: marker }),
    );
    const state = await as('hradmin', (s) => getBatch(s, uploaded.batchId));
    expect(state.plan.stats.existing).toBe(FIXTURE.seats);
    expect(await errorOf(as('hradmin', (s) => submitBatch(s, uploaded.batchId)))).toMatchObject({
      code: 'errors.org.import.nothingNew',
    });
  });
});

describe.skipIf(!gate.available)('hierarchy import: all or nothing', () => {
  let t: SeededTestDatabase;
  beforeAll(async () => {
    t = await createSeededTestDatabase();
  });
  afterAll(() => t?.drop());
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, await t.actor(key), work);

  it('rolls everything back, approval included, when the commit fails; a rejection leaves nothing', async () => {
    const file = await buildFixtureWorkbook();
    const uploaded = await as('hradmin', (s) =>
      uploadHierarchy(s, { fileName: 'f.xlsx', bytes: file }),
    );
    const id = uploaded.batchId;
    const state = await as('hradmin', (s) => getBatch(s, id));
    await as('hradmin', (s) =>
      setMapping(s, id, {
        ...state.mapping,
        entities: { alpha: t.id('entity:DHE'), beta: t.id('entity:DHP') },
      }),
    );
    const open = (await as('hradmin', (s) => getBatch(s, id))).plan.items
      .filter((i) => i.requiresDecision && i.status === 'open')
      .map((i) => i.key);
    await as('hradmin', (s) => decideItems(s, id, open, 'accepted'));
    const { approvalRequestId } = await as('hradmin', (s) => submitBatch(s, id));
    // Somebody creates the department "Board" meanwhile: the import's own create now collides.
    const board = (await as('hradmin', (s) => getBatch(s, id))).mapping.departments.board;
    expect(board).toHaveProperty('create');
    await t.client.db.insert(departments).values({
      orgId: t.orgId,
      code: (board as { create: { code: string } }).create.code,
      name: 'Another board',
    });
    const failure = await errorOf(as('admin', (s) => approveRequest(s, approvalRequestId)));
    expect(failure).toBeTruthy();
    const [request] = await t.client.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.id, approvalRequestId));
    expect(request!.status).toBe('pending');
    const n = (
      await t.client.db
        .select({ n: sql<number>`count(*)::int` })
        .from(positions)
        .where(isNotNull(positions.importRef))
    )[0]!.n;
    expect(n).toBe(0);
    const g = (
      await t.client.db
        .select({ g: sql<number>`count(*)::int` })
        .from(grades)
        .where(eq(grades.code, 'L10'))
    )[0]!.g;
    expect(g).toBe(0);
    expect(
      (await t.client.db.select().from(orgImportBatches).where(eq(orgImportBatches.id, id)))[0]!
        .status,
    ).toBe('submitted');
    // Rejected: nothing is imported and the batch is closed.
    await as('admin', (s) => rejectRequest(s, approvalRequestId, { comment: 'Not now' }));
    expect(
      (await t.client.db.select().from(orgImportBatches).where(eq(orgImportBatches.id, id)))[0]!
        .status,
    ).toBe('rejected');
    const m = (
      await t.client.db
        .select({ m: sql<number>`count(*)::int` })
        .from(positionVersions)
        .where(eq(positionVersions.changeReason, 'Hierarchy import'))
    )[0]!.m;
    expect(m).toBe(0);
    void and;
  });

  it('does not offer a closed entity: closed before submitting it is held for review, closed after submitting it is not committed', async () => {
    const seatsNow = async () =>
      (await t.client.db.select({ n: sql<number>`count(*)::int` }).from(positions))[0]!.n;
    const startSeats = await seatsNow();
    const bytes = await buildFixtureWorkbook();
    const prepareUpload = async (name: string) => {
      const uploaded = await as('hradmin', (s) => uploadHierarchy(s, { fileName: name, bytes }));
      const id = uploaded.batchId;
      const state = await as('hradmin', (s) => getBatch(s, id));
      await as('hradmin', (s) =>
        setMapping(s, id, {
          ...state.mapping,
          entities: { alpha: t.id('entity:DHE'), beta: t.id('entity:DHP') },
        }),
      );
      const open = (await as('hradmin', (s) => getBatch(s, id))).plan.items
        .filter((i) => i.requiresDecision && i.status === 'open')
        .map((i) => i.key);
      await as('hradmin', (s) => decideItems(s, id, open, 'accepted'));
      return id;
    };
    const close = (closedOn: string | null) =>
      t.client.db
        .update(legalEntities)
        .set({ closedOn })
        .where(eq(legalEntities.id, t.id('entity:DHP')));

    // Both entities open: nothing is in the way, so it can be submitted.
    const first = await prepareUpload('open.xlsx');
    expect((await as('hradmin', (s) => getBatch(s, first))).plan.stats.blocking).toBe(0);

    // Closed before submitting: the rows naming that entity are held for review.
    await close('2024-01-01');
    try {
      const held = await as('hradmin', (s) => getBatch(s, first));
      expect(held.plan.stats.blocking).toBeGreaterThan(0);
      expect(await errorOf(as('hradmin', (s) => submitBatch(s, first)))).toMatchObject({
        code: 'errors.org.import.openItems',
      });
    } finally {
      await close(null);
    }

    // Closed after submitting, before the approval: nothing is committed.
    const second = await prepareUpload('later.xlsx');
    const { approvalRequestId } = await as('hradmin', (s) => submitBatch(s, second));
    await close('2024-01-01');
    try {
      expect(await errorOf(as('admin', (s) => approveRequest(s, approvalRequestId)))).toMatchObject(
        {
          code: 'errors.org.import.openItems',
        },
      );
      expect(await seatsNow()).toBe(startSeats);
    } finally {
      await close(null);
    }
  });
});
