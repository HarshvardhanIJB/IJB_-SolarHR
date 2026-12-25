import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, documentVersions } from '@solarhr/db';
import { withScope, type ScopedSession } from '../access/scope';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { createTestObjectStore, type TestObjectStore } from '../storage/testing';
import {
  closeRemovableFileOwners,
  registerRemovableFileOwner,
  removeGeneratedDocument,
} from './generated';
import { storeDocument, upsertDocumentType } from './service';

const gate = await databaseTestGate();
const OWNER = 'test.export';
registerRemovableFileOwner('test', OWNER);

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
  const make = (source: 'generated' | 'upload', ownerEntityType = OWNER) =>
    as('admin', (s) =>
      storeDocument(
        s,
        {
          typeKey: 'test_export',
          ownerEntityType,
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
  const remove = (who: string, documentId: string) =>
    as(who, (s) =>
      removeGeneratedDocument(s, { documentId, reason: 'Past its date' }, { store: storage.store }),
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

  it('refuses what a person uploaded, and a reader without the right', async () => {
    const uploaded = await make('upload');
    await expect(remove('admin', uploaded.document.id)).rejects.toMatchObject({
      code: 'errors.documents.notGenerated',
    });
    expect(await storage.store.head(uploaded.version.storageKey)).not.toBeNull();
    const made = await make('generated');
    await expect(remove('employee', made.document.id)).rejects.toThrow();
    expect(await storage.store.head(made.version.storageKey)).not.toBeNull();
  });

  it('refuses a record’s owner type, such as a payslip or an offer letter', async () => {
    // Owner types payroll and offers file under: generated, and never theirs to lose.
    for (const owner of ['payroll.payslip', 'offers.offer']) {
      const record = await make('generated', owner);
      await expect(remove('admin', record.document.id)).rejects.toMatchObject({
        code: 'errors.documents.notRemovable',
      });
      expect(await storage.store.head(record.version.storageKey)).not.toBeNull();
    }
  });

  // Last: registration stays closed for the rest of this file.
  it('takes only a module’s own owner types, and only at start-up', () => {
    expect(() => registerRemovableFileOwner('reports', 'payroll.payslip')).toThrow(/own/);
    expect(() => registerRemovableFileOwner('test', 'testing.export')).toThrow(/own/);
    closeRemovableFileOwners();
    expect(() => registerRemovableFileOwner('test', 'test.late')).toThrow(/start-up/);
    // The same one again, from a module loaded twice, is no new right.
    expect(() => registerRemovableFileOwner('test', OWNER)).not.toThrow();
  });
});
