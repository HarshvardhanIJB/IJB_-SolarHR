import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { documents, documentUploadIntents, roleAssignments, type Database } from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { createTestObjectStore, type TestObjectStore } from '../storage/testing';
import { withScope } from '../access/scope';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import { createSigningRequest } from '../esign/service';
import { queueRender } from '../templates/render-queue';
import {
  completeUpload,
  registerDocumentOwner,
  registerModuleCompletedOwner,
  requestOwnedUpload,
  requestUpload,
  storeDocument,
  storeOwnedDocument,
  documentPermissions,
  documentsResource,
  type DocumentDeps,
  type OwnerScope,
} from './index';
import { samplePdf } from './test-files';

const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('document owners: scope comes from the server', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let storage: TestObjectStore;
  let deps: DocumentDeps;
  const owners = new Map<string, OwnerScope>();
  const newOwner = (scope: OwnerScope) => {
    const id = randomUUID();
    owners.set(id, scope);
    return id;
  };
  let engineering: string;
  let sales: string;

  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, await t.actor(key), work);
  const base = {
    typeKey: 'education_certificate',
    title: 'Certificate',
    fileName: 'c.pdf',
    mediaType: 'application/pdf',
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    storage = await createTestObjectStore();
    deps = { store: storage.store, now: () => new Date('2026-11-19T06:00:00Z') };
    engineering = t.id('department:ENG');
    sales = t.id('department:SALES');
    registerDocumentOwner('test.case', async (s, id) => {
      const scope = owners.get(id);
      if (!scope) return null;
      const allowed = await s.allows(
        documentsResource,
        documentPermissions['documents.document.upload'],
        {
          orgId: s.actor.orgId,
          ...scope,
        },
      );
      return allowed ? scope : null;
    });
    // A department-scoped uploader (HR executive limited to Engineering).
    await db.insert(roleAssignments).values({
      orgId: t.orgId,
      userId: t.userId('interviewer'),
      roleId: t.id('role:hr_executive'),
      scopeType: 'department',
      scopeRef: engineering,
      effectiveFrom: '2024-04-01',
    });
  });
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  const scopeIn = (departmentId: string): OwnerScope => ({
    legalEntityId: t.id('entity:DHE'),
    departmentId,
    subjectUserId: t.userId('employee'),
  });

  it('refuses owner types nobody registered', async () => {
    const error = await errorOf(
      as('hradmin', async (s) =>
        storeOwnedDocument(
          s,
          {
            ...base,
            ownerEntityType: 'nobody.registered',
            ownerEntityId: randomUUID(),
            bytes: await samplePdf('x'),
          },
          deps,
        ),
      ),
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).code).toBe('errors.documents.unknownOwnerType');
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          requestOwnedUpload(
            s,
            {
              ...base,
              ownerEntityType: 'nobody.registered',
              ownerEntityId: randomUUID(),
              sizeBytes: 10,
            },
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
  });

  it('files documents under the owner’s scope and ignores anything the caller says about scope', async () => {
    const ownerId = newOwner(scopeIn(engineering));
    const stored = await as('interviewer', async (s) =>
      storeOwnedDocument(
        s,
        {
          ...base,
          ownerEntityType: 'test.case',
          ownerEntityId: ownerId,
          bytes: await samplePdf('in engineering'),
          // Not part of the type, but a caller can always pass more than the type says.
          ...({
            legalEntityId: t.id('entity:DHP'),
            departmentId: sales,
            subjectUserId: t.userId('manager'),
          } as object),
        },
        deps,
      ),
    );
    expect(stored.document).toMatchObject({
      legalEntityId: t.id('entity:DHE'),
      departmentId: engineering,
      subjectUserId: t.userId('employee'),
    });
  });

  it('refuses an owner out of the caller’s scope, or unknown, as "not found"', async () => {
    const salesOwner = newOwner(scopeIn(sales));
    for (const ownerEntityId of [salesOwner, randomUUID()]) {
      expect(
        await errorOf(
          as('interviewer', async (s) =>
            storeOwnedDocument(
              s,
              { ...base, ownerEntityType: 'test.case', ownerEntityId, bytes: await samplePdf('x') },
              deps,
            ),
          ),
        ),
      ).toBeInstanceOf(NotFoundError);
      expect(
        await errorOf(
          as('interviewer', async (s) =>
            requestOwnedUpload(
              s,
              { ...base, ownerEntityType: 'test.case', ownerEntityId, sizeBytes: 100 },
              deps,
            ),
          ),
        ),
      ).toBeInstanceOf(NotFoundError);
    }
    // The trusted path still checks the caller's scope even though it takes scope from its caller.
    expect(
      await errorOf(
        as('interviewer', async (s) =>
          storeDocument(
            s,
            {
              ...base,
              ownerEntityType: 'test.case',
              ownerEntityId: salesOwner,
              ...scopeIn(sales),
              bytes: await samplePdf('x'),
            } as never,
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('adds versions only to documents the caller can read, and never changes a document’s scope', async () => {
    const engOwner = newOwner(scopeIn(engineering));
    const salesOwner = newOwner(scopeIn(sales));
    const put = (ownerEntityId: string, scope: OwnerScope) =>
      as('hradmin', async (s) =>
        storeDocument(
          s,
          {
            ...base,
            ownerEntityType: 'test.case',
            ownerEntityId,
            ...scope,
            bytes: await samplePdf('first'),
            // A person's own file: these documents are meant to take versions from people.
            source: 'upload',
          },
          deps,
        ),
      );
    const engDoc = await put(engOwner, scopeIn(engineering));
    const salesDoc = await put(salesOwner, scopeIn(sales));

    // A document in another department cannot be read, so it cannot receive a version.
    for (const ownerEntityId of [salesOwner, engOwner]) {
      expect(
        await errorOf(
          as('interviewer', async (s) =>
            storeOwnedDocument(
              s,
              {
                ...base,
                documentId: salesDoc.document.id,
                ownerEntityType: 'test.case',
                ownerEntityId,
                bytes: await samplePdf('v2'),
              },
              deps,
            ),
          ),
        ),
      ).toBeInstanceOf(NotFoundError);
      expect(
        await errorOf(
          as('interviewer', async (s) =>
            requestOwnedUpload(
              s,
              {
                ...base,
                documentId: salesDoc.document.id,
                ownerEntityType: 'test.case',
                ownerEntityId,
                sizeBytes: 100,
              },
              deps,
            ),
          ),
        ),
      ).toBeInstanceOf(NotFoundError);
    }
    // Naming the wrong owner for a readable document is "not found" too.
    expect(
      await errorOf(
        as('interviewer', async (s) =>
          storeOwnedDocument(
            s,
            {
              ...base,
              documentId: engDoc.document.id,
              ownerEntityType: 'test.case',
              ownerEntityId: salesOwner,
              bytes: await samplePdf('v2'),
            },
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(NotFoundError);

    // A readable one gets its version; the scope stays what the document had.
    const v2 = await as('interviewer', async (s) =>
      storeOwnedDocument(
        s,
        {
          ...base,
          documentId: engDoc.document.id,
          ownerEntityType: 'test.case',
          ownerEntityId: engOwner,
          bytes: await samplePdf('v2'),
        },
        deps,
      ),
    );
    expect(v2.version.versionNo).toBe(2);

    // Even the trusted upload path cannot move a document: scope in the request is ignored for new versions.
    // One file, sized and stored: a second call is not the same bytes unless the helper is fixed.
    const v3 = await samplePdf('v3');
    const ticket = await as('interviewer', async (s) =>
      requestUpload(
        s,
        {
          ...base,
          documentId: engDoc.document.id,
          ownerEntityType: 'elsewhere.record',
          ownerEntityId: randomUUID(),
          legalEntityId: t.id('entity:DHP'),
          departmentId: sales,
          subjectUserId: t.userId('manager'),
          sizeBytes: v3.length,
        },
        deps,
      ),
    );
    const [intent] = await db
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    expect(intent).toMatchObject({
      ownerEntityType: 'test.case',
      ownerEntityId: engOwner,
      departmentId: engineering,
      legalEntityId: t.id('entity:DHE'),
    });
    await storage.store.put(intent!.storageKey, v3, {
      contentType: 'application/pdf',
    });
    expect(
      (await as('interviewer', async (s) => completeUpload(s, ticket.intentId, deps))).status,
    ).toBe('completed');
    const [after] = await db.select().from(documents).where(eq(documents.id, engDoc.document.id));
    expect(after).toMatchObject({
      departmentId: engineering,
      legalEntityId: t.id('entity:DHE'),
      subjectUserId: t.userId('employee'),
      ownerEntityId: engOwner,
    });
  });

  it('refuses signing requests and renders for documents or owners the caller cannot reach', async () => {
    const salesOwner = newOwner(scopeIn(sales));
    const salesDoc = await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          ...base,
          typeKey: 'offer_letter',
          ownerEntityType: 'test.case',
          ownerEntityId: salesOwner,
          ...scopeIn(sales),
          bytes: await samplePdf('sales offer'),
        },
        deps,
      ),
    );
    const request = {
      documentId: salesDoc.document.id,
      signers: [{ userId: t.userId('employee'), roleLabel: 'Employee' }],
      expiresAt: new Date('2026-12-30T00:00:00Z'),
    };
    // Cannot see the document: not found.
    expect(
      await errorOf(as('interviewer', async (s) => createSigningRequest(s, request, deps))),
    ).toBeInstanceOf(NotFoundError);
    // Can read it but not change it: refused (signing writes new versions).
    const actor = await t.actor('hradmin');
    const readOnly = {
      ...actor,
      grants: actor.grants.filter(
        (g) => g.permission !== 'documents.document.upload' && g.permission !== 'documents.*',
      ),
    };
    expect(
      await errorOf(withScope(db, readOnly, async (s) => createSigningRequest(s, request, deps))),
    ).toBeInstanceOf(AccessDeniedError);
    // Rendering for an owner out of scope, with no entity, or of an unregistered type.
    const letter = {
      templateKey: 'hr_letter',
      data: {
        recipientName: 'A',
        subjectLine: 'B',
        letterBody: 'C',
        signatoryName: 'D',
        signatoryTitle: 'E',
      },
    };
    expect(
      await errorOf(
        as('interviewer', async (s) =>
          queueRender(s, { ...letter, ownerEntityType: 'test.case', ownerEntityId: salesOwner }),
        ),
      ),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          queueRender(s, {
            ...letter,
            ownerEntityType: 'unregistered.kind',
            ownerEntityId: randomUUID(),
          }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
    const noEntity = newOwner({ legalEntityId: null, departmentId: null, subjectUserId: null });
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          queueRender(s, { ...letter, ownerEntityType: 'test.case', ownerEntityId: noEntity }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
  });

  it('lets only its own module finish an upload of a type it registered, and no other type changes', async () => {
    registerDocumentOwner('test.module_case', async (_s, id) => owners.get(id) ?? null);
    registerModuleCompletedOwner('test.module_case');
    const upload = async (ownerEntityType: string) => {
      const ticket = await as('hradmin', async (s) =>
        requestOwnedUpload(
          s,
          {
            ...base,
            ownerEntityType,
            ownerEntityId: newOwner(scopeIn(engineering)),
            sizeBytes: (await samplePdf('m')).length,
            expiresOn: null,
          },
          deps,
        ),
      );
      const [intent] = await db
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await storage.store.put(intent!.storageKey, await samplePdf('m'), {
        contentType: 'application/pdf',
      });
      return ticket.intentId;
    };
    const finish = (intentId: string, completing?: string) =>
      as('hradmin', (s) =>
        completeUpload(s, intentId, completing ? { ...deps, completing } : deps),
      );

    const guarded = await upload('test.module_case');
    for (const completing of [undefined, 'test.case']) {
      const error = await errorOf(finish(guarded, completing));
      expect(error).toBeInstanceOf(ConflictError);
      expect((error as ConflictError).code).toBe('errors.documents.moduleOnly');
    }
    // Refused, not rejected: the upload is still the module's to finish.
    expect(await finish(guarded, 'test.module_case')).toMatchObject({ status: 'completed' });
    // A type nobody registered is finished as before, with or without a name.
    expect(await finish(await upload('test.case'))).toMatchObject({ status: 'completed' });
    expect(await finish(await upload('test.case'), 'test.module_case')).toMatchObject({
      status: 'completed',
    });
  });
});
