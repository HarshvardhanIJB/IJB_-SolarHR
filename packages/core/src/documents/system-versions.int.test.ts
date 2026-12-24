import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import {
  documents,
  documentTypes,
  documentUploadIntents,
  documentVersions,
  type Database,
} from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { createTestObjectStore, type TestObjectStore } from '../storage/testing';
import { sha256Hex } from '../storage';
import { systemActor } from '../access/actor';
import { withScope } from '../access/scope';
import { ConflictError } from '../errors';
import { createSigningRequest, signDocument, verifySignedDocument } from '../esign/service';
import {
  completeUpload,
  readDocument,
  requestDownload,
  requestOwnedUpload,
  requestUpload,
  storeDocument,
  storeOwnedDocument,
  upsertDocumentType,
  type DocumentDeps,
} from './index';
import { samplePdf } from './test-files';

/*
 * A document the system made (a payslip, a letter, a signed copy) must never take a version from a
 * user, and whoever serves it serves the version the system made. A proof a person uploaded
 * (a certificate, a licence with a new expiry) still takes new versions from them.
 *
 * The consumer here is the system actor reading by document id, which is what the modules do
 * (`requestDownload(session, documentId)` / `readDocument(session, documentId)`).
 */

const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

class SystemMadeRejection extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

describe.skipIf(!gate.available)('documents made by the system take no versions from users', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let storage: TestObjectStore;
  let deps: DocumentDeps;
  const clock = new Date('2026-11-19T06:00:00Z');

  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, await t.actor(key), work);
  /** What a module does to serve a file it made: read by document id as itself. */
  const serve = async (documentId: string) =>
    withScope(
      db,
      systemActor(t.orgId),
      async (s) => (await readDocument(s, documentId, {}, deps)).bytes,
    );

  /** A document of a type nobody but the system reads (like a payslip), about the employee. */
  const makeBy = async (
    source: 'generated' | 'signed' | 'upload',
    text: string,
    documentId?: string,
    typeKey = 'test_system_file',
    expiresOn?: string,
  ) => {
    const bytes = await samplePdf(text);
    const stored = await withScope(db, systemActor(t.orgId), (s) =>
      storeDocument(
        s,
        {
          typeKey,
          documentId,
          expiresOn,
          ownerEntityType: 'test.system',
          ownerEntityId: ownerId,
          subjectUserId: t.userId('employee'),
          legalEntityId: t.id('entity:DHE'),
          title: 'System file',
          fileName: 'system.pdf',
          mediaType: 'application/pdf',
          bytes,
          source,
        },
        deps,
      ),
    );
    return { ...stored, bytes };
  };
  const ownerId = randomUUID();

  /** The whole upload an employee can drive through `documents.upload.request` and `.complete`. */
  const upload = (
    key: string,
    documentId: string,
    typeKey: string,
    bytes: Buffer,
    expiresOn?: string,
  ) =>
    as(key, async (s) => {
      const ticket = await requestOwnedUpload(
        s,
        {
          typeKey,
          documentId,
          ownerEntityType: 'test.system',
          ownerEntityId: ownerId,
          title: 'Mine',
          fileName: 'mine.pdf',
          mediaType: 'application/pdf',
          sizeBytes: bytes.length,
          expiresOn,
        },
        deps,
      );
      const [intent] = await s.tx
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await storage.store.put(intent!.storageKey, bytes, { contentType: 'application/pdf' });
      return completeUpload(s, ticket.intentId, deps);
    });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    storage = await createTestObjectStore();
    deps = { store: storage.store, now: () => clock };
    await withScope(db, systemActor(t.orgId), (s) =>
      upsertDocumentType(s, {
        key: 'test_system_file',
        name: 'System file',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 5_000_000,
        sensitive: true,
        // Held by nobody: only a module that adds it to its own session reads these files.
        readPermission: 'test.system.file_access',
      }),
    );
  });
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  it('keeps a generated file as the system made it when the person it is about uploads over it', async () => {
    const made = await makeBy('generated', 'the real payslip');
    const forged = await samplePdf('forged by the employee');

    const attempt = await errorOf(upload('employee', made.document.id, 'test_system_file', forged));

    // What the consumers serve, which is what matters first: never the employee's file.
    const served = await serve(made.document.id);
    expect(sha256Hex(served), 'the consumer serves the employee’s own file').not.toBe(
      sha256Hex(forged),
    );
    expect(sha256Hex(served)).toBe(sha256Hex(made.bytes));
    // The attempt itself is refused, with a reason a screen can show.
    expect(attempt).toBeInstanceOf(ConflictError);
    expect((attempt as ConflictError).code).toBe('errors.documents.systemMade');
  });

  it('treats a file a module stores with no source named as the system’s (closed by default)', async () => {
    const bytes = await samplePdf('stored with no source named');
    // What a module that has never heard of this rule does.
    const stored = await withScope(db, systemActor(t.orgId), (s) =>
      storeDocument(
        s,
        {
          typeKey: 'test_system_file',
          ownerEntityType: 'test.system',
          ownerEntityId: ownerId,
          subjectUserId: t.userId('employee'),
          legalEntityId: t.id('entity:DHE'),
          title: 'Module file',
          fileName: 'module.pdf',
          mediaType: 'application/pdf',
          bytes,
        },
        deps,
      ),
    );
    expect(stored.version.source).toBe('generated');
    const forged = await samplePdf('forged by the person it is about');
    const attempt = await errorOf(
      upload('employee', stored.document.id, 'test_system_file', forged),
    );
    expect(attempt).toMatchObject({ code: 'errors.documents.systemMade' });
    expect(sha256Hex(await serve(stored.document.id))).toBe(sha256Hex(bytes));
    // The person's own file has to be named as such, and then it takes their versions.
    const own = await makeBy('upload', 'named as the person’s own');
    expect(
      await upload(
        'employee',
        own.document.id,
        'test_system_file',
        await samplePdf('their new version'),
      ),
    ).toMatchObject({ status: 'completed' });
  });

  it('refuses the request itself, before any upload URL is issued', async () => {
    const made = await makeBy('generated', 'a letter');
    const error = await errorOf(
      as('employee', async (s) =>
        requestOwnedUpload(
          s,
          {
            typeKey: 'test_system_file',
            documentId: made.document.id,
            ownerEntityType: 'test.system',
            ownerEntityId: ownerId,
            title: 'Mine',
            fileName: 'mine.pdf',
            mediaType: 'application/pdf',
            sizeBytes: 1000,
          },
          deps,
        ),
      ),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).code).toBe('errors.documents.systemMade');
    // The trusted request path used by modules refuses too: it is the document that is closed.
    const trusted = await errorOf(
      as('hradmin', async (s) =>
        requestUpload(
          s,
          {
            typeKey: 'test_system_file',
            documentId: made.document.id,
            ownerEntityType: 'test.system',
            ownerEntityId: ownerId,
            title: 'Mine',
            fileName: 'mine.pdf',
            mediaType: 'application/pdf',
            sizeBytes: 1000,
          },
          deps,
        ),
      ),
    );
    expect((trusted as ConflictError).code).toBe('errors.documents.systemMade');
  });

  it('refuses at completion too, when the system added its version after the upload URL was issued', async () => {
    // A person's own proof; they ask for an upload URL; then the system signs it.
    const proof = await makeBy('upload', 'proof v1');
    const forged = await samplePdf('forged after the request');
    const ticket = await as('employee', async (s) =>
      requestOwnedUpload(
        s,
        {
          typeKey: 'test_system_file',
          documentId: proof.document.id,
          ownerEntityType: 'test.system',
          ownerEntityId: ownerId,
          title: 'Mine',
          fileName: 'mine.pdf',
          mediaType: 'application/pdf',
          sizeBytes: forged.length,
        },
        deps,
      ),
    );
    const signed = await makeBy('signed', 'proof v1, signed', proof.document.id);
    const [intent] = await db
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    await storage.store.put(intent!.storageKey, forged, { contentType: 'application/pdf' });
    const result = await as('employee', async (s) => completeUpload(s, ticket.intentId, deps));

    expect(result).toMatchObject({ status: 'rejected', code: 'errors.documents.systemMade' });
    expect(sha256Hex(await serve(proof.document.id))).toBe(sha256Hex(signed.bytes));
    // The forged object does not stay in storage.
    expect(await storage.store.get(intent!.storageKey)).toBeNull();
  });

  it('serves the system’s version even if a user’s version already sits above it (data from before)', async () => {
    const made = await makeBy('generated', 'the real register');
    const forged = await samplePdf('an old forged version');
    // What the old code allowed: a later version from a user, made current.
    const versionId = randomUUID();
    await db.insert(documentVersions).values({
      id: versionId,
      orgId: t.orgId,
      documentId: made.document.id,
      versionNo: 2,
      storageKey: `orgs/${t.orgId}/documents/${made.document.id}/${versionId}`,
      fileName: 'forged.pdf',
      mediaType: 'application/pdf',
      sizeBytes: forged.length,
      sha256: sha256Hex(forged),
      source: 'upload',
      createdBy: t.userId('employee'),
    });
    const [stored] = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, versionId));
    await storage.store.put(stored!.storageKey, forged, { contentType: 'application/pdf' });
    await db
      .update(documents)
      .set({ currentVersionId: versionId })
      .where(eq(documents.id, made.document.id));

    expect(sha256Hex(await serve(made.document.id))).toBe(sha256Hex(made.bytes));
    const link = await withScope(db, systemActor(t.orgId), (s) =>
      requestDownload(s, made.document.id, {}, deps),
    );
    expect(link.version.versionNo).toBe(1);
  });

  it('keeps a person’s own proof open to new versions, served as the latest', async () => {
    const proof = await makeBy('upload', 'licence v1');
    const renewed = await samplePdf('licence v2, renewed');
    const done = await upload('employee', proof.document.id, 'test_system_file', renewed);
    expect(done).toMatchObject({ status: 'completed' });
    expect(sha256Hex(await serve(proof.document.id))).toBe(sha256Hex(renewed));
    const versions = await db
      .select({ no: documentVersions.versionNo, source: documentVersions.source })
      .from(documentVersions)
      .where(and(eq(documentVersions.documentId, proof.document.id)))
      .orderBy(desc(documentVersions.versionNo));
    expect(versions).toEqual([
      { no: 2, source: 'upload' },
      { no: 1, source: 'upload' },
    ]);
  });

  it('keeps a certificate with an expiry open to a renewal with a new expiry', async () => {
    const licence = await makeBy(
      'upload',
      'licence v1',
      undefined,
      'professional_licence',
      '2026-12-01',
    );
    const renewed = await samplePdf('licence v2, renewed to 2028');
    const done = await upload(
      'employee',
      licence.document.id,
      'professional_licence',
      renewed,
      '2028-12-01',
    );
    expect(done).toMatchObject({ status: 'completed' });
    const [row] = await db.select().from(documents).where(eq(documents.id, licence.document.id));
    expect(row!.expiresOn).toBe('2028-12-01');
    expect(sha256Hex(await serve(licence.document.id))).toBe(sha256Hex(renewed));
  });

  // Every way a person, or an HR administrator, can reach a document's versions, against a
  // document the system made (generated) and one that was a person's own and then signed.
  describe.each([
    { name: 'a generated file', make: () => makeBy('generated', 'generated original') },
    {
      name: 'a person’s own upload that was then signed',
      make: async () => {
        const proof = await makeBy('upload', 'own upload', undefined, 'education_certificate');
        return makeBy('signed', 'own upload, signed', proof.document.id, 'education_certificate');
      },
    },
  ])('$name', ({ make }) => {
    describe.each(['employee', 'hradmin', 'hrexec'])('tried by %s', (who) => {
      it.each(['requestOwnedUpload', 'requestUpload', 'storeOwnedDocument', 'completeUpload'])(
        'through %s: refused, and the module’s own read still returns the system’s file',
        async (entry) => {
          const made = await make();
          const [typeRow] = await db
            .select({ key: documentTypes.key })
            .from(documentTypes)
            .where(eq(documentTypes.id, made.document.documentTypeId));
          const key = typeRow!.key;
          const forged = await samplePdf(`forged through ${entry} by ${who}`);
          const target = {
            typeKey: key,
            documentId: made.document.id,
            ownerEntityType: 'test.system',
            ownerEntityId: ownerId,
            title: 'Mine',
            fileName: 'mine.pdf',
            mediaType: 'application/pdf',
          };
          const attempt = await errorOf(
            as(who, async (s) => {
              if (entry === 'requestOwnedUpload')
                return requestOwnedUpload(s, { ...target, sizeBytes: forged.length }, deps);
              if (entry === 'requestUpload')
                return requestUpload(s, { ...target, sizeBytes: forged.length }, deps);
              if (entry === 'storeOwnedDocument')
                return storeOwnedDocument(s, { ...target, bytes: forged }, deps);
              // completeUpload: the URL was issued before the system's version existed.
              const fresh = await makeBy('upload', 'to be closed later', undefined, key);
              const ticket = await requestOwnedUpload(
                s,
                { ...target, documentId: fresh.document.id, sizeBytes: forged.length },
                deps,
              );
              await makeBy('generated', 'closed by the system', fresh.document.id, key);
              const [intent] = await s.tx
                .select()
                .from(documentUploadIntents)
                .where(eq(documentUploadIntents.id, ticket.intentId));
              await storage.store.put(intent!.storageKey, forged, {
                contentType: 'application/pdf',
              });
              const result = await completeUpload(s, ticket.intentId, deps);
              if (result.status === 'rejected') throw new SystemMadeRejection(result.code);
              return result;
            }),
          );
          expect(attempt, `${entry} by ${who} was not refused`).toBeDefined();
          const code = (attempt as { code?: string }).code;
          expect(code).toBe('errors.documents.systemMade');
          expect(sha256Hex(await serve(made.document.id))).toBe(sha256Hex(made.bytes));
        },
      );
    });
  });

  it('after a signature, nothing a person uploads later is served or signed against', async () => {
    // A document that started as the person's own upload, then signed.
    const own = await makeBy('upload', 'own upload', undefined, 'education_certificate');
    const request = await as('hradmin', async (s) =>
      createSigningRequest(
        s,
        {
          documentId: own.document.id,
          signers: [{ userId: t.userId('employee'), roleLabel: 'Employee' }],
          expiresAt: new Date('2026-12-30T00:00:00Z'),
        },
        deps,
      ),
    );
    const signed = await as('employee', async (s) =>
      signDocument(
        s,
        {
          requestId: request.id,
          method: 'typed',
          typedName: 'Sameer Demo-Patil',
          consentAccepted: true,
        },
        deps,
      ),
    );
    const signedBytes = await serve(own.document.id);
    // The person tries again after signing: refused.
    const forged = await samplePdf('uploaded after signing');
    expect(
      await errorOf(
        as('employee', async (s) =>
          requestOwnedUpload(
            s,
            {
              typeKey: 'education_certificate',
              documentId: own.document.id,
              ownerEntityType: 'test.system',
              ownerEntityId: ownerId,
              title: 'Mine',
              fileName: 'mine.pdf',
              mediaType: 'application/pdf',
              sizeBytes: forged.length,
            },
            deps,
          ),
        ),
      ),
    ).toMatchObject({ code: 'errors.documents.systemMade' });
    // And data from before the rule, a user version above the signed one, is neither served...
    const versionId = randomUUID();
    await db.insert(documentVersions).values({
      id: versionId,
      orgId: t.orgId,
      documentId: own.document.id,
      versionNo: 3,
      storageKey: `orgs/${t.orgId}/documents/${own.document.id}/${versionId}`,
      fileName: 'forged.pdf',
      mediaType: 'application/pdf',
      sizeBytes: forged.length,
      sha256: sha256Hex(forged),
      source: 'upload',
      createdBy: t.userId('employee'),
    });
    await db
      .update(documents)
      .set({ currentVersionId: versionId })
      .where(eq(documents.id, own.document.id));
    expect(sha256Hex(await serve(own.document.id))).toBe(sha256Hex(signedBytes));
    // ...nor taken as what a new signing request signs against, nor what verification checks.
    const next = await as('hradmin', async (s) =>
      createSigningRequest(
        s,
        {
          documentId: own.document.id,
          signers: [{ userId: t.userId('hradmin'), roleLabel: 'HR' }],
          expiresAt: new Date('2026-12-31T00:00:00Z'),
        },
        deps,
      ),
    );
    expect(next.baseVersionId).toBe(signed.versionId);
    const check = await as('hradmin', async (s) =>
      verifySignedDocument(s, { documentId: own.document.id }, deps),
    );
    expect(check.checks.filter((c) => !c.ok)).toEqual([]);
    expect(check.intact).toBe(true);
  });
});
