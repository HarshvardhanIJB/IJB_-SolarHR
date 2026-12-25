import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  auditLog,
  documentVersions,
  notifications,
  signatures,
  signingRequests,
  signingRequestSigners,
  type Database,
} from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { createTestObjectStore, type TestObjectStore } from '../storage/testing';
import { withScope } from '../access/scope';
import type { Actor } from '../access/actor';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import { readDocument, storeDocument, type DocumentDeps } from '../documents/service';
import { samplePdf, TINY_PNG } from '../documents/test-files';
import { inspectPdf } from '../pdf/test-utils';
import {
  cancelSigningRequest,
  createSigningRequest,
  declineSigning,
  getSigningRequest,
  listMySigningTasks,
  requestSigningDownload,
  runEsignExpirySweep,
  signDocument,
  verifySignedDocument,
} from './service';

const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('e-signature (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let storage: TestObjectStore;
  let deps: DocumentDeps;
  let clock = new Date('2026-11-19T06:00:00Z');

  const asActor = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, actor, work);
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    asActor(await t.actor(key), work);
  /** The request context a web request would carry. */
  const asFrom = async <R>(key: string, ip: string, work: Parameters<typeof withScope<R>>[2]) =>
    asActor(
      {
        ...(await t.actor(key)),
        request: { ipAddress: ip, userAgent: 'TestAgent/1.0', requestId: randomUUID() },
      },
      work,
    );

  const newDocument = async (title: string) =>
    as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'offer_letter',
          ownerEntityType: 'recruitment.offer',
          ownerEntityId: randomUUID(),
          subjectUserId: t.userId('candidate'),
          legalEntityId: t.id('entity:DHE'),
          title,
          fileName: `${title}.pdf`,
          mediaType: 'application/pdf',
          bytes: await samplePdf(title),
          expiresOn: undefined,
          // A person's own file (the first version is an upload, as the assertion below expects).
          source: 'upload',
        },
        deps,
      ),
    );
  const week = () => new Date(clock.getTime() + 7 * 86_400_000);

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

  it('runs a two-signer flow, produces signed versions with a certificate page, and verifies them', async () => {
    const { document, version: original } = await newDocument('Offer for Isha');
    const candidate = t.userId('candidate');
    const hr = t.userId('hradmin');

    // Only people with the permission can send documents for signature.
    expect(
      await errorOf(
        as('employee', async (s) =>
          createSigningRequest(
            s,
            {
              documentId: document.id,
              signers: [{ userId: candidate, roleLabel: 'Candidate' }],
              expiresAt: week(),
            },
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    const request = await as('hradmin', async (s) =>
      createSigningRequest(
        s,
        {
          documentId: document.id,
          signers: [
            { userId: candidate, roleLabel: 'Candidate' },
            { userId: hr, roleLabel: 'HR Administrator' },
          ],
          expiresAt: week(),
        },
        deps,
      ),
    );
    expect(request.reference).toMatch(/^ESG-[A-Z]{4}-[A-Z]{4}-[A-Z]{4}$/);
    // One open request per document.
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          createSigningRequest(
            s,
            {
              documentId: document.id,
              signers: [{ userId: hr, roleLabel: 'HR' }],
              expiresAt: week(),
            },
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(ConflictError);

    // Tasks: only the first signer has one; the second waits.
    expect(
      (await as('candidate', async (s) => listMySigningTasks(s, deps))).map((x) => x.request.id),
    ).toEqual([request.id]);
    expect(await as('hradmin', async (s) => listMySigningTasks(s, deps))).toEqual([]);

    // Out of turn, and for someone else: refused.
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          signDocument(
            s,
            { requestId: request.id, method: 'typed', typedName: 'Kavita', consentAccepted: true },
            deps,
          ),
        ),
      ),
    ).toMatchObject({ code: 'errors.esign.notYourTurn' });
    for (const outsider of ['employee', 'manager', 'payroll']) {
      expect(
        await errorOf(
          as(outsider, async (s) =>
            signDocument(
              s,
              {
                requestId: request.id,
                method: 'typed',
                typedName: 'Isha Demo-Kapoor',
                consentAccepted: true,
              },
              deps,
            ),
          ),
        ),
      ).toBeInstanceOf(NotFoundError);
    }
    // The signer is whoever is signed in: there is no input to name another person.
    const forged = {
      requestId: request.id,
      method: 'typed',
      typedName: 'Isha',
      consentAccepted: true,
      signerUserId: hr,
    } as never;
    expect(
      await errorOf(as('employee', async (s) => signDocument(s, forged, deps))),
    ).toBeInstanceOf(NotFoundError);
    // Consent must be accepted.
    expect(
      await errorOf(
        as('candidate', async (s) =>
          signDocument(
            s,
            {
              requestId: request.id,
              method: 'typed',
              typedName: 'Isha Demo-Kapoor',
              consentAccepted: false,
            },
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
    // The signer can fetch the document without any document permission; outsiders cannot.
    expect(
      (await as('candidate', async (s) => requestSigningDownload(s, request.id, deps))).url,
    ).toMatch(/^(https?|memory):/);
    expect(
      await errorOf(as('employee', async (s) => requestSigningDownload(s, request.id, deps))),
    ).toBeInstanceOf(NotFoundError);

    // First signature: typed.
    clock = new Date('2026-11-19T07:00:00Z');
    const first = await asFrom('candidate', '203.0.113.7', async (s) =>
      signDocument(
        s,
        {
          requestId: request.id,
          method: 'typed',
          typedName: 'Isha Demo-Kapoor',
          consentAccepted: true,
        },
        deps,
      ),
    );
    expect(first.completed).toBe(false);
    expect(
      await errorOf(
        asFrom('candidate', '203.0.113.7', async (s) =>
          signDocument(
            s,
            {
              requestId: request.id,
              method: 'typed',
              typedName: 'Isha Demo-Kapoor',
              consentAccepted: true,
            },
            deps,
          ),
        ),
      ),
    ).toMatchObject({ code: 'errors.esign.alreadyDecided' });
    const [evidence] = await db
      .select()
      .from(signatures)
      .where(eq(signatures.requestId, request.id));
    expect(evidence).toMatchObject({
      signerUserId: candidate,
      ipAddress: '203.0.113.7',
      userAgent: 'TestAgent/1.0',
      method: 'typed',
      typedName: 'Isha Demo-Kapoor',
      docSha256Before: original.sha256,
    });
    expect(evidence!.consentText).toBe(request.consentText);
    expect(evidence!.signedAt).toEqual(clock);
    expect(evidence!.docSha256After).not.toBe(original.sha256);
    // Now it is HR's turn.
    expect(
      (await as('hradmin', async (s) => listMySigningTasks(s, deps))).map((x) => x.request.id),
    ).toEqual([request.id]);

    // Second signature: drawn. The request completes.
    clock = new Date('2026-11-19T08:30:00Z');
    const second = await asFrom('hradmin', '198.51.100.20', async (s) =>
      signDocument(
        s,
        { requestId: request.id, method: 'drawn', drawnPng: TINY_PNG, consentAccepted: true },
        deps,
      ),
    );
    expect(second.completed).toBe(true);
    const detail = await as('hradmin', async (s) => getSigningRequest(s, request.id, deps));
    expect(detail.request.status).toBe('completed');
    expect(detail.request.resultVersionId).toBe(second.versionId);
    expect(detail.signers.map((x) => x.status)).toEqual(['signed', 'signed']);
    const [last] = await db
      .select()
      .from(signatures)
      .where(eq(signatures.versionAfterId, second.versionId));
    expect(last!.docSha256Before).toBe(evidence!.docSha256After); // the second signer saw the first's result

    // The signed document: original page + certificate page, with both signers named.
    const versions = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, document.id))
      .orderBy(asc(documentVersions.versionNo));
    expect(versions.map((v) => [v.versionNo, v.source])).toEqual([
      [1, 'upload'],
      [2, 'signed'],
      [3, 'signed'],
    ]);
    const signed = await as('hradmin', async (s) => readDocument(s, document.id, {}, deps));
    const pdf = await inspectPdf(signed.bytes);
    expect(pdf.pages).toBe(2);
    expect(pdf.text).toContain('Certificate of electronic signature');
    expect(pdf.text).toContain(request.reference);
    expect(pdf.text).toContain('Isha Demo-Kapoor');
    expect(pdf.text).toContain('203.0.113.7');
    expect(pdf.text).toContain('Signed electronically');
    expect(pdf.text).toContain(original.sha256);
    expect(pdf.images).toBeGreaterThanOrEqual(1); // drawn signature

    // Verification passes on the signed versions...
    const ok = await as('hradmin', async (s) =>
      verifySignedDocument(s, { documentId: document.id }, deps),
    );
    expect(ok.checks.filter((c) => !c.ok)).toEqual([]);
    expect(ok).toMatchObject({ intact: true, reference: request.reference });
    expect(ok.signers.map((x) => x.userId)).toEqual([candidate, hr]);
    const partial = await as('hradmin', async (s) =>
      verifySignedDocument(s, { documentId: document.id, versionId: first.versionId }, deps),
    );
    expect(partial.intact).toBe(true);
    expect(partial.signers).toHaveLength(1);

    // ...and fails when one byte changes: in a file someone holds,
    const flipped = Buffer.from(signed.bytes);
    flipped.writeUInt8(flipped.readUInt8(flipped.length - 20) ^ 0x01, flipped.length - 20);
    const fileCheck = await as('hradmin', async (s) =>
      verifySignedDocument(s, { documentId: document.id, bytes: flipped }, deps),
    );
    expect(fileCheck.intact).toBe(false);
    expect(fileCheck.checks.find((c) => c.id === 'content_hash')?.ok).toBe(false);
    // and in the stored object.
    const [row] = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, second.versionId));
    await storage.store.put(row!.storageKey, flipped, { contentType: 'application/pdf' });
    const storedCheck = await as('hradmin', async (s) =>
      verifySignedDocument(s, { documentId: document.id }, deps),
    );
    expect(storedCheck.intact).toBe(false);
    await storage.store.put(row!.storageKey, signed.bytes, { contentType: 'application/pdf' });
    expect(
      (await as('hradmin', async (s) => verifySignedDocument(s, { documentId: document.id }, deps)))
        .intact,
    ).toBe(true);
    // An unsigned version is not a signed document.
    const notSigned = await as('hradmin', async (s) =>
      verifySignedDocument(s, { documentId: document.id, versionId: original.id }, deps),
    );
    expect(notSigned.intact).toBe(false);

    // Everything is audited, with evidence in the entry.
    const audit = await db.select().from(auditLog).where(eq(auditLog.entityId, request.id));
    expect(audit.map((a) => a.action).sort()).toEqual([
      'esign.document.view',
      'esign.request.create',
      'esign.sign',
      'esign.sign',
    ]);
    const signAudit = audit.find((a) => a.action === 'esign.sign' && a.actorUserId === candidate)!;
    expect(signAudit.ipAddress).toBe('203.0.113.7');
    expect(JSON.stringify(signAudit.metadata)).toContain(original.sha256);

    // Evidence is append-only.
    await expect(
      db
        .update(signatures)
        .set({ typedName: 'Someone Else' })
        .where(eq(signatures.id, evidence!.id)),
    ).rejects.toThrow();
    await expect(db.delete(signatures).where(eq(signatures.id, evidence!.id))).rejects.toThrow();
  });

  it('does not fail when a title or label looks sensitive: the notification shows neutral wording', async () => {
    const hostile = await as('hradmin', async (s) =>
      storeDocument(
        s,
        {
          typeKey: 'offer_letter',
          ownerEntityType: 'recruitment.offer',
          ownerEntityId: randomUUID(),
          subjectUserId: t.userId('employee'),
          legalEntityId: t.id('entity:DHE'),
          title: 'Agreement 411111111111111 (Code 123456)',
          fileName: 'agreement-411111111111111.pdf',
          mediaType: 'application/pdf',
          bytes: await samplePdf('hostile title'),
        },
        deps,
      ),
    );
    const request = await as('hradmin', async (s) =>
      createSigningRequest(
        s,
        {
          documentId: hostile.document.id,
          signers: [{ userId: t.userId('employee'), roleLabel: 'Pin 987654321' }],
          expiresAt: week(),
        },
        deps,
      ),
    );
    const done = await as('employee', async (s) =>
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
    expect(done.completed).toBe(true);
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, t.userId('employee')));
    const pending = rows.find(
      (row) => row.eventKey === 'esign.request.pending' && row.body.includes('a document'),
    );
    expect(pending?.body).toBe('"a document" is waiting for your signature as signer.');
    expect(
      rows.some(
        (row) => row.eventKey === 'esign.request.completed' && row.body.includes(request.reference),
      ),
    ).toBe(true);
    for (const row of rows) expect(`${row.title} ${row.body}`).not.toMatch(/\d{9,}/);
  });

  it('records a decline with a reason and closes the request', async () => {
    const { document } = await newDocument('Policy acknowledgement');
    const request = await as('hradmin', async (s) =>
      createSigningRequest(
        s,
        {
          documentId: document.id,
          signers: [
            { userId: t.userId('employee'), roleLabel: 'Employee' },
            { userId: t.userId('manager'), roleLabel: 'Manager' },
          ],
          expiresAt: week(),
        },
        deps,
      ),
    );
    expect(
      await errorOf(
        as('employee', async (s) => declineSigning(s, { requestId: request.id, reason: '' }, deps)),
      ),
    ).toBeInstanceOf(ValidationError);
    expect(
      await errorOf(
        as('manager', async (s) =>
          declineSigning(s, { requestId: request.id, reason: 'not my turn yet' }, deps),
        ),
      ),
    ).toMatchObject({ code: 'errors.esign.notYourTurn' });
    const declined = await as('employee', async (s) =>
      declineSigning(s, { requestId: request.id, reason: 'I disagree with clause 4' }, deps),
    );
    expect(declined.status).toBe('declined');
    const signers = await db
      .select()
      .from(signingRequestSigners)
      .where(eq(signingRequestSigners.requestId, request.id))
      .orderBy(asc(signingRequestSigners.orderNo));
    expect(signers.map((s) => s.status)).toEqual(['declined', 'cancelled']);
    expect(signers[0]!.declineReason).toBe('I disagree with clause 4');
    expect(
      await errorOf(
        as('manager', async (s) =>
          signDocument(
            s,
            { requestId: request.id, method: 'typed', typedName: 'Farhan', consentAccepted: true },
            deps,
          ),
        ),
      ),
    ).toMatchObject({ code: 'errors.esign.closed' });
    expect(
      (
        await db
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.entityId, request.id), eq(auditLog.action, 'esign.decline')))
      ).length,
    ).toBe(1);
  });

  it('expires requests and lets the creator cancel', async () => {
    const { document } = await newDocument('Expiring request');
    clock = new Date('2026-11-19T06:00:00Z');
    const request = await as('hradmin', async (s) =>
      createSigningRequest(
        s,
        {
          documentId: document.id,
          signers: [{ userId: t.userId('employee'), roleLabel: 'Employee' }],
          expiresAt: new Date('2026-11-20T06:00:00Z'),
        },
        deps,
      ),
    );
    // A past expiry is refused at creation.
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          createSigningRequest(
            s,
            {
              documentId: document.id,
              signers: [{ userId: t.userId('manager'), roleLabel: 'Manager' }],
              expiresAt: new Date('2026-11-18T00:00:00Z'),
            },
            deps,
          ),
        ),
      ),
    ).toBeInstanceOf(ValidationError);

    clock = new Date('2026-11-21T06:00:00Z');
    expect(
      await errorOf(
        as('employee', async (s) =>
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
        ),
      ),
    ).toMatchObject({ code: 'errors.esign.expired' });
    expect(await as('employee', async (s) => listMySigningTasks(s, deps))).toEqual([]);
    expect(await runEsignExpirySweep(db, { now: clock })).toEqual({ expired: 1 });
    expect(await runEsignExpirySweep(db, { now: clock })).toEqual({ expired: 0 });
    const [closed] = await db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, request.id));
    expect(closed!.status).toBe('expired');

    // Cancel: creator only (or the manage permission).
    const other = await as('hradmin', async (s) =>
      createSigningRequest(
        s,
        {
          documentId: document.id,
          signers: [{ userId: t.userId('employee'), roleLabel: 'Employee' }],
          expiresAt: new Date('2026-12-30T00:00:00Z'),
        },
        deps,
      ),
    );
    expect(
      await errorOf(
        as('hrexec', async (s) =>
          cancelSigningRequest(s, { requestId: other.id, reason: 'not mine' }, deps),
        ),
      ),
    ).toBeInstanceOf(NotFoundError);
    expect(
      (
        await as('hradmin', async (s) =>
          cancelSigningRequest(s, { requestId: other.id, reason: 'Wrong document attached' }, deps),
        )
      ).status,
    ).toBe('cancelled');
  });
});
