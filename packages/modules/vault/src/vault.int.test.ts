import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AccessDeniedError,
  approveRequest,
  searchRequests,
  ConflictError,
  NotFoundError,
  rejectRequest,
  ValidationError,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  confirmPurge,
  deleteDocument,
  MustBeKeptError,
  runRetentionSweep,
  storeDocument,
  upsertDocumentType,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { randomUUID } from 'node:crypto';
import { samplePdf } from '../../../core/src/documents/test-files';
import {
  createSigningRequest,
  readSignaturePolicy,
  signDocument,
  verifySignedDocument,
} from '@solarhr/core/esign';
import { sha256Hex } from '@solarhr/core/storage';
import { inspectPdf } from '@solarhr/core/testing/pdf';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { seedOffboardingForTest } from '@solarhr/module-offboarding/testing';
import { addStaffUser } from '@solarhr/module-people/testing';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  documents,
  documentVersions,
  legalHolds,
  employments,
  exitCases,
  people,
  rolePermissions,
  vaultExports,
} from '@solarhr/db';
import {
  casesOfPerson,
  downloadExport,
  fileEvidencePdf,
  fileSignatures,
  getPersonFile,
  getSignaturePolicy,
  getVaultOverview,
  listExports,
  listHolds,
  placeHold,
  proposeSignaturePolicy,
  requestExport,
  requestHoldRelease,
  runVaultSweep,
  saveChecklistItem,
} from './index';
import { seedVault } from './seed';

