import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, documentVersions } from '@solarhr/db';
import { withScope, type ScopedSession } from '../access/scope';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { createTestObjectStore, type TestObjectStore } from '../storage/testing';
import { removeGeneratedDocument } from './generated';
import { storeDocument, upsertDocumentType } from './service';

const gate = await databaseTestGate();
const OWNER = 'test.export';

describe.skipIf(!gate.available)('removing a generated document', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    await as('admin', (s) =>
      upsertDocumentType(s, {
        key: 'test_export',
        name: 'Test export',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024,
      }),
    );
  });
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  const as = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, await t.actor(key), work);
  const make = (source: 'generated' | 'upload') =>
    as('admin', (s) =>
      storeDocument(
        s,
        {
          typeKey: 'test_export',
          ownerEntityType: OWNER,
          ownerEntityId: t.userId('admin'),
          title: 'A file',
          fileName: 'a.pdf',
          mediaType: 'application/pdf',
          bytes: Buffer.from('%PDF-1.7\n'),
          source,
        },
        { store: storage.store },
      ),
    );
  const remove = (who: string, documentId: string, ownerEntityType = OWNER) =>
    as(who, (s) =>
      removeGeneratedDocument(
        s,
        { documentId, ownerEntityType, reason: 'Past its date' },
        { store: storage.store },
      ),
    );

  it('deletes the object, marks it purged and records it', async () => {
    const made = await make('generated');
    expect(await storage.store.head(made.version.storageKey)).not.toBeNull();
    await expect(remove('admin', made.document.id)).resolves.toEqual({ versions: 1 });
    expect(await storage.store.head(made.version.storageKey)).toBeNull();
    const [version] = await t.client.db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, made.version.id));
    expect(version!.purgedAt).not.toBeNull();
    const [entry] = await t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'document.purge'), eq(auditLog.entityId, made.document.id)));
    expect(entry?.metadata).toMatchObject({ generated: true, versions: 1 });
    // Asked again, there is nothing left to do.
    await expect(remove('admin', made.document.id)).resolves.toEqual({ versions: 0 });
  });

  it('refuses what a person uploaded, another owner’s record, and a reader without the right', async () => {
    const uploaded = await make('upload');
    await expect(remove('admin', uploaded.document.id)).rejects.toMatchObject({
      code: 'errors.documents.notGenerated',
    });
    expect(await storage.store.head(uploaded.version.storageKey)).not.toBeNull();
    const made = await make('generated');
    await expect(remove('admin', made.document.id, 'other.owner')).rejects.toMatchObject({
      code: 'errors.core.notFound',
    });
    await expect(remove('employee', made.document.id)).rejects.toThrow();
    expect(await storage.store.head(made.version.storageKey)).not.toBeNull();
  });
});
