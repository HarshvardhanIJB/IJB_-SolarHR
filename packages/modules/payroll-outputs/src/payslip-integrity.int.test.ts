import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { documentUploadIntents, payrollPayslips } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { completeUpload, requestOwnedUpload } from '@solarhr/core/documents';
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

  it('serves payroll the payslip the run made after the employee tries to upload their own', async () => {
    const [slip] = await db()
      .select()
      .from(payrollPayslips)
      .where(
        and(
          eq(payrollPayslips.runId, st.runs.aug!),
          eq(payrollPayslips.personId, st.team.fx.persons.asha),
        ),
      );
    expect(slip!.documentId).toBeTruthy();
    const original = await as(st, st.preparer, (s) =>
      readPayslipFile(s, { slipId: slip!.id }, { store: store.store }),
    );
    const forged = PDF('forged by the employee');

    // The employee asks for an upload against their own slip's document and completes it.
    const attempt = await as(st, st.employees.asha, async (s) => {
      const ticket = await requestOwnedUpload(
        s,
        {
          typeKey: DOC_TYPES.payslip,
          documentId: slip!.documentId!,
          ownerEntityType: AUDIT.payslip,
          ownerEntityId: slip!.id,
          title: 'Payslip',
          fileName: 'payslip.pdf',
          mediaType: 'application/pdf',
          sizeBytes: forged.length,
        },
        { store: store.store },
      );
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await store.store.put(intent!.storageKey, forged, { contentType: 'application/pdf' });
      return completeUpload(s, ticket.intentId, { store: store.store });
    }).then(
      (result) => result,
      (error: unknown) => error,
    );

    // Payroll opens the slip again: it is the file the run made, never the employee's.
    const served = await as(st, st.preparer, (s) =>
      readPayslipFile(s, { slipId: slip!.id }, { store: store.store }),
    );
    expect(sha256Hex(served), 'payroll is served the employee’s own file').not.toBe(
      sha256Hex(forged),
    );
    expect(sha256Hex(served)).toBe(sha256Hex(original));
    // And the employee's own download is the same file.
    const own = await as(st, st.employees.asha, (s) =>
      readPayslipFile(s, { slipId: slip!.id }, { store: store.store }),
    );
    expect(sha256Hex(own)).toBe(sha256Hex(original));
    // The attempt was refused, not silently accepted.
    expect(attempt).toBeInstanceOf(Error);
  });
});