const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );
const DRAWN = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe.skipIf(!gate.available)('records vault (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let deps: DocumentDeps;

  const run = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    run(await t.actor(key), work);
  const approve = (key: string, id: string) =>
    as(key, (s) => approveRequest(s, id, { comment: null }));
  const personOf = async (key: string) => {
    const [row] = await t.client.db
      .select({ id: people.id })
      .from(people)
      .where(eq(people.userId, t.userId(key)));
    return row!.id;
  };
  /** An HR upload about one person; `from` in the past puts it past its retention. */
  const file = async (
    personId: string,
    options: { typeKey?: string; from?: string; expiresOn?: string; title?: string } = {},
  ) => {
    const bytes = await samplePdf(`Invented record ${personId} ${options.title ?? ''}`);
    return as('hradmin', (s) =>
      storeDocument(
        s,
        {
          typeKey: options.typeKey ?? 'education_certificate',
          ownerEntityType: 'people.person',
          ownerEntityId: personId,
          title: options.title ?? 'Invented certificate',
          fileName: 'record.pdf',
          mediaType: 'application/pdf',
          bytes,
          source: 'upload',
          ...(options.from ? { retentionFrom: options.from } : {}),
          ...(options.expiresOn ? { expiresOn: options.expiresOn } : {}),
        },
        deps,
      ),
    );
  };
  const statusOf = async (documentId: string) => {
    const [row] = await t.client.db
      .select({ status: documents.status })
      .from(documents)
      .where(eq(documents.id, documentId));
    return row!.status;
  };

  /** A row as if its parents existed: foreign keys off, in this throwaway database only. */
  const forced = async (text: string, params: unknown[]) => {
    const client = await t.client.pool.connect();
    try {
      await client.query('begin');
      await client.query(`set local session_replication_role = 'replica'`);
      await client.query(text, params);
      await client.query('commit');
    } finally {
      client.release();
    }
  };
  const indexOfExport = async (exportId: string) => {
    const [row] = await t.client.db
      .select()
      .from(vaultExports)
      .where(eq(vaultExports.id, exportId));
    const [version] = await t.client.db
      .select({ key: documentVersions.storageKey })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, row!.parts![0]!.documentId));
    const zip = await JSZip.loadAsync((await storage.store.get(version!.key))!);
    return JSON.parse(await zip.file('index.json')!.async('string')) as {
      files: { documentId: string; note: string | null; signatures: string[] }[];
      withheld: { title: string }[];
    };
  };
  const numberedType = () =>
    as('hradmin', (s) =>
      upsertDocumentType(s, {
        key: 'vault_test_numbers',
        name: 'Test record with numbers',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024 * 1024,
      }),
    );

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    deps = { store: storage.store };
    await seedVault(t.client.db, t.orgId);
    await seedOffboardingForTest(t);
  });
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  describe('legal hold', () => {
    it('refuses a purge, a delete and the sweep, in the services and in the database', async () => {
      const person = t.id('person:POS-0004');
      const swept = await file(person, { from: '2000-01-01', title: 'Held before the sweep' });
      const marked = await file(t.id('person:POS-0007'), {
        from: '2000-01-01',
        title: 'Marked, then held',
      });
      const { holdId } = await as('hradmin', (s) =>
        placeHold(s, { targetKind: 'person', targetId: person, reason: 'An open dispute' }),
      );
      await runRetentionSweep(t.client.db);
      expect(await statusOf(swept.document.id)).toBe('active');
      expect(await statusOf(marked.document.id)).toBe('purge_due');

      await as('hradmin', (s) =>
        placeHold(s, {
          targetKind: 'document',
          targetId: marked.document.id,
          reason: 'Asked for by counsel',
        }),
      );
      const purge = await errorOf(
        as('hradmin', (s) =>
          confirmPurge(s, { documentIds: [marked.document.id], reason: 'Retention over' }, deps),
        ),
      );
      expect(purge).toBeInstanceOf(MustBeKeptError);
      expect(await storage.store.head(marked.version.storageKey)).not.toBeNull();

      const removal = await errorOf(
        as('hradmin', (s) => deleteDocument(s, swept.document.id, 'No longer wanted')),
      );
      expect(removal).toBeInstanceOf(MustBeKeptError);

      // Behind every service: the owner connection itself cannot mark a held version purged.
      const forced = await errorOf(
        t.client.db
          .update(documentVersions)
          .set({ purgedAt: new Date() })
          .where(eq(documentVersions.id, swept.version.id)),
      );
      expect(String((forced as { cause?: Error }).cause?.message ?? forced)).toContain(
        'legal hold',
      );

      // A second user releases it; then the sweep takes the document up again.
      const { approvalRequestId } = await as('hradmin', (s) =>
        requestHoldRelease(s, { holdId, reason: 'The dispute was settled' }),
      );
      expect(await errorOf(approve('hradmin', approvalRequestId))).toBeDefined();
      await runRetentionSweep(t.client.db);
      expect(await statusOf(swept.document.id)).toBe('active');
      await approve('director', approvalRequestId);
      const [hold] = await t.client.db.select().from(legalHolds).where(eq(legalHolds.id, holdId));
      expect(hold!.releasedBy).toBe(t.userId('director'));
      await runRetentionSweep(t.client.db);
      expect(await statusOf(swept.document.id)).toBe('purge_due');
    });

    it('checks a whole purge batch before removing any file', async () => {
      const first = await file(t.id('person:POS-0012'), { from: '2000-01-01', title: 'Free' });
      const second = await file(t.id('person:POS-0012'), { from: '2000-01-01', title: 'Kept' });
      await runRetentionSweep(t.client.db);
      await as('hradmin', (s) =>
        placeHold(s, {
          targetKind: 'document',
          targetId: second.document.id,
          reason: 'Asked for by counsel',
        }),
      );
      const refused = await errorOf(
        as('hradmin', (s) =>
          confirmPurge(
            s,
            { documentIds: [first.document.id, second.document.id], reason: 'Retention over' },
            deps,
          ),
        ),
      );
      expect(refused).toBeInstanceOf(MustBeKeptError);
      expect((refused as MustBeKeptError).documentIds).toEqual([second.document.id]);
      expect(await storage.store.head(first.version.storageKey)).not.toBeNull();
    });

    it('keeps a document of a kind nobody mapped while any hold on a person stands', async () => {
      const made = await as('hradmin', async (s) =>
        storeDocument(
          s,
          {
            typeKey: 'education_certificate',
            ownerEntityType: 'test.unmapped',
            ownerEntityId: randomUUID(),
            title: 'Of nobody knows whom',
            fileName: 'unmapped.pdf',
            mediaType: 'application/pdf',
            bytes: await samplePdf('Unmapped'),
            source: 'upload',
          },
          deps,
        ),
      );
      await as('hradmin', (s) =>
        placeHold(s, {
          targetKind: 'person',
          targetId: t.id('person:POS-0012'),
          reason: 'Any matter about a person',
        }),
      );
      await t.client.db
        .update(documents)
        .set({ status: 'purge_due' })
        .where(eq(documents.id, made.document.id));
      const refused = await errorOf(
        as('hradmin', (s) =>
          confirmPurge(s, { documentIds: [made.document.id], reason: 'Retention over' }, deps),
        ),
      );
      expect((refused as MustBeKeptError).code).toBe('errors.documents.keptUnmapped');
    });

    it('offers only cases the caller could open, and keeps their parties out of a release', async () => {
      const person = t.id('person:POS-0011');
      const second = await addStaffUser(t, {
        name: 'Second Demo-Admin',
        role: 'hr_admin',
        scope: 'all',
        personId: null,
      });
      const [job] = await t.client.db
        .select({ id: employments.id })
        .from(employments)
        .where(eq(employments.personId, person));
      const [exit] = await t.client.db
        .insert(exitCases)
        .values({
          orgId: t.orgId,
          personId: person,
          employmentId: job!.id,
          reason: 'resignation',
          origin: 'hr',
          stage: 'pending',
          raisedOn: '2026-12-01',
          raisedBy: second.userId!,
          noticeStart: '2026-12-01',
          proposedLastDay: '2027-01-31',
          legalEntityId: t.id('entity:DHE'),
        })
        .returning();
      const seen = await as('hradmin', (s) => casesOfPerson(s, person));
      expect(seen.map((one) => one.id)).toContain(exit!.id);
      expect(await as('hradmin', async (s) => casesOfPerson(s, await personOf('hradmin')))).toEqual(
        [],
      );
      const actor = await t.actor('hradmin');
      const without = await run(
        { ...actor, grants: actor.grants.filter((g) => !g.permission.startsWith('offboarding.')) },
        (s) => casesOfPerson(s, person),
      );
      expect(without.map((one) => one.id)).not.toContain(exit!.id);

      const { holdId } = await as('hradmin', (s) =>
        placeHold(s, { targetKind: 'exit_case', targetId: exit!.id, reason: 'A dispute' }),
      );
      const asked = await errorOf(
        run(second, (s) => requestHoldRelease(s, { holdId, reason: 'I would like it gone' })),
      );
      expect((asked as ValidationError).code).toBe('errors.vault.partyToCase');
    });

    it('hides a release from every person the held document is about', async () => {
      // About two people: whose file it is, and whose login it is filed under.
      const made = await as('hradmin', async (s) =>
        storeDocument(
          s,
          {
            typeKey: 'education_certificate',
            ownerEntityType: 'people.person',
            ownerEntityId: t.id('person:POS-0012'),
            subjectUserId: t.userId('director'),
            title: 'About two people',
            fileName: 'two.pdf',
            mediaType: 'application/pdf',
            bytes: await samplePdf('Two people'),
            source: 'upload',
          },
          deps,
        ),
      );
      const { holdId } = await as('hradmin', (s) =>
        placeHold(s, {
          targetKind: 'document',
          targetId: made.document.id,
          reason: 'A matter between them',
        }),
      );
      const { approvalRequestId } = await as('hradmin', (s) =>
        requestHoldRelease(s, { holdId, reason: 'It was settled' }),
      );
      const found = async (key: string) =>
        (await as(key, (s) => searchRequests(s, { entityType: 'vault.hold_release' }))).map(
          (request) => request.id,
        );
      expect(await found('hradmin')).toContain(approvalRequestId);
      expect(await found('director')).not.toContain(approvalRequestId);
    });

    it('is never placed on oneself, and the person held never sees it', async () => {
      const own = await errorOf(
        as('hradmin', async (s) =>
          placeHold(s, {
            targetKind: 'person',
            targetId: await personOf('hradmin'),
            reason: 'On myself',
          }),
        ),
      );
      expect(own).toBeInstanceOf(ValidationError);
      await as('hradmin', async (s) =>
        placeHold(s, {
          targetKind: 'person',
          targetId: await personOf('director'),
          reason: 'A matter about the director',
        }),
      );
      const seenByDirector = await as('director', (s) => listHolds(s));
      expect(seenByDirector.map((h) => h.reason)).not.toContain('A matter about the director');
      const seenByHr = await as('hradmin', (s) => listHolds(s));
      expect(seenByHr.map((h) => h.reason)).toContain('A matter about the director');
      expect(await errorOf(as('employee', (s) => listHolds(s)))).toBeInstanceOf(AccessDeniedError);
    });
  });

  describe('signature policy', () => {
    const signing = async (title: string) => {
      const made = await file(t.id('person:POS-0005'), { title });
      const request = await as('hradmin', (s) =>
        createSigningRequest(
          s,
          {
            documentId: made.document.id,
            signers: [{ userId: t.userId('employee'), roleLabel: 'Employee' }],
            expiresAt: new Date(Date.now() + 86_400_000),
          },
          deps,
        ),
      );
      return { documentId: made.document.id, requestId: request.id };
    };
    const sign = (requestId: string, method: 'typed' | 'drawn') =>
      as('employee', (s) =>
        signDocument(
          s,
          {
            requestId,
            method,
            consentAccepted: true,
            ...(method === 'typed' ? { typedName: 'Sameer Demo-Patil' } : { drawnPng: DRAWN }),
          },
          deps,
        ),
      );

    it('needs a second user, refuses a typed name once off, and keeps what was signed', async () => {
      const before = await signing('Signed before the change');
      await sign(before.requestId, 'typed');

      const paperOnly = await errorOf(
        as('hradmin', (s) =>
          proposeSignaturePolicy(s, {
            typed: false,
            drawn: false,
            paper: true,
            reason: 'Paper only please',
          }),
        ),
      );
      expect(paperOnly).toBeInstanceOf(ValidationError);
      const { approvalRequestId } = await as('hradmin', (s) =>
        proposeSignaturePolicy(s, {
          typed: false,
          drawn: true,
          paper: true,
          reason: 'We want the person’s own hand',
        }),
      );
      expect(await errorOf(approve('hradmin', approvalRequestId))).toBeDefined();
      expect((await as('hradmin', (s) => readSignaturePolicy(s))).typed).toBe(true);
      await approve('director', approvalRequestId);
      expect((await as('hradmin', (s) => getSignaturePolicy(s))).current).toEqual({
        typed: false,
        drawn: true,
        paper: true,
      });

      const after = await signing('Signed after the change');
      const refused = await errorOf(sign(after.requestId, 'typed'));
      expect(refused).toBeInstanceOf(ValidationError);
      expect((refused as ValidationError).code).toBe('errors.esign.typedRefused');
      await sign(after.requestId, 'drawn');

      const earlier = await as('hradmin', (s) =>
        verifySignedDocument(s, { documentId: before.documentId }, deps),
      );
      expect(earlier.intact).toBe(true);
      const audit = await t.client.db
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(sql`${auditLog.action} like 'vault.signature_policy.%'`);
      expect(audit.map((a) => a.action).sort()).toEqual([
        'vault.signature_policy.approved',
        'vault.signature_policy.propose',
      ]);
    });
  });

  describe('a person’s file', () => {
    it('groups what is held and checks it against the list for their kind', async () => {
      const person = t.id('person:POS-0008');
      await file(person, { title: 'Degree' });
      await file(person, {
        typeKey: 'professional_licence',
        title: 'Old licence',
        expiresOn: '2020-01-01',
      });
      for (const [sourceKey, label, needsSignature] of [
        ['education_certificate', 'Qualification', false],
        ['professional_licence', 'Licence', false],
        ['hr_letter', 'Appointment letter', true],
      ] as const) {
        await as('hradmin', (s) =>
          saveChecklistItem(s, {
            employmentType: 'permanent',
            sourceKind: 'document_type',
            sourceKey,
            label,
            needsSignature,
            needsVerification: false,
          }),
        );
      }
      const view = await as('hradmin', (s) => getPersonFile(s, person));
      expect(view.person.employmentType).toBe('permanent');
      expect(Object.fromEntries(view.checklist.map((l) => [l.label, l.state]))).toEqual({
        Qualification: 'present',
        Licence: 'expired',
        'Appointment letter': 'missing',
      });
      expect(view.gaps).toBe(2);
      const identity = view.groups.find((g) => g.key === 'identity')!;
      expect(identity.items.map((i) => i.title).sort()).toEqual(['Degree', 'Old licence']);

      // Without a right to open documents: counted, never named.
      const actor = await t.actor('hradmin');
      const bare = await run(
        { ...actor, grants: actor.grants.filter((g) => !g.permission.startsWith('documents.')) },
        (s) => getPersonFile(s, person),
      );
      expect(bare.groups.find((g) => g.key === 'identity')).toMatchObject({
        items: [],
        hidden: 2,
      });
      expect(bare.checklist.find((l) => l.label === 'Qualification')!.state).toBe('not_visible');

      const overview = await as('hradmin', (s) => getVaultOverview(s));
      const gaps = overview.entities.flatMap((e) => e.withGaps);
      expect(gaps.find((g) => g.personId === person)?.gaps).toBe(2);
      expect(await errorOf(as('employee', (s) => getPersonFile(s, person)))).toBeInstanceOf(
        AccessDeniedError,
      );
    });
  });

  describe('export', () => {
    const bytesOf = async (documentId: string) => {
      const [version] = await t.client.db
        .select({ key: documentVersions.storageKey })
        .from(documentVersions)
        .where(eq(documentVersions.documentId, documentId));
      return (await storage.store.get(version!.key))!;
    };
    const askPerson = (personId: string, inFull = false) =>
      as('hradmin', (s) =>
        requestExport(s, { kind: 'person', personId, inFull, reason: 'Yearly audit' }),
      );

    it('is approved by a second user, and its index hashes match the files', async () => {
      const person = t.id('person:POS-0009');
      const one = await file(person, { title: 'Certificate one' });
      await file(person, { title: 'Certificate two' });
      const { exportId, approvalRequestId } = await askPerson(person);
      expect(await errorOf(approve('hradmin', approvalRequestId))).toBeDefined();
      // Nothing is made before a second user says so.
      await runVaultSweep(t.client.db, { deps });
      const [waiting] = await t.client.db
        .select()
        .from(vaultExports)
        .where(eq(vaultExports.id, exportId));
      expect(waiting!.status).toBe('pending');

      await approve('director', approvalRequestId);
      expect(await runVaultSweep(t.client.db, { deps })).toMatchObject({ made: 1, failed: 0 });
      const [made] = await t.client.db
        .select()
        .from(vaultExports)
        .where(eq(vaultExports.id, exportId));
      expect(made!.status).toBe('ready');
      expect(made!.parts).toHaveLength(1);

      const bytes = await bytesOf(made!.parts![0]!.documentId);
      expect(sha256Hex(bytes)).toBe(made!.parts![0]!.sha256);
      const zip = await JSZip.loadAsync(bytes);
      const index = JSON.parse(await zip.file('index.json')!.async('string')) as {
        identifiers: string;
        files: { path: string; sha256: string; documentId: string }[];
      };
      expect(index.identifiers).toBe('masked');
      expect(index.files.length).toBeGreaterThanOrEqual(2);
      for (const listed of index.files) {
        expect(sha256Hex(await zip.file(listed.path)!.async('nodebuffer'))).toBe(listed.sha256);
      }
      expect(index.files.find((f) => f.documentId === one.document.id)!.sha256).toBe(
        one.version.sha256,
      );

      const [audit] = await t.client.db
        .select({ metadata: auditLog.metadata })
        .from(auditLog)
        .where(and(eq(auditLog.action, 'vault.export.build'), eq(auditLog.entityId, exportId)));
      expect((audit!.metadata as { files: unknown[] }).files).toHaveLength(index.files.length);

      const link = await as('hradmin', (s) => downloadExport(s, { exportId, part: 1 }, { deps }));
      expect(link.url).toBeTruthy();
      // Only the person who asked.
      expect(
        await errorOf(as('director', (s) => downloadExport(s, { exportId, part: 1 }, { deps }))),
      ).toBeInstanceOf(AccessDeniedError);
      const actor = await t.actor('hradmin');
      const changed = await errorOf(
        run({ ...actor, grants: actor.grants.slice(1) }, (s) =>
          downloadExport(s, { exportId, part: 1 }, { deps }),
        ),
      );
      expect(changed).toBeDefined();

      const later = new Date(Date.now() + 8 * 86_400_000);
      await runVaultSweep(t.client.db, { deps, now: later });
      const [gone] = await t.client.db
        .select({ status: documents.status })
        .from(documents)
        .where(eq(documents.id, made!.parts![0]!.documentId));
      expect(gone!.status).toBe('purged');
      expect(
        await errorOf(as('hradmin', (s) => downloadExport(s, { exportId, part: 1 }, { deps }))),
      ).toBeInstanceOf(ConflictError);
    });

    it('splits a large file into numbered parts with one index', async () => {
      const person = t.id('person:POS-0011');
      await file(person, { title: 'First' });
      await file(person, { title: 'Second' });
      const { exportId, approvalRequestId } = await askPerson(person);
      await approve('director', approvalRequestId);
      await runVaultSweep(t.client.db, { deps: { ...deps, partBytes: 1 } });
      const [made] = await t.client.db
        .select()
        .from(vaultExports)
        .where(eq(vaultExports.id, exportId));
      expect(made!.parts!.length).toBeGreaterThanOrEqual(2);
      expect(new Set(made!.manifest!.files.map((f) => f.part)).size).toBe(made!.parts!.length);
    });

    it('is the list as asked: masked leaves numbered files out, removed ones are marked', async () => {
      await numberedType();
      const person = t.id('person:POS-0008');
      const kept = await file(person, { title: 'Kept certificate' });
      const removed = await file(person, { title: 'Removed certificate' });
      await as('hradmin', (s) => deleteDocument(s, removed.document.id, 'Filed twice by mistake'));
      const numbered = await file(person, { typeKey: 'vault_test_numbers', title: 'With numbers' });

      const masked = await askPerson(person);
      const [listed] = (await as('hradmin', (s) => listExports(s))).filter(
        (one) => one.id === masked.exportId,
      );
      expect(listed!.withheld).toBeGreaterThanOrEqual(1);
      // Kinds, never titles.
      expect(listed!.listed.identity!.kinds).toContain('Education certificate');
      expect(JSON.stringify(listed!.listed)).not.toContain('Kept certificate');
      // Filed after the request: not what the second user is approving.
      const late = await file(person, { title: 'Added later' });
      await approve('director', masked.approvalRequestId);
      await runVaultSweep(t.client.db, { deps });
      const index = await indexOfExport(masked.exportId);
      const ids = index.files.map((one) => one.documentId);
      expect(ids).toContain(kept.document.id);
      expect(ids).not.toContain(numbered.document.id);
      expect(ids).not.toContain(late.document.id);
      expect(index.withheld.map((one) => one.title)).toContain('With numbers');
      expect(index.files.find((one) => one.documentId === removed.document.id)!.note).toContain(
        'removed',
      );

      const full = await askPerson(person, true);
      await approve('director', full.approvalRequestId);
      await runVaultSweep(t.client.db, { deps });
      expect((await indexOfExport(full.exportId)).files.map((one) => one.documentId)).toContain(
        numbered.document.id,
      );
    });

    it('counts a listed file that is gone as gone, not as one the requester may not open', async () => {
      const person = t.id('person:POS-0004');
      const going = await file(person, { title: 'Soon purged' });
      const asked = await askPerson(person, true);
      await approve('director', asked.approvalRequestId);
      await t.client.db
        .update(documents)
        .set({ status: 'purged', purgedAt: new Date() })
        .where(eq(documents.id, going.document.id));
      await runVaultSweep(t.client.db, { deps });
      const [made] = await t.client.db
        .select()
        .from(vaultExports)
        .where(eq(vaultExports.id, asked.exportId));
      expect(made!.status).toBe('ready');
      expect(made!.manifest!.gone).toBe(1);
      expect(made!.manifest!.omitted).toEqual({});
    });

    it('fails when a stored file is lost, rather than calling it one they may not open', async () => {
      const person = t.id('person:POS-0003');
      const lost = await file(person, { title: 'Lost from storage' });
      const asked = await askPerson(person, true);
      await approve('director', asked.approvalRequestId);
      await storage.store.delete(lost.version.storageKey);
      await runVaultSweep(t.client.db, { deps });
      const [made] = await t.client.db
        .select()
        .from(vaultExports)
        .where(eq(vaultExports.id, asked.exportId));
      expect(made).toMatchObject({
        status: 'failed',
        errorCode: 'errors.documents.missingObject',
      });
    });

    it('shows a kit form signed on paper as signed, with its evidence', async () => {
      const person = t.id('person:POS-0005');
      const caseId = randomUUID();
      await forced(
        `insert into onboarding_cases (id, org_id, application_id, offer_id, candidate_id, person_id,
           position_id, grade_id, department_id, joining_date, due_date, facts)
         values ($1, $2, $3, $3, $3, $4, $3, $3, $3, '2026-12-01', '2026-12-01', '{}')`,
        [caseId, t.orgId, randomUUID(), person],
      );
      const made = await as('hradmin', async (s) =>
        storeDocument(
          s,
          {
            typeKey: 'education_certificate',
            ownerEntityType: 'onboarding.case',
            ownerEntityId: caseId,
            title: 'F08 nomination',
            fileName: 'scan.pdf',
            mediaType: 'application/pdf',
            bytes: await samplePdf('Scan'),
            source: 'upload',
          },
          deps,
        ),
      );
      await forced(
        `insert into onboarding_kit_renders (org_id, case_id, form_code, purpose, data_hash, title,
           render_state, document_id, sign_state, signed_at, signed_name, recorded_by)
         values ($1, $2, 'F08', 'paper', 'x', 'F08 nomination', 'ready', $3, 'paper', now(),
           'Sameer Demo-Patil', $4)`,
        [t.orgId, caseId, made.document.id, t.userId('hradmin')],
      );
      const view = await as('hradmin', (s) => getPersonFile(s, person));
      const item = view.groups
        .find((group) => group.key === 'joining')!
        .items.find((one) => one.documentId === made.document.id)!;
      expect(item).toMatchObject({ signed: true, onPaper: true });
      const ids = { personId: person, documentId: made.document.id };
      expect((await as('hradmin', (s) => fileSignatures(s, ids))).map((one) => one.method)).toEqual(
        ['paper'],
      );
      const page = await as('hradmin', (s) => fileEvidencePdf(s, { ...ids, index: 0 }));
      expect(page.bytes.length).toBeGreaterThan(500);

      // HR checked the form, then an exit return scan was filed against it.
      await forced(
        `insert into onboarding_kit_states (org_id, case_id, form_code, verified_at, verified_by)
         values ($1, $2, 'F08', now() + interval '1 hour', $3)`,
        [t.orgId, caseId, t.userId('director')],
      );
      const returned = await as('hradmin', async (s) =>
        storeDocument(
          s,
          {
            typeKey: 'education_certificate',
            ownerEntityType: 'onboarding.case',
            ownerEntityId: caseId,
            title: 'F08 exit return',
            fileName: 'return.pdf',
            mediaType: 'application/pdf',
            bytes: await samplePdf('Return'),
            source: 'upload',
          },
          deps,
        ),
      );
      await forced(
        `insert into onboarding_kit_renders (org_id, case_id, form_code, slot, purpose, data_hash,
           title, render_state, document_id, sign_state, signed_at, recorded_by)
         values ($1, $2, 'F08', 'returned', 'paper', 'y', 'F08 exit return', 'ready', $3, 'paper',
           now() + interval '2 hours', $4)`,
        [t.orgId, caseId, returned.document.id, t.userId('hradmin')],
      );
      const words = async (documentId: string) => {
        const made = await as('hradmin', (s) =>
          fileEvidencePdf(s, { personId: person, documentId, index: 0 }),
        );
        return (await inspectPdf(made.bytes)).pageTexts.join(' ');
      };
      // The first scan was there when HR checked; the return was not.
      expect(await words(made.document.id)).toContain('Ananya Demo-Sen');
      expect(await words(returned.document.id)).toContain('not yet checked');

      const asked = await askPerson(person, true);
      await approve('director', asked.approvalRequestId);
      await runVaultSweep(t.client.db, { deps });
      const listed = (await indexOfExport(asked.exportId)).files.find(
        (one) => one.documentId === made.document.id,
      )!;
      expect(listed.signatures.join()).toContain('on paper');
    });

    it('cannot be asked for by the person it is about', async () => {
      expect(await errorOf(askPerson(await personOf('hradmin')))).toBeInstanceOf(ValidationError);
    });

    it('takes the named permissions, and hides an export from the person it is about', async () => {
      const director = await personOf('director');
      const { approvalRequestId, exportId } = await askPerson(director);
      expect(await errorOf(approve('director', approvalRequestId))).toBeDefined();
      expect((await as('director', (s) => listExports(s))).map((e) => e.id)).not.toContain(
        exportId,
      );
      await as('hradmin', (s) => rejectRequest(s, approvalRequestId, { comment: 'x' })).catch(
        () => undefined,
      );
      expect(
        await errorOf(
          as('employee', (s) =>
            requestExport(s, {
              kind: 'person',
              personId: director,
              inFull: false,
              reason: 'Curious about it',
            }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      // "In full" needs a right to reveal something.
      const actor = await t.actor('hradmin');
      const unable = await errorOf(
        run(
          { ...actor, grants: actor.grants.filter((g) => !g.permission.startsWith('sensitive.')) },
          (s) =>
            requestExport(s, {
              kind: 'person',
              personId: t.id('person:POS-0005'),
              inFull: true,
              reason: 'Yearly audit',
            }),
        ),
      );
      expect(unable).toBeInstanceOf(ValidationError);
      expect(
        await errorOf(
          as('hradmin', (s) =>
            requestExport(s, {
              kind: 'person',
              personId: '00000000-0000-4000-8000-000000000000',
              inFull: false,
              reason: 'No such person',
            }),
          ),
        ),
      ).toBeInstanceOf(NotFoundError);
    });

    it('bundles a period’s records of one entity, leaving out what the requester may not read', async () => {
      const { statutoryRegisterFiles, statutoryRegisterTemplates } = await import('@solarhr/db');
      const entity = t.id('entity:DHE');
      await upsertRegisterType();
      const stored = await as('hradmin', async (s) =>
        storeDocument(
          s,
          {
            typeKey: 'vault_test_register',
            ownerEntityType: 'statutory.register',
            ownerEntityId: entity,
            legalEntityId: entity,
            title: 'Wage register, December',
            fileName: 'register.pdf',
            mediaType: 'application/pdf',
            bytes: await samplePdf('Invented register'),
          },
          deps,
        ),
      );
      const [template] = await t.client.db
        .insert(statutoryRegisterTemplates)
        .values({
          orgId: t.orgId,
          key: 'vault-test-wage',
          kind: 'wage',
          name: 'Test wage register',
          definition: {},
          effectiveFrom: '2025-04-01',
        })
        .returning();
      await t.client.db.insert(statutoryRegisterFiles).values({
        orgId: t.orgId,
        legalEntityId: entity,
        kind: 'wage',
        month: '2026-12-01',
        templateId: template!.id,
        templateVersion: 1,
        format: 'pdf',
        status: 'ready',
        documentId: stored.document.id,
        fileSha256: stored.version.sha256,
        madeBy: t.userId('hradmin'),
      });
      const ask = () =>
        as('hradmin', (s) =>
          requestExport(s, {
            kind: 'period',
            legalEntityId: entity,
            fromMonth: '2026-12',
            toMonth: '2026-12',
            inFull: true,
            reason: 'Inspector’s visit',
          }),
        );
      const build = async () => {
        const { exportId, approvalRequestId } = await ask();
        await approve('director', approvalRequestId);
        await runVaultSweep(t.client.db, { deps });
        const [row] = await t.client.db
          .select()
          .from(vaultExports)
          .where(eq(vaultExports.id, exportId));
        return row!;
      };
      const without = await build();
      expect(without.manifest!.files).toEqual([]);
      expect(without.manifest!.omitted).toEqual({ registers: 1 });

      // What the statutory module asks before handing a register over.
      for (const permission of ['statutory.register.read', 'statutory.calendar.read']) {
        await t.client.db
          .insert(rolePermissions)
          .values({ orgId: t.orgId, roleId: t.id('role:hr_admin'), permission })
          .onConflictDoNothing();
      }
      const withRight = await build();
      expect(withRight.manifest!.files).toHaveLength(1);
      expect(withRight.manifest!.files[0]!.sha256).toBe(stored.version.sha256);
      expect(withRight.manifest!.omitted).toEqual({});

      // The register's stored file is lost: the period's bundle fails too.
      const kept = (await storage.store.get(stored.version.storageKey))!;
      await storage.store.delete(stored.version.storageKey);
      expect(await build()).toMatchObject({
        status: 'failed',
        errorCode: 'errors.documents.missingObject',
      });
      await storage.store.put(stored.version.storageKey, kept, {
        contentType: 'application/pdf',
      });

      // A challan proof is read with the requester's own rights, nothing added.
      await as('hradmin', (s) =>
        upsertDocumentType(s, {
          key: 'vault_test_proof',
          name: 'Test challan proof',
          allowedMediaTypes: ['application/pdf'],
          maxSizeBytes: 1024 * 1024,
          sensitive: true,
          readPermission: 'statutory.filing.read',
        }),
      );
      const proof = await as('hradmin', async (s) =>
        storeDocument(
          s,
          {
            typeKey: 'vault_test_proof',
            ownerEntityType: 'statutory.obligation',
            ownerEntityId: randomUUID(),
            legalEntityId: entity,
            title: 'Challan receipt',
            fileName: 'challan.pdf',
            mediaType: 'application/pdf',
            bytes: await samplePdf('Challan'),
          },
          deps,
        ),
      );
      await forced(
        `insert into statutory_challans (org_id, obligation_id, legal_entity_id, kind, event_date,
           reference_no, proof_document_id, recorded_by)
         values ($1, $2, $3, 'filed', '2026-12-10', 'TEST-REF', $4, $5)`,
        [t.orgId, randomUUID(), entity, proof.document.id, t.userId('hradmin')],
      );
      await t.client.db
        .insert(rolePermissions)
        .values({
          orgId: t.orgId,
          roleId: t.id('role:hr_admin'),
          permission: 'statutory.filing.read',
        })
        .onConflictDoNothing();
      const sensitive = and(
        eq(rolePermissions.roleId, t.id('role:hr_admin')),
        eq(rolePermissions.permission, 'documents.sensitive.read'),
      );
      const [held] = await t.client.db.select().from(rolePermissions).where(sensitive);
      await t.client.db.delete(rolePermissions).where(sensitive);
      try {
        expect((await build()).manifest!.omitted).toMatchObject({ challans: 1 });
      } finally {
        await t.client.db.insert(rolePermissions).values(held!);
      }
    });
  });

  async function upsertRegisterType() {
    await as('hradmin', (s) =>
      upsertDocumentType(s, {
        key: 'vault_test_register',
        name: 'Test register',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024 * 1024,
        sensitive: true,
        readPermission: 'statutory.register.file_access',
      }),
    );
  }
});
