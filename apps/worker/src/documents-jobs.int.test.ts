import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgBoss } from 'pg-boss';
import { eq } from '@solarhr/db/orm';
import { documentRenderRequests, documents, notifications } from '@solarhr/db';
import { withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { registerDocumentOwner, storeDocument } from '@solarhr/core/documents';
import { createChromiumPdfRenderer, type ChromiumPdfRenderer } from '@solarhr/core/pdf';
import { queueRender } from '@solarhr/core/templates';
import { setObjectStore } from '@solarhr/core/storage';
import { DOC_EXPIRY_QUEUE, DOC_RETENTION_QUEUE, PDF_RENDER_QUEUE, registerJobs } from './jobs';

const gate = await databaseTestGate();

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs = 45_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** The document, retention and PDF jobs through real pg-boss on a throwaway database. */
describe.skipIf(!gate.available)('document jobs (pg-boss, database)', () => {
  let t: SeededTestDatabase;
  let boss: PgBoss;
  let storage: TestObjectStore;
  let renderer: ChromiumPdfRenderer;
  const clock = new Date('2026-12-10T06:00:00Z');

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    registerDocumentOwner('people.employee', async () => ({
      legalEntityId: t.id('entity:DHE'),
      departmentId: null,
      subjectUserId: t.userId('employee'),
    }));
    storage = await createTestObjectStore();
    setObjectStore(storage.store);
    renderer = createChromiumPdfRenderer();
    boss = new PgBoss({ connectionString: t.url, max: 4 });
    boss.on('error', () => undefined);
    await boss.start();
    await registerJobs(boss, {
      db: t.client.db,
      now: () => clock,
      schedules: null,
      renderer,
    });
  });
  afterAll(async () => {
    setObjectStore(undefined);
    await boss?.stop({ graceful: false, close: true, timeout: 2_000 });
    await renderer?.close();
    await storage?.cleanup();
    await t?.drop();
  });

  it('sends expiry reminders and marks retention through the job queues', async () => {
    const hr = await t.actor('hradmin');
    const pdf = Buffer.from(
      '%PDF-1.4\n%invented test file\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF',
    );
    const stored = await withScope(t.client.db, hr, (s) =>
      storeDocument(
        s,
        {
          typeKey: 'professional_licence',
          ownerEntityType: 'people.employee',
          ownerEntityId: randomUUID(),
          subjectUserId: t.userId('employee'),
          legalEntityId: t.id('entity:DHE'),
          title: 'Licence for job test',
          fileName: 'l.pdf',
          mediaType: 'application/pdf',
          bytes: pdf,
          expiresOn: '2026-12-20', // 10 days away
        },
        { store: storage.store, now: () => clock },
      ),
    );
    await boss.send(DOC_EXPIRY_QUEUE, {});
    const note = await waitFor(async () => {
      const rows = await t.client.db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, t.userId('employee')));
      return rows.find((row) => row.eventKey === 'documents.document.expiring');
    });
    expect(note).toBeTruthy();

    await t.client.db
      .update(documents)
      .set({ retentionUntil: '2026-12-01' })
      .where(eq(documents.id, stored.document.id));
    await boss.send(DOC_RETENTION_QUEUE, {});
    await waitFor(async () => {
      const [row] = await t.client.db
        .select()
        .from(documents)
        .where(eq(documents.id, stored.document.id));
      return row?.status === 'purge_due' ? row : undefined;
    });
  });

  it('renders queued PDFs in the worker', async () => {
    const hrexec = await t.actor('hrexec');
    const { requestId } = await withScope(t.client.db, hrexec, (s) =>
      queueRender(
        s,
        {
          templateKey: 'hr_letter',
          ownerEntityType: 'people.employee',
          ownerEntityId: randomUUID(),
          issueDate: '2026-12-10',
          data: {
            recipientName: 'Sameer Demo-Patil',
            subjectLine: 'Letter from the job test',
            letterBody: 'Invented content.',
            signatoryName: 'Kavita Demo-Rao',
            signatoryTitle: 'HR Administrator',
          },
        },
        clock,
      ),
    );
    await boss.send(PDF_RENDER_QUEUE, {});
    const done = await waitFor(async () => {
      const [row] = await t.client.db
        .select()
        .from(documentRenderRequests)
        .where(eq(documentRenderRequests.id, requestId));
      return row?.status === 'done' || row?.status === 'failed' ? row : undefined;
    });
    expect(done.status).toBe('done');
    expect(done.resultDocumentId).toBeTruthy();
    expect(done.letterNumber).toMatch(/^HRL\/DHE\//);
  });
});
