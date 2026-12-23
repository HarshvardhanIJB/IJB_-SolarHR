import { afterAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { leaveLedgerEntries, leaveTypes, people } from '@solarhr/db';
import { approveRequest, withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { accrualHeldForGoLive, runAccrualJob } from '@solarhr/module-leave';
import { seedLeaveForTest } from '@solarhr/module-leave/testing';
import { checklist, declareNoOpeningBalances, submitBatch, uploadBatch } from './index';
import { bringInCompany } from './company-fixture';
import { filledTemplate, OPENING_DATE, seedGoLiveForTest } from './testing';

/*
 * A company going live brings its people in first. Nightly accrual must not credit them before their
 * opening balances (or the statement that there are none) are in, or the opening would be refused. The
 * leave policy of the starter data is in force here (earned and casual leave accrue monthly), so the
 * job really does credit when nothing holds it: a site outside the checklist is credited in the same
 * way, and the company's own people are credited the night after their leave step is committed.
 */

const gate = await databaseTestGate();
const NOW = new Date('2026-11-06T04:30:00Z'); // 10:00 on the organisation's clock

describe.skipIf(!gate.available)(
  'nightly accrual and the leave step of the checklist (database)',
  () => {
    const made: SeededTestDatabase[] = [];
    afterAll(async () => {
      for (const t of made) await t.drop();
    });

    const accrualEntries = (t: SeededTestDatabase) =>
      t.client.db
        .select()
        .from(leaveLedgerEntries)
        .where(
          and(eq(leaveLedgerEntries.orgId, t.orgId), eq(leaveLedgerEntries.sourceType, 'accrual')),
        );
    const stateOf = async (t: SeededTestDatabase, key: string) =>
      (await withScope(t.client.db, await t.actor('hradmin'), (s) => checklist(s))).find(
        (x) => x.key === key,
      )!.state;
    const settle = async (t: SeededTestDatabase, batchId: string) => {
      const { approvalRequestId } = await withScope(t.client.db, await t.actor('hradmin'), (s) =>
        submitBatch(s, batchId),
      );
      await withScope(t.client.db, await t.actor('admin'), (s) =>
        approveRequest(s, approvalRequestId),
      );
    };

    /** A site outside the checklist (no organisation import): the same job, the same day. */
    it('credits the people of a site that is not going live, in the same job', async () => {
      const control = await createSeededTestDatabase();
      made.push(control);
      await seedLeaveForTest(control);
      expect(
        await withScope(control.client.db, await control.actor('hradmin'), (s) =>
          accrualHeldForGoLive(s),
        ),
      ).toBe(false);
      const run = await runAccrualJob(control.client.db, { now: NOW });
      expect(run.errors).toBe(0);
      expect(run.credited).toBeGreaterThan(0);
      expect((await accrualEntries(control)).length).toBeGreaterThan(0);
    }, 300_000);

    it('holds a company going live until its opening balances are in, then credits only after their date', async () => {
      const t = await createSeededTestDatabase();
      made.push(t);
      await seedGoLiveForTest(t);
      const { filled } = await bringInCompany(t);
      const hr = await t.actor('hradmin');
      const as = <R>(work: Parameters<typeof withScope<R>>[2]) => withScope(t.client.db, hr, work);
      const emails = filled.map((s) => s.email!);
      expect(await as((s) => accrualHeldForGoLive(s))).toBe(true);

      // The job runs: it credits nothing to the imported people, who would be credited if they were not held.
      const held = await runAccrualJob(t.client.db, { now: NOW });
      expect(held.errors).toBe(0);
      expect(held.credited).toBe(0);
      expect(await accrualEntries(t)).toHaveLength(0);

      // Their opening balances then import cleanly (the ledger holds nothing yet) and are approved.
      const [el] = await t.client.db
        .select({ id: leaveTypes.id })
        .from(leaveTypes)
        .where(and(eq(leaveTypes.orgId, t.orgId), eq(leaveTypes.code, 'EL')));
      expect(el).toBeDefined();
      const first = emails.slice(0, 3);
      const bytes = await as((s) =>
        filledTemplate(
          s,
          'leave.opening',
          first.map((email, i) => ({
            'Work email': email,
            'Leave type code': 'EL',
            'Balance as of': OPENING_DATE,
            Days: 10 + i,
          })),
        ),
      );
      const batch = await as((s) =>
        uploadBatch(s, { specKey: 'leave.opening', fileName: 'opening.xlsx', bytes }),
      );
      expect(batch.status, JSON.stringify(batch.errors)).toBe('dry_run_clean');
      expect(await stateOf(t, 'leave')).not.toBe('committed');
      // Still held while the file waits for its approval.
      expect((await runAccrualJob(t.client.db, { now: NOW })).credited).toBe(0);
      await settle(t, batch.batchId);
      expect(await stateOf(t, 'leave')).toBe('committed');
      expect(await as((s) => accrualHeldForGoLive(s))).toBe(false);

      // The next run credits them, and only for periods after the opening date.
      const run = await runAccrualJob(t.client.db, { now: NOW });
      expect(run.errors).toBe(0);
      expect(run.credited).toBeGreaterThan(0);
      const credits = await accrualEntries(t);
      expect(credits.length).toBeGreaterThan(0);
      const ids = (
        await t.client.db
          .select({ id: people.id })
          .from(people)
          .where(inArray(people.workEmail, first))
      ).map((p) => p.id);
      // For a person with an opening balance, nothing on or before its date is credited again (the periods
      // before it are inside the opening); a person without one is credited from their joining as usual.
      const ofOpened = credits.filter((e) => e.leaveTypeId === el!.id && ids.includes(e.personId));
      expect(ofOpened.length).toBeGreaterThan(0);
      expect(ofOpened.every((e) => e.effectiveOn > OPENING_DATE)).toBe(true);
      const balance = async (personId: string) =>
        (
          await t.client.db
            .select({ n: sql<number>`coalesce(sum(milli_days), 0)::int` })
            .from(leaveLedgerEntries)
            .where(
              and(
                eq(leaveLedgerEntries.personId, personId),
                eq(leaveLedgerEntries.leaveTypeId, el!.id),
              ),
            )
        )[0]!.n;
      // Opening plus every credit since, none counted twice: a rerun adds nothing.
      const before = await balance(ids[0]!);
      expect(before).toBeGreaterThanOrEqual(10_000);
      expect((await runAccrualJob(t.client.db, { now: NOW })).credited).toBe(0);
      expect(await balance(ids[0]!)).toBe(before);
    }, 900_000);

    it('holds the same way until "no opening balances" is declared and approved, then credits', async () => {
      const t = await createSeededTestDatabase();
      made.push(t);
      await seedGoLiveForTest(t);
      await bringInCompany(t);
      const hr = await t.actor('hradmin');
      const as = <R>(work: Parameters<typeof withScope<R>>[2]) => withScope(t.client.db, hr, work);
      expect((await runAccrualJob(t.client.db, { now: NOW })).credited).toBe(0);
      const declared = await as((s) => declareNoOpeningBalances(s));
      expect(declared.rowCount).toBe(0);
      // Declared but not yet approved: still held.
      expect((await runAccrualJob(t.client.db, { now: NOW })).credited).toBe(0);
      await settle(t, declared.batchId);
      expect(await stateOf(t, 'leave')).toBe('committed');
      expect(
        await t.client.db
          .select()
          .from(leaveLedgerEntries)
          .where(eq(leaveLedgerEntries.kind, 'opening')),
      ).toHaveLength(0);
      const run = await runAccrualJob(t.client.db, { now: NOW });
      expect(run.errors).toBe(0);
      expect(run.credited).toBeGreaterThan(0);
    }, 900_000);
  },
);
