import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { documentUploadIntents, documents, leaveRequests } from '@solarhr/db';
import type { Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { resetSeams } from '@solarhr/module-attendance';
import {
  applyForLeave,
  completeLeaveUpload,
  leaveDocumentDownload,
  listLeaveDocuments,
  registerLeaveSeams,
  requestLeaveUpload,
  runAccrual,
} from './index';
import { addEmployeeLogin, grantRole, seedLeaveForTest } from './testing';
import { helpers, ist, pin } from './test-support';

/*
 * Supporting documents go through the documents module with the owner set on the server: a request
 * longer than the type allows needs one before approval; only the person who asked may add it; the
 * person, their manager and HR may read it; the scope columns come from the request, not the client.
 */

const gate = await databaseTestGate();
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

describe.skipIf(!gate.available)('leave supporting documents (database and storage)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let sameer: Actor;
  let farhan: Actor;
  let kavita: Actor;
  let stranger: Actor;
  let sameerId: string;
  let h: ReturnType<typeof helpers>;

  beforeAll(async () => {
    storage = await createTestObjectStore();
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
    h = helpers(t);
    sameer = await grantRole(t, 'employee', 'employee');
    farhan = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    kavita = await t.actor('hradmin');
    sameerId = t.id('person:POS-0005');
    stranger = await addEmployeeLogin(t, {
      name: 'Lakshmi Demo-Docs',
      personId: t.id('person:POS-0007'),
    });
    registerLeaveSeams();
    pin(() => ist('2026-11-06', '10:00'));
    await h.as(kavita, (s) =>
      runAccrual(s, { from: '2026-01-01', to: '2026-11-06' }, { now: ist('2026-11-06', '10:00') }),
    );
  }, 240_000);
  afterAll(async () => {
    pin(null);
    resetSeams();
    await storage?.cleanup();
    await t?.drop();
  });

  it('attaches a document to the request, scopes it from the request, and lets approval go ahead', async () => {
    const deps = { store: storage.store };
    const request = await h.as(sameer, async (s) =>
      applyForLeave(s, {
        leaveTypeId: await h.typeId('SL'),
        fromDate: '2026-12-02',
        toDate: '2026-12-04',
        startPortion: 'full',
        endPortion: 'full',
        reason: 'Long illness',
      }),
    );
    expect(request.documentRequired).toBe(true);
    await expect(h.approve(farhan, request.id, ist('2026-11-06', '11:00'))).rejects.toMatchObject({
      code: 'errors.leave.documentRequired',
    });

    // Someone else cannot add a document to it.
    await expect(
      h.as(stranger, (s) =>
        requestLeaveUpload(
          s,
          request.id,
          { title: 'Not mine', fileName: 'a.png', mediaType: 'image/png', sizeBytes: PNG.length },
          deps,
        ),
      ),
    ).rejects.toThrow();

    const ticket = await h.as(sameer, (s) =>
      requestLeaveUpload(
        s,
        request.id,
        {
          title: 'Medical certificate',
          fileName: 'certificate.png',
          mediaType: 'image/png',
          sizeBytes: PNG.length,
        },
        deps,
      ),
    );
    const [intent] = await t.client.db
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    await storage.store.put(intent!.storageKey, PNG, { contentType: 'image/png' });
    const done = await h.as(sameer, (s) =>
      completeLeaveUpload(s, request.id, ticket.intentId, deps),
    );

    const [saved] = await t.client.db
      .select()
      .from(documents)
      .where(eq(documents.id, done.documentId));
    const [row] = await t.client.db
      .select()
      .from(leaveRequests)
      .where(eq(leaveRequests.id, request.id));
    expect(saved).toMatchObject({
      ownerEntityType: 'leave.request',
      ownerEntityId: request.id,
      legalEntityId: row!.legalEntityId,
      departmentId: row!.departmentId,
    });

    // The person, their manager and HR read it; a person outside the line does not see the request at all.
    for (const actor of [sameer, farhan, kavita]) {
      expect(
        (await h.as(actor, (s) => listLeaveDocuments(s, request.id))).map((d) => d.title),
      ).toEqual(['Medical certificate']);
      const link = await h.as(actor, (s) =>
        leaveDocumentDownload(s, request.id, done.documentId, deps),
      );
      expect(link.url).toBeTruthy();
    }
    await expect(h.as(stranger, (s) => listLeaveDocuments(s, request.id))).rejects.toThrow();

    // With the document attached, the manager can approve.
    await h.approve(farhan, request.id, ist('2026-11-06', '12:00'));
    const [approved] = await t.client.db
      .select()
      .from(leaveRequests)
      .where(eq(leaveRequests.id, request.id));
    expect(approved!.status).toBe('approved');
    expect(sameerId).toBeTruthy();
  });
});
