import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  auditLog,
  documentReminders,
  documentUploadIntents,
  documentVersions,
  notifications,
  type Database,
} from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { createTestObjectStore, type TestObjectStore } from '../storage/testing';
import { withScope } from '../access/scope';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import { sha256Hex } from '../storage';
import {
  completeUpload,
  confirmPurge,
  deleteDocument,
  getDocument,
  IntegrityError,
  listDocuments,
  listPurgeDue,
  readDocument,
  recordConsent,
  requestCorrection,
  requestDownload,
  requestUpload,
  resolveCorrection,
  runExpirySweep,
  runRetentionSweep,
  storeDocument,
  upsertDocumentType,
  type DocumentDeps,
} from './index';
import { samplePdf, TINY_PNG } from './test-files';

const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('document store (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let storage: TestObjectStore;
  let deps: DocumentDeps;
  let clock = new Date('2026-11-19T06:00:00Z');

  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, await t.actor(key), work);
  /** The same person without any documents permission (the seeded staff also hold the employee role). */
  const withoutDocumentPermissions = async <R>(
    key: string,
    work: Parameters<typeof withScope<R>>[2],
  ) => {
    const actor = await t.actor(key);
    return withScope(
      db,
      { ...actor, grants: actor.grants.filter((g) => !g.permission.startsWith('documents.')) },
      work,
    );
  };
  const owner = () => ({ ownerEntityType: 'people.employee', ownerEntityId: randomUUID() });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    storage = await createTestObjectStore();
    deps = { store: storage.store, now: () => clock };
  });
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  it('stores versions, reads them back with the hash verified, and never exposes keys', async () => {
    const employee = t.userId('employee');
    const first = await samplePdf('certificate v1');
    const second = await samplePdf('certificate v2');
    const stored = await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'education_certificate',
          ...owner(),
          subjectUserId: employee,
          legalEntityId: t.id('entity:DHE'),
          title: 'B.E. certificate',
          fileName: 'cert.pdf',
          mediaType: 'application/pdf',
          bytes: first,
        },
        deps,
      ),
    );
    expect(stored.version.versionNo).toBe(1);
    expect(stored.version.sha256).toBe(sha256Hex(first));

    const next = await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'education_certificate',
          documentId: stored.document.id,
          ownerEntityType: stored.document.ownerEntityType,
          ownerEntityId: stored.document.ownerEntityId,
          title: 'B.E. certificate',
          fileName: 'cert-v2.pdf',
          mediaType: 'application/pdf',
          bytes: second,
        },
        deps,
      ),
    );
    expect(next.version.versionNo).toBe(2);
    expect(next.document.currentVersionId).toBe(next.version.id);

    // Both versions stay readable: nothing was overwritten.
    const detail = await as('hradmin', async (s) => getDocument(s, stored.document.id));
    expect(detail.versions.map((v) => v.versionNo)).toEqual([2, 1]);
    expect(JSON.stringify(detail)).not.toContain('storageKey');
    expect(JSON.stringify(detail)).not.toContain('orgs/');
    const v1 = await as('hradmin', async (s) =>
      readDocument(s, stored.document.id, { versionId: stored.version.id }, deps),
    );
    expect(v1.bytes.equals(first)).toBe(true);
    const current = await as('hradmin', async (s) => readDocument(s, stored.document.id, {}, deps));
    expect(current.bytes.equals(second)).toBe(true);

    // The owner of the record reads their own document; a signed URL is all they get.
    const link = await as('employee', async (s) =>
      requestDownload(s, stored.document.id, {}, deps),
    );
    expect(link.url).toMatch(/^(https?|memory):/);
    expect(link.url).not.toContain('permanent');
    expect(link.expiresInSeconds).toBeLessThanOrEqual(300);

    // Content that no longer matches its recorded hash is refused.
    const [row] = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, stored.version.id));
    await storage.store.put(row!.storageKey, await samplePdf('tampered'), {
      contentType: 'application/pdf',
    });
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          readDocument(s, stored.document.id, { versionId: stored.version.id }, deps),
        ),
      ),
    ).toBeInstanceOf(IntegrityError);
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          requestDownload(s, stored.document.id, { versionId: stored.version.id }, deps),
        ),
      ),
    ).toBeInstanceOf(IntegrityError);
    await storage.store.put(row!.storageKey, first, { contentType: 'application/pdf' });
  });

  it('refuses users without permission or outside their scope', async () => {
    const stored = await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'education_certificate',
          ...owner(),
          subjectUserId: t.userId('employee'),
          legalEntityId: t.id('entity:DHP'),
          title: 'Other entity certificate',
          fileName: 'c.pdf',
          mediaType: 'application/pdf',
          bytes: await samplePdf('dhp'),
        },
        deps,
      ),
    );
    // No documents permission at all.
    expect(
      await errorOf(
        withoutDocumentPermissions('interviewer', async (s) =>
          requestDownload(s, stored.document.id, {}, deps),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    expect(
      await errorOf(
        withoutDocumentPermissions('manager', async (s) => getDocument(s, stored.document.id)),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    // With the employee role alone (self scope) the document is not theirs: it does not exist for them.
    expect(
      await errorOf(
        as('interviewer', async (s) => requestDownload(s, stored.document.id, {}, deps)),
      ),
    ).toBeInstanceOf(NotFoundError);
    // HR executive is scoped to DHE: a DHP document does not exist for them.
    expect(
      await errorOf(as('hrexec', async (s) => requestDownload(s, stored.document.id, {}, deps))),
    ).toBeInstanceOf(NotFoundError);
    expect(
      (
        await as('hrexec', async (s) => listDocuments(s, { subjectUserId: t.userId('employee') }))
      ).map((r) => r.document.id),
    ).not.toContain(stored.document.id);
    // An employee (self scope) cannot read someone else's document.
    const other = await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'education_certificate',
          ...owner(),
          subjectUserId: t.userId('manager'),
          legalEntityId: t.id('entity:DHE'),
          title: 'Manager certificate',
          fileName: 'c.pdf',
          mediaType: 'application/pdf',
          bytes: await samplePdf('manager'),
        },
        deps,
      ),
    );
    expect(
      await errorOf(as('employee', async (s) => requestDownload(s, other.document.id, {}, deps))),
    ).toBeInstanceOf(NotFoundError);
    // Nor can they upload for someone else.
    expect(
      await errorOf(
        as('employee', async (s) =>
          storeDocument(
            s,
            {
              typeKey: 'education_certificate',
              ...owner(),
              subjectUserId: t.userId('manager'),
              title: 'Forged',
              fileName: 'c.pdf',
              mediaType: 'application/pdf',
              bytes: await samplePdf('x'),
            },
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('audits every view and download of sensitive documents and refuses those without the permission', async () => {
    const employee = t.userId('employee');
    const ownerRef = owner();
    const text = 'Identity proof (invented)';
    // Consent-required type: refused without consent.
    const attempt = () =>
      as('hradmin', async (s) =>
        storeDocument(
          s,
          {
            typeKey: 'identity_proof',
            ...ownerRef,
            subjectUserId: employee,
            legalEntityId: t.id('entity:DHE'),
            title: 'Identity proof',
            fileName: 'id.png',
            mediaType: 'image/png',
            bytes: TINY_PNG,
          },
          deps,
        ),
      );
    const refused = await errorOf(attempt());
    expect(refused).toBeInstanceOf(ValidationError);
    expect((refused as ValidationError).code).toBe('errors.documents.consentRequired');

    // The person records consent themselves; recording for another person needs permission.
    await as('employee', async (s) =>
      recordConsent(
        s,
        {
          subjectUserId: employee,
          typeKey: 'identity_proof',
          text: 'I agree to share my identity proof for verification.',
        },
        deps,
      ),
    );
    expect(
      await errorOf(
        as('manager', async (s) =>
          recordConsent(
            s,
            {
              subjectUserId: employee,
              typeKey: 'identity_proof',
              text: 'I agree on their behalf.',
            },
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    const stored = await attempt();
    expect(text).toBeTruthy();

    // Not sensitive-capable: payroll can read documents in general but not this type.
    expect(
      await errorOf(as('payroll', async (s) => requestDownload(s, stored.document.id, {}, deps))),
    ).toBeInstanceOf(AccessDeniedError);
    // Lists skip it for them.
    expect(
      (await as('payroll', async (s) => listDocuments(s, { subjectUserId: employee }))).map(
        (r) => r.document.id,
      ),
    ).not.toContain(stored.document.id);

    const before = async (action: string) =>
      (
        await db
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.entityId, stored.document.id), eq(auditLog.action, action)))
      ).length;
    await as('hradmin', async (s) => getDocument(s, stored.document.id));
    await as('hradmin', async (s) => requestDownload(s, stored.document.id, {}, deps));
    await as('employee', async (s) => requestDownload(s, stored.document.id, {}, deps));
    await as('hradmin', async (s) => readDocument(s, stored.document.id, {}, deps));
    expect(await before('document.view')).toBe(1);
    expect(await before('document.download')).toBe(2);
    expect(await before('document.read')).toBe(1);
    const [download] = await db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.entityId, stored.document.id), eq(auditLog.action, 'document.download')),
      );
    expect(download!.actorUserId).toBeTruthy();
  });

  it('validates uploads on the server: type, size, content, and the two-step signed flow', async () => {
    const base = {
      typeKey: 'education_certificate',
      ...owner(),
      subjectUserId: t.userId('employee'),
      legalEntityId: t.id('entity:DHE'),
      title: 'Upload test',
      fileName: 'u.pdf',
    };
    const code = async (promise: Promise<unknown>) =>
      ((await errorOf(promise)) as ValidationError | undefined)?.code;
    expect(
      await code(
        as('hradmin', async (s) =>
          requestUpload(s, { ...base, mediaType: 'text/html', sizeBytes: 100 }, deps),
        ),
      ),
    ).toBe('errors.documents.mediaTypeNotAllowed');
    expect(
      await code(
        as('hradmin', async (s) =>
          requestUpload(
            s,
            { ...base, mediaType: 'application/pdf', sizeBytes: 50 * 1024 * 1024 },
            deps,
          ),
        ),
      ),
    ).toBe('errors.documents.tooLarge');
    // A client claiming PDF while sending a PNG is caught when the object is checked.
    const lying = await as('hradmin', async (s) =>
      requestUpload(s, { ...base, mediaType: 'application/pdf', sizeBytes: TINY_PNG.length }, deps),
    );
    const [lyingIntent] = await db
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, lying.intentId));
    await storage.store.put(lyingIntent!.storageKey, TINY_PNG, { contentType: 'application/pdf' });
    const rejected = await as('hradmin', async (s) => completeUpload(s, lying.intentId, deps));
    expect(rejected).toEqual({ status: 'rejected', code: 'errors.documents.contentMismatch' });
    expect(await storage.store.get(lyingIntent!.storageKey)).toBeNull();

    // The honest path.
    const pdf = await samplePdf('uploaded through a signed url');
    const ticket = await as('hradmin', async (s) =>
      requestUpload(s, { ...base, mediaType: 'application/pdf', sizeBytes: pdf.length }, deps),
    );
    expect(ticket.method).toBe('PUT');
    expect(ticket.headers['content-type']).toBe('application/pdf');
    const [intent] = await db
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    if (storage.kind === 's3') {
      const response = await fetch(ticket.url, {
        method: 'PUT',
        body: pdf,
        headers: ticket.headers,
      });
      expect(response.ok).toBe(true);
    } else {
      await storage.store.put(intent!.storageKey, pdf, { contentType: 'application/pdf' });
    }
    // Only the requester completes it.
    expect(
      await errorOf(as('hrexec', async (s) => completeUpload(s, ticket.intentId, deps))),
    ).toBeInstanceOf(NotFoundError);
    const done = await as('hradmin', async (s) => completeUpload(s, ticket.intentId, deps));
    expect(done.status).toBe('completed');
    if (done.status === 'completed') {
      expect(done.version.sha256).toBe(sha256Hex(pdf));
      expect(done.version.sizeBytes).toBe(pdf.length);
    }
    // And only once.
    expect(
      await errorOf(as('hradmin', async (s) => completeUpload(s, ticket.intentId, deps))),
    ).toBeInstanceOf(ConflictError);
  });

  it('rejects an upload whose stored bytes differ in length from the size declared, and deletes the object', async () => {
    const declared = await samplePdf('the file the client said it would send');
    const sent = await samplePdf('a different file, longer than the one that was declared');
    expect(sent.length).not.toBe(declared.length);
    const ticket = await as('hradmin', async (s) =>
      requestUpload(
        s,
        {
          typeKey: 'education_certificate',
          ...owner(),
          subjectUserId: t.userId('employee'),
          legalEntityId: t.id('entity:DHE'),
          title: 'Size test',
          fileName: 's.pdf',
          mediaType: 'application/pdf',
          sizeBytes: declared.length,
        },
        deps,
      ),
    );
    const [intent] = await db
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    // A valid PDF of the right type, but not the size that was declared (and signed, for a URL).
    await storage.store.put(intent!.storageKey, sent, { contentType: 'application/pdf' });
    const result = await as('hradmin', async (s) => completeUpload(s, ticket.intentId, deps));
    expect(result).toEqual({ status: 'rejected', code: 'errors.documents.sizeMismatch' });
    expect(await storage.store.get(intent!.storageKey)).toBeNull();
    const [closed] = await db
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    expect(closed).toMatchObject({
      status: 'rejected',
      rejectionCode: 'errors.documents.sizeMismatch',
    });
  });

  it('handles correction requests and soft deletion', async () => {
    const stored = await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'education_certificate',
          ...owner(),
          subjectUserId: t.userId('employee'),
          legalEntityId: t.id('entity:DHE'),
          title: 'Correction test',
          fileName: 'c.pdf',
          mediaType: 'application/pdf',
          bytes: await samplePdf('c'),
        },
        deps,
      ),
    );
    const flagged = await as('employee', async (s) =>
      requestCorrection(s, stored.document.id, 'The year of passing is wrong.'),
    );
    expect(flagged.correctionRequestedAt).toBeTruthy();
    expect(
      await errorOf(as('employee', async (s) => resolveCorrection(s, stored.document.id, 'done'))),
    ).toBeInstanceOf(AccessDeniedError);
    const resolved = await as('hradmin', async (s) =>
      resolveCorrection(s, stored.document.id, 'Replaced with the right file'),
    );
    expect(resolved.correctionRequestedAt).toBeNull();

    expect(
      await errorOf(
        as('employee', async (s) => deleteDocument(s, stored.document.id, 'no longer needed')),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    const deleted = await as('hradmin', async (s) =>
      deleteDocument(s, stored.document.id, 'uploaded by mistake'),
    );
    expect(deleted.status).toBe('deleted');
    expect(
      (
        await as('hradmin', async (s) => listDocuments(s, { subjectUserId: t.userId('employee') }))
      ).map((r) => r.document.id),
    ).not.toContain(stored.document.id);
  });

  it('notifies once per lead time and once on expiry, and is idempotent', async () => {
    clock = new Date('2026-11-19T06:00:00Z'); // 11:30 IST on 2026-11-19
    const employee = t.userId('employee');
    const stored = await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'professional_licence',
          ...owner(),
          subjectUserId: employee,
          legalEntityId: t.id('entity:DHE'),
          title: 'Crane operator licence',
          fileName: 'l.pdf',
          mediaType: 'application/pdf',
          bytes: await samplePdf('licence'),
          expiresOn: '2026-12-14', // 25 days away
        },
        deps,
      ),
    );
    // Required for types that expire.
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          storeDocument(
            s,
            {
              typeKey: 'professional_licence',
              ...owner(),
              title: 'x',
              fileName: 'l.pdf',
              mediaType: 'application/pdf',
              bytes: await samplePdf('x'),
            },
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(ValidationError);

    const mine = async () =>
      (await db.select().from(notifications).where(eq(notifications.userId, employee))).filter(
        (n) => n.eventKey.startsWith('documents.document.'),
      );
    const first = await runExpirySweep(db, { now: clock });
    expect(first).toMatchObject({ reminded: 1, expired: 0, errors: 0 });
    expect(await mine()).toHaveLength(1);
    // Same day again, and again: nothing more.
    expect(await runExpirySweep(db, { now: clock })).toMatchObject({ reminded: 0, expired: 0 });
    expect(await runExpirySweep(db, { now: new Date('2026-11-19T10:00:00Z') })).toMatchObject({
      reminded: 0,
    });
    expect(await mine()).toHaveLength(1);

    // Both the 60- and 30-day lead times were recorded; only the tighter one notified.
    const rows = await db
      .select()
      .from(documentReminders)
      .where(eq(documentReminders.documentId, stored.document.id));
    expect(rows.map((r) => r.leadDays).sort((a, b) => a - b)).toEqual([30, 60]);

    // Five days left: the 7-day lead time fires once.
    clock = new Date('2026-12-09T06:00:00Z');
    expect(await runExpirySweep(db, { now: clock })).toMatchObject({ reminded: 1 });
    expect(await runExpirySweep(db, { now: clock })).toMatchObject({ reminded: 0 });
    expect(await mine()).toHaveLength(2);

    // After the date: one "expired" notice.
    clock = new Date('2026-12-16T06:00:00Z');
    expect(await runExpirySweep(db, { now: clock })).toMatchObject({ reminded: 0, expired: 1 });
    expect(await runExpirySweep(db, { now: clock })).toMatchObject({ expired: 0 });
    const all = await mine();
    expect(all).toHaveLength(3);
    expect(all.map((n) => n.eventKey).sort()).toEqual([
      'documents.document.expired',
      'documents.document.expiring',
      'documents.document.expiring',
    ]);
    // The renewed document (new expiry) starts fresh.
    await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'professional_licence',
          documentId: stored.document.id,
          ownerEntityType: stored.document.ownerEntityType,
          ownerEntityId: stored.document.ownerEntityId,
          title: 'Crane operator licence',
          fileName: 'l2.pdf',
          mediaType: 'application/pdf',
          bytes: await samplePdf('licence 2'),
          expiresOn: '2027-12-31',
        },
        deps,
      ),
    );
    expect(await runExpirySweep(db, { now: clock })).toMatchObject({ reminded: 0, expired: 0 });
    clock = new Date('2026-11-19T06:00:00Z');
  });

  it('still sends the expiry reminder when the title looks sensitive', async () => {
    const employee = t.userId('employee');
    await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'professional_licence',
          ...owner(),
          subjectUserId: employee,
          legalEntityId: t.id('entity:DHE'),
          title: 'Licence 123456789012',
          fileName: 'l.pdf',
          mediaType: 'application/pdf',
          bytes: await samplePdf('licence'),
          expiresOn: '2026-12-01',
        },
        deps,
      ),
    );
    const before = (await db.select().from(notifications).where(eq(notifications.userId, employee)))
      .length;
    const result = await runExpirySweep(db, { now: new Date('2026-11-19T06:00:00Z') });
    expect(result.errors).toBe(0);
    expect(result.reminded).toBeGreaterThanOrEqual(1);
    const rows = await db.select().from(notifications).where(eq(notifications.userId, employee));
    expect(rows.length).toBeGreaterThan(before);
    const sent = rows.find((row) => row.body.includes('a document'));
    expect(sent?.body).toMatch(/^Professional licence "a document" expires on 2026-12-01/);
  });

  it('marks documents past retention and purges only after an explicit, audited confirmation', async () => {
    clock = new Date('2026-11-19T06:00:00Z');
    await as('admin', async (s) =>
      upsertDocumentType(s, {
        key: 'scratch_note',
        name: 'Scratch note',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1_000_000,
        retentionDays: 30,
      }),
    );
    const stored = await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'scratch_note',
          ...owner(),
          subjectUserId: t.userId('employee'),
          legalEntityId: t.id('entity:DHE'),
          title: 'Scratch',
          fileName: 's.pdf',
          mediaType: 'application/pdf',
          bytes: await samplePdf('s'),
        },
        deps,
      ),
    );
    expect(stored.document.retentionUntil).toBe('2026-12-19');
    expect(await runRetentionSweep(db, { now: new Date('2026-12-01T06:00:00Z') })).toEqual({
      marked: 0,
    });
    // Not due yet: purge is refused.
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          confirmPurge(s, { documentIds: [stored.document.id], reason: 'cleanup' }, deps),
        ),
      ),
    ).toBeInstanceOf(ConflictError);

    expect(await runRetentionSweep(db, { now: new Date('2026-12-20T06:00:00Z') })).toEqual({
      marked: 1,
    });
    expect(await runRetentionSweep(db, { now: new Date('2026-12-21T06:00:00Z') })).toEqual({
      marked: 0,
    });
    const due = await as('hradmin', async (s) => listPurgeDue(s));
    expect(due.map((d) => d.id)).toContain(stored.document.id);

    // Marking deleted nothing.
    const [version] = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, stored.document.id));
    expect(await storage.store.head(version!.storageKey)).not.toBeNull();
    // Without the permission, or without a reason: refused.
    expect(
      await errorOf(
        as('employee', async (s) =>
          confirmPurge(s, { documentIds: [stored.document.id], reason: 'please' }, deps),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          confirmPurge(s, { documentIds: [stored.document.id], reason: '' }, deps),
        ),
      ),
    ).toBeInstanceOf(ValidationError);

    expect(
      await as('hradmin', async (s) =>
        confirmPurge(
          s,
          { documentIds: [stored.document.id], reason: 'Retention period ended (policy)' },
          deps,
        ),
      ),
    ).toEqual({ purged: 1 });
    expect(await storage.store.head(version!.storageKey)).toBeNull();
    const [purged] = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, version!.id));
    expect(purged!.purgedAt).not.toBeNull();
    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, stored.document.id), eq(auditLog.action, 'document.purge')));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0]!.metadata)).toContain('Retention period ended');
    // Purged content cannot be read again, and versions cannot be rewritten or deleted.
    expect(
      await errorOf(as('hradmin', async (s) => readDocument(s, stored.document.id, {}, deps))),
    ).toBeInstanceOf(NotFoundError);
    await expect(
      db.update(documentVersions).set({ sha256: 'x' }).where(eq(documentVersions.id, version!.id)),
    ).rejects.toThrow();
    await expect(
      db.delete(documentVersions).where(eq(documentVersions.id, version!.id)),
    ).rejects.toThrow();
  });
});
