import { approvalRequests } from '@solarhr/db';
import { approveRequest, proposeBrandingChange } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { and, eq } from '@solarhr/db/orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LAYOUT_ENTITY } from './constants';
import { proposeLayout } from './document-layouts';
import { runOutputsSweep } from './outputs';
import { pdfImages, pdfPages, testPng } from './pdf-text';
import { columnsExample } from './pure';
import { exportRegister } from './register';
import {
  addDebitAccount,
  as,
  decide,
  lockAugust,
  pinClocks,
  seedPayrollOutputsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * The register as stored, not as drawn again: a company's A4 layout with its letterhead, approved
 * before the month is locked, is what the run's own file is drawn in. Its columns show neither what
 * the run pays nor held pay, so the file says it itself.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('a stored company register (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  const renderer = createChromiumPdfRenderer();

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedPayrollOutputsForTest(t);
    st = await startStory(t, { prefix: 'WPS' });
    await addDebitAccount(st);
    const staff = async (name: string, roleKey: string) =>
      (await createCompStaff(t, { name, roleKey })).actor();
    const hr = await staff('Hema Stored', 'hr_admin');
    const admin = await staff('Adi Stored', 'admin');
    const sent = await as(st, hr, (s) =>
      proposeBrandingChange(
        s,
        {
          entityId: st.team.fx.entityId,
          letterhead: {
            fileName: 'letterhead.png',
            mediaType: 'image/png',
            bytes: testPng(640, 80),
          },
        },
        { store: store.store },
      ),
    );
    await as(st, admin, (s) =>
      approveRequest(s, sent.approvalRequestId, { comment: null }, { now: st.clock }),
    );
    const full = columnsExample();
    const { id } = await as(st, st.preparer, (s) =>
      proposeLayout(s, {
        document: 'register',
        legalEntityId: null,
        effectiveFrom: '2026-08-01',
        layout: {
          ...full,
          page: 'A4',
          fit: 'split',
          frame: 'letterhead',
          columns: full.columns.filter((c) => c.key !== 'released' && c.key !== 'paid'),
        },
      }),
    );
    const [request] = await t.client.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(eq(approvalRequests.entityType, LAYOUT_ENTITY), eq(approvalRequests.entityId, id)),
      );
    expect(request).toBeDefined();
    await decide(st, st.approver, LAYOUT_ENTITY, id);
    await lockAugust(st);
  }, 600_000);
  afterAll(async () => {
    pinClocks(null);
    await renderer.close();
    await store?.cleanup();
    await t?.drop();
  });

  it(
    'is on A4 under the letterhead, and says what the run pays',
    { timeout: 180_000 },
    async () => {
      await runOutputsSweep(t.client.db, { deps: { renderer, store: store.store } });
      const link = await as(st, st.preparer, (s) =>
        exportRegister(s, { runId: st.runs.aug!, format: 'pdf' }, { store: store.store }),
      );
      const bytes = Buffer.from(await (await fetch(link.url)).arrayBuffer());
      const pages = await pdfPages(bytes);
      expect(pages.length).toBeGreaterThan(1);
      for (const page of pages) {
        expect(Math.abs(page.width - 842)).toBeLessThanOrEqual(2);
        expect(Math.abs(page.height - 595)).toBeLessThanOrEqual(2);
      }
      const [first] = await pdfImages(bytes);
      expect(first!.images).toHaveLength(1);
      expect(first!.images[0]!.width / first!.images[0]!.height).toBeCloseTo(8, 0);
      const text = pages.flatMap((page) => page.lines).join(' ');
      // Dev's August pay is held: the columns do not show it, so the closing line does.
      expect(text).toContain('Held this month');
      expect(text).toContain('Paid by this run');
    },
  );
});
