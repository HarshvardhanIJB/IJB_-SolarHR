import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { documentUploadIntents, payrollPayslips } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { systemActor, withScope } from '@solarhr/core';
import {
  completeUpload,
  readDocument,
  requestOwnedUpload,
  storeDocument,
} from '@solarhr/core/documents';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { sha256Hex } from '@solarhr/core/storage';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  addDebitAccount,
  as,
  lockAugust,
  pinClocks,
  runOutputsSweep,
  seedPayrollOutputsForTest,
  startStory,
  type Story,
} from './testing';
import { AUDIT, DOC_TYPES } from './constants';
import { readPayslipFile } from './payslips';

/*
 * A payslip is a file the system made. The employee it is about can read their own slip through
 * the payslip procedures, and holds the right to upload documents about themselves, but must not be
 * able to put their own PDF over the slip: payroll and HR open the slip by document id and must get
 * the one the run produced. The employee is given the best case for an attacker here: the document
 * id (the payslip view does not show it) is read straight from the database.
 */

const gate = await databaseTestGate();

const PDF = (text: string) =>
  Buffer.from(
    `%PDF-1.4\n% ${text}\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`,
  );

describe.skipIf(!gate.available)('payslips cannot be replaced by the person they are about', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  const renderer = createChromiumPdfRenderer();
  const db = () => t.client.db;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedPayrollOutputsForTest(t);
    st = await startStory(t, { prefix: 'WPI' });
    await addDebitAccount(st);
    await lockAugust(st);
    await runOutputsSweep(db(), { deps: { renderer, store: store.store } });
  }, 600_000);
  afterAll(async () => {
    pinClocks(null);
    await renderer.close();
    await store?.cleanup();
    await t?.drop();
  });

  /** What the employee can do through the generic routes: ask for an upload against a document, then complete it. */
  const employeeUploads = (documentId: string, ownerEntityId: string, bytes: Buffer) =>
    as(st, st.employees.asha, async (s) => {
      const ticket = await requestOwnedUpload(
        s,
        {
          typeKey: DOC_TYPES.payslip,
          documentId,
          ownerEntityType: AUDIT.payslip,
          ownerEntityId,
          title: 'Payslip',
          fileName: 'payslip.pdf',
          mediaType: 'application/pdf',
          sizeBytes: bytes.length,
        },
        { store: store.store },
      );
      // Read inside the employee's own transaction: the intent is not committed yet.
      const [intent] = await s.tx
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await store.store.put(intent!.storageKey, bytes, { contentType: 'application/pdf' });
      return completeUpload(s, ticket.intentId, { store: store.store });
    });
  const slipOf = async () => {
    const [slip] = await db()
      .select()
      .from(payrollPayslips)
      .where(
        and(
          eq(payrollPayslips.runId, st.runs.aug!),
          eq(payrollPayslips.personId, st.team.fx.persons.asha),
        ),
      );
    return slip!;
  };
  /** What a module that opens a file by document id gets. */
  const served = (documentId: string) =>
    withScope(db(), systemActor(t.orgId), async (s) =>
      sha256Hex((await readDocument(s, documentId, {}, { store: store.store })).bytes),
    );

  it('control: the same employee, the same routes and the same type DO replace a file of their own', async () => {
    // This shows the attack path is real: the employee can read the document, holds the right to
    // upload, and the upload completes. Only the document is different (a person's own file).
    const slip = await slipOf();
    const mine = await withScope(db(), systemActor(t.orgId), (s) =>
      storeDocument(
        s,
        {
          typeKey: DOC_TYPES.payslip,
          source: 'upload',
          ownerEntityType: AUDIT.payslip,
          ownerEntityId: randomUUID(),
          subjectUserId: st.employees.asha.userId!,
          legalEntityId: slip.legalEntityId,
          title: 'Control file',
          fileName: 'control.pdf',
          mediaType: 'application/pdf',
          bytes: PDF('the person’s own file, version 1'),
        },
        { store: store.store },
      ),
    );
    const replacement = PDF('the person’s own file, version 2');
    const done = await employeeUploads(mine.document.id, mine.document.ownerEntityId, replacement);
    expect(done.status).toBe('completed');
    expect(await served(mine.document.id)).toBe(sha256Hex(replacement));
  });

  it('serves payroll the payslip the run made after the employee tries to upload their own', async () => {
    const slip = await slipOf();
    expect(slip.documentId).toBeTruthy();
    const original = await as(st, st.preparer, (s) =>
      readPayslipFile(s, { slipId: slip.id }, { store: store.store }),
    );
    const forged = PDF('forged by the employee');

    const attempt = await employeeUploads(slip.documentId!, slip.id, forged).then(
      (result) => result,
      (error: unknown) => error,
    );

    // Payroll opens the slip again: it is the file the run made, never the employee's.
    const afterwards = await as(st, st.preparer, (s) =>
      readPayslipFile(s, { slipId: slip.id }, { store: store.store }),
    );
    expect(sha256Hex(afterwards), 'payroll is served the employee’s own file').not.toBe(
      sha256Hex(forged),
    );
    expect(sha256Hex(afterwards)).toBe(sha256Hex(original));
    expect(await served(slip.documentId!)).toBe(sha256Hex(original));
    // The employee's own download is the same file.
    const own = await as(st, st.employees.asha, (s) =>
      readPayslipFile(s, { slipId: slip.id }, { store: store.store }),
    );
    expect(sha256Hex(own)).toBe(sha256Hex(original));
    // The refusal is the rule's own, not "not found" or "no permission".
    expect(attempt).toMatchObject({ code: 'errors.documents.systemMade' });
  });
});
