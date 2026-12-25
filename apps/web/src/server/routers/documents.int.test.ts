import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TRPCError } from '@trpc/server';
import { withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  documentPermissions,
  documentsResource,
  recordConsent,
  registerDocumentOwner,
  storeDocument,
  type OwnerScope,
} from '@solarhr/core/documents';
import { createMemoryObjectStore, setObjectStore } from '@solarhr/core/storage';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, documentUploadIntents, orgs, roleAssignments } from '@solarhr/db';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

/** The four WP-04 routers over a real seeded database: permissions and the wiring of each procedure. */
describe.skipIf(!gate.available)(
  'documents, templates, signing and imports routers',
  { timeout: 30_000 },
  () => {
    let t: SeededTestDatabase;
    /** Owner records of the test module: id -> the scope the server derives for documents on it. */
    const ownerScopes = new Map<string, OwnerScope>();
    const ownerOf = (scope: OwnerScope) => {
      const ownerId = randomUUID();
      ownerScopes.set(ownerId, scope);
      return ownerId;
    };
    // Registered once, like a module would at import: the resolver also decides whether the
    // caller may attach documents to the owner (here: they must be allowed to upload in its scope).
    registerDocumentOwner('people.employee', async (s, ownerId) => {
      const scope = ownerScopes.get(ownerId);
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

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await t.client.db.update(orgs).set({ requireStaffMfa: false });
      setObjectStore(createMemoryObjectStore());
    }, 120_000);
    afterAll(async () => {
      setObjectStore(undefined);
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
          twoFactorEnabled: false,
        }),
      );
    const anonymous = () => createCaller(contextFor(null));
    const code = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (error) {
        return (error as TRPCError).code;
      }
      return 'OK';
    };
    const base64 = (buffer: Buffer) => buffer.toString('base64');

    it('requires sign-in on every procedure family', async () => {
      expect(await code(anonymous().documents.types.list())).toBe('UNAUTHORIZED');
      expect(await code(anonymous().templates.list())).toBe('UNAUTHORIZED');
      expect(await code(anonymous().signing.mine())).toBe('UNAUTHORIZED');
      expect(await code(anonymous().imports.specs())).toBe('UNAUTHORIZED');
    });

    it('documents: permission and scope decide, links are signed and audited', async () => {
      const hr = as('hradmin');
      expect((await hr.documents.types.list()).map((type) => type.key)).toContain('identity_proof');
      expect(
        await code(
          as('employee').company.documentTypes.propose({
            kind: 'create',
            key: 'x',
            name: 'X',
            allowedMediaTypes: ['application/pdf'],
            maxSizeBytes: 1000,
          }),
        ),
      ).toBe('FORBIDDEN');

      // Consent first, then the upload ticket for an identity proof.
      const employee = t.userId('employee');
      await withScope(t.client.db, await t.actor('employee'), (s) =>
        recordConsent(s, {
          subjectUserId: employee,
          typeKey: 'identity_proof',
          text: 'I agree to share my identity proof.',
        }),
      );
      const employeeOwner = ownerOf({
        legalEntityId: t.id('entity:DHE'),
        departmentId: null,
        subjectUserId: employee,
      });
      const ticket = await hr.documents.upload.request({
        typeKey: 'identity_proof',
        ownerEntityType: 'people.employee',
        ownerEntityId: employeeOwner,
        title: 'Identity proof',
        fileName: 'id.png',
        mediaType: 'image/png',
        sizeBytes: 70,
      });
      expect(ticket.url).toBeTruthy();
      expect(JSON.stringify(ticket)).not.toContain('storage');
      // Refused uploads never get a URL.
      expect(
        await code(
          hr.documents.upload.request({
            typeKey: 'identity_proof',
            ownerEntityType: 'people.employee',
            ownerEntityId: employeeOwner,
            title: 'x',
            fileName: 'x.html',
            mediaType: 'text/html',
            sizeBytes: 10,
          }),
        ),
      ).toBe('BAD_REQUEST');
      // Only the requester completes an intent; an unknown object is rejected, not stored.
      expect(
        await code(as('hrexec').documents.upload.complete({ intentId: ticket.intentId })),
      ).toBe('NOT_FOUND');
      expect(await code(hr.documents.upload.complete({ intentId: ticket.intentId }))).toBe(
        'BAD_REQUEST',
      );

      // A stored sensitive document: owner and HR can link to it, payroll cannot; links are audited.
      const stored = await withScope(t.client.db, await t.actor('hradmin'), (s) =>
        storeDocument(s, {
          typeKey: 'identity_proof',
          ownerEntityType: 'people.employee',
          ownerEntityId: randomUUID(),
          subjectUserId: employee,
          legalEntityId: t.id('entity:DHE'),
          title: 'Identity proof',
          fileName: 'id.png',
          mediaType: 'image/png',
          bytes: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
            'base64',
          ),
        }),
      );
      const link = await hr.documents.downloadUrl({ id: stored.document.id });
      expect(link.url).toMatch(/^memory:/);
      expect(
        (await as('employee').documents.downloadUrl({ id: stored.document.id })).fileName,
      ).toBe('id.png');
      expect(await code(as('payroll').documents.downloadUrl({ id: stored.document.id }))).toBe(
        'FORBIDDEN',
      );
      expect(await code(as('manager').documents.downloadUrl({ id: stored.document.id }))).toBe(
        'NOT_FOUND',
      );
      expect(await code(as('candidate').documents.get({ id: stored.document.id }))).toBe(
        'NOT_FOUND',
      );
      const downloads = await t.client.db
        .select()
        .from(auditLog)
        .where(
          and(eq(auditLog.entityId, stored.document.id), eq(auditLog.action, 'document.download')),
        );
      expect(downloads).toHaveLength(2);
    });

    it('templates: reading needs the permission; rendering is queued, not done in the request', async () => {
      const letterOwner = ownerOf({
        legalEntityId: t.id('entity:DHE'),
        departmentId: null,
        subjectUserId: t.userId('employee'),
      });
      expect(await code(as('employee').templates.list())).toBe('FORBIDDEN');
      const list = await as('hrexec').templates.list();
      expect(list.map((template) => template.key).sort()).toEqual(['hr_letter', 'offer_letter']);
      expect(
        list.find((template) => template.key === 'offer_letter')!.publishedVersionNo,
      ).toBeNull();
      // The offer letter is a draft until approved.
      expect(
        await code(
          as('hrexec').templates.render.request({
            templateKey: 'offer_letter',
            data: {},
            ownerEntityType: 'people.employee',
            ownerEntityId: letterOwner,
          }),
        ),
      ).toBe('NOT_FOUND');
      const queued = await as('hrexec').templates.render.request({
        templateKey: 'hr_letter',
        ownerEntityType: 'people.employee',
        ownerEntityId: letterOwner,
        data: {
          recipientName: 'Sameer Demo-Patil',
          subjectLine: 'Hello',
          letterBody: 'Body',
          signatoryName: 'A',
          signatoryTitle: 'B',
        },
      });
      expect(
        (await as('hrexec').templates.render.status({ requestId: queued.requestId })).status,
      ).toBe('queued');
      expect(
        await code(as('hradmin').templates.render.status({ requestId: queued.requestId })),
      ).toBe('NOT_FOUND');
      // Extra data is refused before anything is queued.
      expect(
        await code(
          as('hrexec').templates.render.request({
            templateKey: 'hr_letter',
            ownerEntityType: 'people.employee',
            ownerEntityId: letterOwner,
            data: {
              recipientName: 'A',
              subjectLine: 'B',
              letterBody: 'C',
              signatoryName: 'D',
              signatoryTitle: 'E',
              ghost: 'x',
            },
          }),
        ),
      ).toBe('BAD_REQUEST');
    });

    it('signing: the signer is the signed-in user, and consent is required', async () => {
      expect(
        await code(
          as('employee').signing.sign({
            requestId: randomUUID(),
            method: 'typed',
            typedName: 'Sameer',
            consentAccepted: false as true,
          }),
        ),
      ).toBe('BAD_REQUEST');
      expect(
        await code(
          as('employee').signing.sign({
            requestId: randomUUID(),
            method: 'typed',
            typedName: 'Sameer',
            consentAccepted: true,
          }),
        ),
      ).toBe('NOT_FOUND');
      expect(await as('employee').signing.mine()).toEqual([]);
      expect(
        await code(
          as('employee').signing.create({
            documentId: randomUUID(),
            signers: [{ userId: t.userId('manager'), roleLabel: 'Manager' }],
            expiresAt: new Date(Date.now() + 86_400_000),
          }),
        ),
      ).toBe('FORBIDDEN');
    });

    it('uploads take their scope from the registered owner, never from the client', async () => {
      const engineering = t.id('department:ENG');
      const sales = t.id('department:SALES');
      const employee = t.userId('employee');
      // A department-scoped uploader: the HR executive role, limited to Engineering.
      await t.client.db.insert(roleAssignments).values({
        orgId: t.orgId,
        userId: t.userId('interviewer'),
        roleId: t.id('role:hr_executive'),
        scopeType: 'department',
        scopeRef: engineering,
        effectiveFrom: '2024-04-01',
      });
      const inEngineering = ownerOf({
        legalEntityId: t.id('entity:DHE'),
        departmentId: engineering,
        subjectUserId: employee,
      });
      const inSales = ownerOf({
        legalEntityId: t.id('entity:DHE'),
        departmentId: sales,
        subjectUserId: employee,
      });
      const api = as('interviewer');
      const base = {
        typeKey: 'education_certificate',
        title: 'Certificate',
        fileName: 'c.pdf',
        mediaType: 'application/pdf',
        sizeBytes: 100,
      };

      // In their own department it works, and what the client claims about scope is ignored.
      const ticket = await api.documents.upload.request({
        ...base,
        ownerEntityType: 'people.employee',
        ownerEntityId: inEngineering,
        legalEntityId: t.id('entity:DHP'),
        departmentId: sales,
        subjectUserId: t.userId('manager'),
      } as never);
      const [intent] = await t.client.db
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      expect(intent).toMatchObject({
        legalEntityId: t.id('entity:DHE'),
        departmentId: engineering,
        subjectUserId: employee,
      });

      // Another department's owner, an unknown owner and an unregistered owner type are refused.
      expect(
        await code(
          api.documents.upload.request({
            ...base,
            ownerEntityType: 'people.employee',
            ownerEntityId: inSales,
          }),
        ),
      ).toBe('NOT_FOUND');
      expect(
        await code(
          api.documents.upload.request({
            ...base,
            ownerEntityType: 'people.employee',
            ownerEntityId: randomUUID(),
          }),
        ),
      ).toBe('NOT_FOUND');
      expect(
        await code(
          api.documents.upload.request({
            ...base,
            ownerEntityType: 'nobody.registered',
            ownerEntityId: inEngineering,
          }),
        ),
      ).toBe('BAD_REQUEST');

      // New versions: of a document they can read the scope stays the document's; of one they
      // cannot read, or under a different owner than the document's, it is "not found".
      const hrAdmin = await t.actor('hradmin');
      const makeDocument = (departmentId: string, ownerId: string) =>
        withScope(t.client.db, hrAdmin, (s) =>
          storeDocument(s, {
            typeKey: 'education_certificate',
            ownerEntityType: 'people.employee',
            ownerEntityId: ownerId,
            subjectUserId: employee,
            legalEntityId: t.id('entity:DHE'),
            departmentId,
            title: 'Existing',
            fileName: 'e.pdf',
            mediaType: 'application/pdf',
            bytes: Buffer.from('%PDF-1.4\n%invented\n'),
            // A person's own file: these documents are meant to take versions from people.
            source: 'upload',
          }),
        );
      const engDoc = await makeDocument(engineering, inEngineering);
      const salesDoc = await makeDocument(sales, inSales);
      const version = await api.documents.upload.request({
        ...base,
        documentId: engDoc.document.id,
        ownerEntityType: 'people.employee',
        ownerEntityId: inEngineering,
      });
      const [versionIntent] = await t.client.db
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, version.intentId));
      expect(versionIntent).toMatchObject({
        departmentId: engineering,
        legalEntityId: t.id('entity:DHE'),
      });
      for (const attempt of [
        { documentId: salesDoc.document.id, ownerEntityId: inSales },
        { documentId: salesDoc.document.id, ownerEntityId: inEngineering },
        {
          documentId: engDoc.document.id,
          ownerEntityId: ownerOf({
            legalEntityId: null,
            departmentId: engineering,
            subjectUserId: employee,
          }),
        },
      ]) {
        expect(
          await code(
            api.documents.upload.request({
              ...base,
              ownerEntityType: 'people.employee',
              ...attempt,
            }),
          ),
        ).toBe('NOT_FOUND');
      }

      // Consent follows the owner as well: the subject comes from the owner record.
      const consent = { typeKey: 'identity_proof', text: 'I agree to share my identity proof.' };
      expect(
        (
          await api.documents.consent.record({
            ...consent,
            ownerEntityType: 'people.employee',
            ownerEntityId: inEngineering,
          })
        ).textVersion,
      ).toBe('v1');
      expect(
        await code(
          api.documents.consent.record({
            ...consent,
            ownerEntityType: 'people.employee',
            ownerEntityId: inSales,
          }),
        ),
      ).toBe('NOT_FOUND');
      // An owner that is not about a person has no one to record consent for.
      expect(
        await code(
          as('hradmin').documents.consent.record({
            ...consent,
            ownerEntityType: 'people.employee',
            ownerEntityId: ownerOf({
              legalEntityId: null,
              departmentId: null,
              subjectUserId: null,
            }),
          }),
        ),
      ).toBe('BAD_REQUEST');
    });

    it('imports: spec permissions apply; template, export, dry run and commit round-trip', async () => {
      expect(
        (await as('employee').imports.specs()).find((spec) => spec.key === 'core.departments'),
      ).toMatchObject({ canImport: false, canExport: true });
      expect(
        (await as('hradmin').imports.specs()).find((spec) => spec.key === 'core.departments'),
      ).toMatchObject({ canImport: true, canExport: true });
      expect(await code(as('employee').imports.template({ specKey: 'core.departments' }))).toBe(
        'FORBIDDEN',
      );
      expect(await code(as('hradmin').imports.template({ specKey: 'nope.nothing' }))).toBe(
        'NOT_FOUND',
      );

      const exported = await as('hradmin').imports.export({ specKey: 'core.departments' });
      expect(exported.rows).toBe(14);
      const dry = await as('hradmin').imports.dryRun({
        specKey: 'core.departments',
        fileName: 'd.xlsx',
        contentBase64: exported.contentBase64,
      });
      expect(dry).toMatchObject({ ok: true, rowCount: 14, annotatedBase64: null });
      const committed = await as('hradmin').imports.commit({
        specKey: 'core.departments',
        fileName: 'd.xlsx',
        contentBase64: exported.contentBase64,
      });
      expect(committed).toMatchObject({ status: 'committed', summary: { unchanged: 14 } });
      expect(
        await as('hradmin').imports.commit({
          specKey: 'core.departments',
          fileName: 'd.xlsx',
          contentBase64: exported.contentBase64,
        }),
      ).toMatchObject({ status: 'already_imported' });
      expect(
        await code(
          as('employee').imports.commit({
            specKey: 'core.departments',
            fileName: 'd.xlsx',
            contentBase64: exported.contentBase64,
          }),
        ),
      ).toBe('FORBIDDEN');
      const junk = await as('hradmin')
        .imports.dryRun({
          specKey: 'core.departments',
          fileName: 'j.xlsx',
          contentBase64: base64(Buffer.from('not a workbook')),
        })
        .catch((error: TRPCError) => error.code);
      expect(junk).toBe('BAD_REQUEST');
    });
  },
);
