import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TRPCError } from '@trpc/server';
import { withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { recordConsent, storeDocument } from '@solarhr/core/documents';
import { createMemoryObjectStore, setObjectStore } from '@solarhr/core/storage';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, orgs } from '@solarhr/db';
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
          as('employee').documents.types.upsert({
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
      const ticket = await hr.documents.upload.request({
        typeKey: 'identity_proof',
        ownerEntityType: 'people.employee',
        ownerEntityId: randomUUID(),
        subjectUserId: employee,
        legalEntityId: t.id('entity:DHE'),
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
            ownerEntityId: randomUUID(),
            subjectUserId: employee,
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
            legalEntityId: t.id('entity:DHE'),
            ownerEntityType: 'x.y',
            ownerEntityId: randomUUID(),
          }),
        ),
      ).toBe('NOT_FOUND');
      const queued = await as('hrexec').templates.render.request({
        templateKey: 'hr_letter',
        legalEntityId: t.id('entity:DHE'),
        ownerEntityType: 'people.employee',
        ownerEntityId: randomUUID(),
        subjectUserId: t.userId('employee'),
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
            legalEntityId: t.id('entity:DHE'),
            ownerEntityType: 'x.y',
            ownerEntityId: randomUUID(),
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
