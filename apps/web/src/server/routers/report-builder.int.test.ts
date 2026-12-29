import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, eq } from '@solarhr/db/orm';
import {
  applications,
  auditLog,
  exitCases,
  expenseClaims,
  jobOpenings,
  leaveLedgerEntries,
  leaveRequests,
  leaveTypes,
  leaveTypeVersions,
  payrollRuns,
  people,
  sourceTypes,
  users,
  documents,
  documentVersions,
  employments,
  notifications,
  orgs,
  reportDeliveries,
  reportSchedules,
  roleAssignments,
  rolePermissions,
  roles,
  savedReports,
} from '@solarhr/db';
import {
  approveRequest,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  nextTestPhone,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import type { ObjectStore } from '@solarhr/core/storage';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  addEmployeeLogin,
  createTeamFixture,
  ist,
  pinClocks,
  seedHomeForTest,
  type TeamFixture,
} from '@solarhr/module-home/testing';
import { recordNoEarlierPay } from '@solarhr/module-opening-pay';
import { seedOpeningPay } from '@solarhr/module-opening-pay/seed';
import { addDebitAccount, lockAugust, startStory } from '@solarhr/module-payroll-outputs/testing';
import { createRun } from '@solarhr/module-payroll-run';
import {
  createBoard,
  createSaved,
  createSchedule,
  downloadDelivery,
  getBoard,
  removeSchedule,
  setScheduleStatus,
  duplicateSaved,
  exportBuilt,
  getSaved,
  listDatasets,
  listDeliveries,
  listSaved,
  listSchedules,
  removeBoard,
  removeSaved,
  runDataset,
  runSaved,
  runScheduleSweep,
  shareBoard,
  shareSaved,
  sharingChoices,
  tileData,
  updateBoard,
  updateSaved,
  updateSchedule,
  type SaveInput,
} from '@solarhr/module-reports';
import { emptyQuery, HIDDEN_WORDS, type QueryDef } from '@solarhr/module-reports/pure';
import { seedReports } from '@solarhr/module-reports/seed';
import '../report-catalogue';

/*
 * The report builder (WP-61a) against a real database: two people of different scope open the same
 * report, a schedule runs as its owner and stops when they may no longer read it, and what is taken
 * away is written down.
 */

const gate = await databaseTestGate();
const DAY = '2026-12-15';
const NOW = ist(DAY, '10:00');
/** A week on, when a weekly schedule made at NOW is due. */
const LATER = ist('2026-12-22', '10:00');
/** Full numbers the seeds invent; none may appear in anything a report returns or writes. */
const FULL_NUMBERS = /ZZZP[A-Z]\d{4}[A-Z]|9999 ?0000 ?\d{4}|1000000000\d\d|000555\d{6}/;

const query = (part: Partial<QueryDef>): QueryDef => ({ ...emptyQuery(), ...part });

describe.skipIf(!gate.available)('report builder (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let lead: Actor;
  let hr: Actor;
  let objects: TestObjectStore;

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const role = (key: string) => t.id(`role:${key}`);
  const sweep = (scheduleId: string, options: { rowLimit?: number; timeoutMs?: number } = {}) =>
    runScheduleSweep(t.client.db, {
      now: LATER,
      deps: { store: objects.store },
      scheduleIds: [scheduleId],
      ...options,
    });
  const audits = (action: string) =>
    t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, t.orgId), eq(auditLog.action, action)));
  const noticesOf = async (actor: Actor) =>
    (
      await t.client.db.select().from(notifications).where(eq(notifications.userId, actor.userId!))
    ).filter((n) => n.eventKey.startsWith('reports.'));

  /** A saved report HR made and shared with hiring managers. */
  async function shared(input: SaveInput): Promise<string> {
    const { id } = await as(hr, (s) => createSaved(s, input));
    await as(hr, (s) => shareSaved(s, { id, roleIds: [role('hiring_manager')], userIds: [] }));
    return id;
  }

  const weekly = (actor: Actor, reportId: string, format: 'csv' | 'xlsx' = 'csv') =>
    as(actor, (s) =>
      createSchedule(
        s,
        { reportId, frequency: 'weekly', weekDay: 1, at: '09:00', format },
        {
          now: NOW,
        },
      ),
    );

  async function storedText(documentId: string): Promise<string> {
    const [version] = await t.client.db
      .select({ key: documentVersions.storageKey })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId));
    const bytes = await objects.store.get(version!.key);
    return Buffer.from(bytes as Uint8Array).toString('utf8');
  }

  const deliveriesOf = (scheduleId: string) =>
    t.client.db.select().from(reportDeliveries).where(eq(reportDeliveries.scheduleId, scheduleId));

  const EMPLOYEES: SaveInput = {
    name: 'Everyone with their bank account',
    datasetId: 'people',
    query: query({ columns: ['name', 'department', 'pan', 'bank'] }),
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedHomeForTest(t);
    await seedReports(t.client.db, t.orgId);
    pinClocks(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'BLD' });
    lead = await addEmployeeLogin(t, {
      name: fx.names.lead,
      personId: fx.persons.lead,
      roleKey: 'hiring_manager',
    });
    hr = await t.actor('hradmin');
    objects = await createTestObjectStore();
  }, 300_000);
  afterAll(async () => {
    pinClocks(null);
    await objects?.cleanup();
    await t?.drop();
  });

  describe('a shared report runs as whoever opens it', () => {
    it('gives each their own rows, and leaves a hidden column out altogether', async () => {
      const id = await shared(EMPLOYEES);
      const all = await as(hr, (s) => runSaved(s, { id }, { now: NOW }));
      const mine = await as(lead, (s) => runSaved(s, { id }, { now: NOW }));
      const names = (rows: typeof all.rows) => rows.map((r) => r.name as string).sort();

      expect(names(mine.rows)).toEqual(
        (['lead', 'asha', 'bala', 'chetan'] as const).map((k) => fx.names[k]).sort(),
      );
      expect(all.rows.length).toBeGreaterThan(mine.rows.length);
      expect(all.columns.map((c) => c.key)).toEqual(['name', 'department', 'pan', 'bank']);
      // Absent, not blank: no column, no field to filter by, no key in any row.
      expect(mine.columns.map((c) => c.key)).toEqual(['name', 'department']);
      expect(mine.fields.map((f) => f.key)).not.toContain('bank');
      expect(Object.keys(mine.rows[0]!)).toEqual(['name', 'department']);
      expect(mine.dropped).toBe(false);
      expect(JSON.stringify(all)).not.toMatch(FULL_NUMBERS);
      expect((await as(lead, (s) => getSaved(s, id))).query.columns).toEqual([
        'name',
        'department',
      ]);
    });

    it('refuses a filter or a grouping on a hidden column, and keeps its value to itself', async () => {
      const id = await shared({
        name: 'Accounts with a number',
        datasetId: 'people',
        query: query({
          columns: ['name'],
          filters: [
            { field: 'bank', op: 'contains', values: ['1234'] },
            // A column they can see: its value is the owner's all the same.
            { field: 'name', op: 'contains', values: [fx.names.asha] },
          ],
        }),
      });
      await expect(as(lead, (s) => runSaved(s, { id }, { now: NOW }))).rejects.toMatchObject({
        code: 'errors.reports.hiddenColumn',
      });
      const view = await as(lead, (s) => getSaved(s, id));
      expect(view.blocked).toBe(true);
      expect(JSON.stringify(view)).not.toContain('1234');
      expect(JSON.stringify(view)).not.toContain(fx.names.asha);
      expect(view.query).toMatchObject({ columns: ['name'], filters: [], groups: [], sort: [] });
      await expect(as(lead, (s) => duplicateSaved(s, { id, name: 'Mine' }))).rejects.toMatchObject({
        code: 'errors.reports.hiddenColumn',
      });
      await expect(
        as(lead, (s) =>
          runDataset(s, { datasetId: 'people', query: query({ groups: [{ field: 'bank' }] }) }),
        ),
      ).rejects.toMatchObject({ code: 'errors.reports.hiddenColumn' });
    });

    it('is not there for someone it was not shared with, and only its owner changes it', async () => {
      const { id } = await as(hr, (s) => createSaved(s, EMPLOYEES));
      await expect(as(lead, (s) => runSaved(s, { id }))).rejects.toMatchObject({
        code: 'errors.core.notFound',
      });
      expect((await as(lead, (s) => listSaved(s))).map((r) => r.id)).not.toContain(id);
      await expect(
        as(lead, (s) => shareSaved(s, { id, roleIds: [], userIds: [lead.userId!] })),
      ).rejects.toMatchObject({ code: 'errors.core.accessDenied' });
      // A login with no right to reports has no datasets and saves nothing.
      const employee = await t.actor('employee');
      await expect(as(employee, async (s) => listDatasets(s))).resolves.toEqual([]);
      await expect(as(employee, (s) => createSaved(s, EMPLOYEES))).rejects.toMatchObject({
        code: 'errors.core.accessDenied',
      });
    });

    it('records who took which report and how many rows, without what was searched for', async () => {
      const id = await shared({
        name: 'One name',
        datasetId: 'people',
        query: query({
          columns: ['name'],
          filters: [{ field: 'name', op: 'contains', values: [fx.names.asha] }],
        }),
      });
      const file = await as(lead, (s) => exportBuilt(s, { reportId: id }, 'csv', { now: NOW }));
      expect(file.rows).toBe(1);
      expect(Buffer.from(file.base64, 'base64').toString('utf8')).toContain(fx.names.asha);
      const entry = (await audits('reports.export')).find(
        (a) => (a.metadata as { reportId?: string }).reportId === id,
      )!;
      expect(entry.actorUserId).toBe(lead.userId);
      expect(entry.metadata).toMatchObject({ rows: 1, format: 'csv', dataset: 'people' });
      // The whole row, its running number (a BigInt) included.
      expect(
        JSON.stringify(entry, (_key, v: unknown) => (typeof v === 'bigint' ? String(v) : v)),
      ).not.toContain(fx.names.asha);
    });
  });

  describe('a scheduled report runs with its owner’s rights', () => {
    it('delivers the owner’s own rows, tells them, and writes it down', async () => {
      const id = await shared(EMPLOYEES);
      const { id: scheduleId } = await weekly(lead, id);
      expect((await as(hr, (s) => listSchedules(s))).map((x) => x.id)).not.toContain(scheduleId);

      expect(await sweep(scheduleId)).toMatchObject({ delivered: 1, failed: 0 });
      const [delivery] = await deliveriesOf(scheduleId);
      expect(delivery).toMatchObject({ status: 'ready', rowCount: 4, truncated: false });
      const text = await storedText(delivery!.documentId!);
      expect(text).toContain(fx.names.asha);
      // The lead's file: the director is not in their team, and bank is not their column.
      expect(text).not.toContain(fx.names.director);
      expect(text).not.toContain('Bank account');
      expect((await noticesOf(lead)).map((n) => n.title)).toContain(`${EMPLOYEES.name} is ready`);
      expect(await noticesOf(hr)).toEqual([]);
      const [entry] = (await audits('reports.delivery')).filter(
        (a) => (a.metadata as { scheduleId?: string }).scheduleId === scheduleId,
      );
      expect(entry!.actorUserId).toBe(lead.userId);
      expect(entry!.metadata).toMatchObject({ rows: 4, reportId: id });
      // Not due again for a week: a second pass sends nothing.
      expect(await sweep(scheduleId)).toMatchObject({ delivered: 0, failed: 0 });

      // Only its owner takes the file.
      await expect(
        as(hr, (s) =>
          downloadDelivery(s, { id: delivery!.id }, { deps: { store: objects.store } }),
        ),
      ).rejects.toMatchObject({ code: 'errors.core.notFound' });
      const link = await as(lead, (s) =>
        downloadDelivery(s, { id: delivery!.id }, { now: LATER, deps: { store: objects.store } }),
      );
      expect(link.fileName).toMatch(/\.csv$/);
    });

    it('says on the first line, and in the message, when the file is short', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Short file' });
      const { id: scheduleId } = await weekly(lead, id);
      await sweep(scheduleId, { rowLimit: 2 });
      const [delivery] = await deliveriesOf(scheduleId);
      expect(delivery).toMatchObject({ truncated: true, rowCount: 2 });
      const [first] = (await storedText(delivery!.documentId!)).replace('\uFEFF', '').split('\r\n');
      expect(first).toContain('Not the whole report');
      expect(
        (await noticesOf(lead)).find((n) => n.title === 'Short file is ready')!.body,
      ).toContain('Not the whole report');
    });

    it('delivers no rows when it times out, and says so', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Slow report' });
      const { id: scheduleId } = await weekly(lead, id);
      expect(await sweep(scheduleId, { timeoutMs: 0 })).toMatchObject({ failed: 1 });
      const [delivery] = await deliveriesOf(scheduleId);
      expect(delivery).toMatchObject({ errorCode: 'timeout', status: 'failed', rowCount: 0 });
      const text = await storedText(delivery!.documentId!);
      expect(text).toContain('took too long');
      expect(text).not.toContain(fx.names.asha);
      const [schedule] = await t.client.db
        .select()
        .from(reportSchedules)
        .where(eq(reportSchedules.id, scheduleId));
      expect(schedule!.status).toBe('active');
    });

    it('delivers nothing, pauses and says why once the owner may no longer read it', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Lost access' });
      const { id: scheduleId } = await weekly(lead, id);
      const held = await t.client.db
        .select()
        .from(roleAssignments)
        .where(
          and(
            eq(roleAssignments.userId, lead.userId!),
            eq(roleAssignments.roleId, role('hiring_manager')),
          ),
        );
      await t.client.db
        .delete(roleAssignments)
        .where(
          and(
            eq(roleAssignments.userId, lead.userId!),
            eq(roleAssignments.roleId, role('hiring_manager')),
          ),
        );
      try {
        expect(await sweep(scheduleId)).toMatchObject({ delivered: 0, failed: 1 });
        const [delivery] = await deliveriesOf(scheduleId);
        expect(delivery).toMatchObject({ errorCode: 'noAccess', documentId: null });
        const [schedule] = await t.client.db
          .select()
          .from(reportSchedules)
          .where(eq(reportSchedules.id, scheduleId));
        expect(schedule).toMatchObject({ status: 'paused', pausedReason: 'noAccess' });
        expect((await noticesOf(lead)).map((n) => n.title)).toContain(
          'Your scheduled report was not delivered',
        );
      } finally {
        await t.client.db.insert(roleAssignments).values(held);
      }
    });

    it('delivers nothing for an owner who has left, and tells an administrator', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Left behind' });
      const { id: scheduleId } = await weekly(lead, id);
      const job = and(eq(employments.orgId, t.orgId), eq(employments.personId, fx.persons.lead));
      await t.client.db.update(employments).set({ endDate: '2026-12-16' }).where(job);
      try {
        expect(await sweep(scheduleId)).toMatchObject({ delivered: 0, failed: 1 });
        const [delivery] = await deliveriesOf(scheduleId);
        expect(delivery).toMatchObject({ errorCode: 'ownerGone', documentId: null });
        expect((await noticesOf(await t.actor('admin'))).map((n) => n.title)).toContain(
          'A scheduled report has stopped',
        );
        expect((await noticesOf(lead)).map((n) => n.title)).not.toContain(
          'Left behind was not delivered',
        );
        await expect(
          t.client.db.select().from(documents).where(eq(documents.title, 'Left behind')),
        ).resolves.toEqual([]);
      } finally {
        await t.client.db.update(employments).set({ endDate: null }).where(job);
      }
    });

    it('keeps the delivery list to its owner', async () => {
      const mine = await as(lead, (s) => listDeliveries(s, {}, { now: LATER }));
      expect(mine.length).toBeGreaterThan(0);
      expect(await as(hr, (s) => listDeliveries(s))).toEqual([]);
    });
  });

  describe('a dashboard shares no report', () => {
    it('shows a tile only to someone who may open its report', async () => {
      const open = await shared({
        name: 'By department',
        datasetId: 'people',
        query: query({ groups: [{ field: 'department' }] }),
      });
      const closed = (await as(hr, (s) => createSaved(s, { ...EMPLOYEES, name: 'Not shared' }))).id;
      const { id: boardId } = await as(hr, (s) =>
        createBoard(s, {
          name: 'People',
          tiles: [
            { key: 'a', reportId: open, kind: 'number', title: 'People' },
            { key: 'b', reportId: closed, kind: 'table', title: 'Secret title' },
          ],
        }),
      );
      await as(hr, (s) =>
        shareBoard(s, { id: boardId, roleIds: [role('hiring_manager')], userIds: [] }),
      );
      const tile = (actor: Actor, key: string) =>
        as(actor, (s) => tileData(s, { boardId, key }, { now: NOW }));
      await expect(tile(lead, 'a')).resolves.toMatchObject({ status: 'ok', value: 4 });
      expect(((await tile(hr, 'a')) as { value: number }).value).toBeGreaterThan(4);
      await expect(tile(lead, 'b')).resolves.toEqual({ status: 'not_shared' });
    });
  });

  describe('nothing goes missing without a word', () => {
    const storeWith = (change: Partial<ObjectStore>): ObjectStore =>
      Object.assign(Object.create(objects.store) as ObjectStore, change);
    const scheduleRow = async (id: string) =>
      (await t.client.db.select().from(reportSchedules).where(eq(reportSchedules.id, id)))[0]!;

    it('delivers a report whose name the notification guard refuses, without the name', async () => {
      for (const name of ['Salary register 2026', 'Employee code list 2026']) {
        const id = await shared({ ...EMPLOYEES, name });
        const { id: scheduleId } = await weekly(lead, id);
        expect(await sweep(scheduleId)).toMatchObject({ delivered: 1, failed: 0 });
        expect((await deliveriesOf(scheduleId))[0]).toMatchObject({
          status: 'ready',
          reportName: name,
        });
      }
      const titles = (await noticesOf(lead)).map((n) => n.title);
      expect(titles.filter((x) => x === 'Your scheduled report is ready')).toHaveLength(2);
    });

    it('records a failed delivery and logs it, whatever went wrong, and does not spin', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Store is down' });
      const { id: scheduleId } = await weekly(lead, id);
      const lines: string[] = [];
      const result = await runScheduleSweep(t.client.db, {
        now: LATER,
        scheduleIds: [scheduleId],
        log: (line) => lines.push(line),
        deps: {
          store: storeWith({
            put: async () => {
              throw new Error(`no room for ${fx.names.asha}`);
            },
          }),
        },
      });
      expect(result).toMatchObject({ delivered: 0, failed: 1 });
      expect((await deliveriesOf(scheduleId))[0]).toMatchObject({
        status: 'failed',
        errorCode: 'failed',
        documentId: null,
      });
      expect((await scheduleRow(scheduleId)).nextRunAt > LATER).toBe(true);
      expect(lines.join('\n')).toContain(scheduleId);
      expect(lines.join('\n')).not.toContain(fx.names.asha);
    });

    it('keeps a time the owner chose while a run was going', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Changed under way' });
      const { id: scheduleId } = await weekly(lead, id);
      await runScheduleSweep(t.client.db, {
        now: LATER,
        scheduleIds: [scheduleId],
        deps: {
          store: storeWith({
            put: async (...args) => {
              await as(lead, (s) =>
                updateSchedule(
                  s,
                  { id: scheduleId, frequency: 'daily', at: '18:00', format: 'csv' },
                  { now: LATER },
                ),
              );
              await objects.store.put(...args);
            },
          }),
        },
      });
      const row = await scheduleRow(scheduleId);
      expect(row.nextRunAt).toEqual(ist('2026-12-22', '18:00'));
      expect(row.claimedAt).toBeNull();
    });

    it('runs the latest slot after a stop and lists the ones missed', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'After a stop' });
      const { id: scheduleId } = await weekly(lead, id);
      await runScheduleSweep(t.client.db, {
        now: ist('2027-01-05', '10:00'),
        scheduleIds: [scheduleId],
        deps: { store: objects.store },
      });
      const rows = await deliveriesOf(scheduleId);
      expect(rows.map((r) => r.errorCode ?? r.status).sort()).toEqual([
        'missed',
        'missed',
        'ready',
      ]);
    });

    it('lists a schedule and its history after the report is gone', async () => {
      const { id } = await as(lead, (s) => createSaved(s, { ...EMPLOYEES, name: 'Short lived' }));
      const { id: scheduleId } = await weekly(lead, id);
      await sweep(scheduleId);
      await as(lead, (s) => removeSaved(s, id));
      await runScheduleSweep(t.client.db, {
        now: ist('2026-12-29', '10:00'),
        scheduleIds: [scheduleId],
        deps: { store: objects.store },
      });
      const mine = await as(lead, (s) => listSchedules(s));
      expect(mine.find((x) => x.id === scheduleId)).toMatchObject({
        status: 'paused',
        pausedReason: 'reportGone',
      });
      const history = (await as(lead, (s) => listDeliveries(s, {}, { now: LATER }))).filter(
        (x) => x.reportId === id,
      );
      expect(history.length).toBeGreaterThan(0);
      expect(history.every((x) => !x.hasFile)).toBe(true);
    });

    it('logs and counts a file it cannot remove', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Old file' });
      const { id: scheduleId } = await weekly(lead, id);
      await sweep(scheduleId);
      await t.client.db
        .update(reportDeliveries)
        .set({ expiresAt: NOW })
        .where(eq(reportDeliveries.scheduleId, scheduleId));
      const lines: string[] = [];
      const result = await runScheduleSweep(t.client.db, {
        now: LATER,
        scheduleIds: [scheduleId],
        log: (line) => lines.push(line),
        deps: {
          store: storeWith({
            delete: async () => {
              throw new Error('refused');
            },
          }),
        },
      });
      expect(result.removalFailed).toBeGreaterThan(0);
      expect(lines.some((l) => l.includes('removing a file'))).toBe(true);
    });

    it('records nothing, and tries again, when a message cannot be sent', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Salary register 2027' });
      const { id: scheduleId } = await weekly(lead, id);
      const mine = eq(users.id, lead.userId!);
      await t.client.db.update(users).set({ status: 'disabled' }).where(mine);
      await t.client.pool.query(`
        create function test_no_notices() returns trigger language plpgsql as
          $$ begin raise exception 'notices are down'; end $$;
        create trigger test_no_notices before insert on notifications
          for each row execute function test_no_notices();`);
      const lines: string[] = [];
      try {
        const result = await runScheduleSweep(t.client.db, {
          now: LATER,
          scheduleIds: [scheduleId],
          log: (line) => lines.push(line),
          deps: { store: objects.store },
        });
        expect(result).toMatchObject({ failed: 1 });
        // Not paused and not recorded: an administrator has not been told.
        expect((await scheduleRow(scheduleId)).status).toBe('active');
        expect(await deliveriesOf(scheduleId)).toEqual([]);
        expect(lines.join('\n')).toContain(scheduleId);
        expect(lines.join('\n')).toMatch(/ at=(packages|apps)\/\S+:\d+/);
      } finally {
        await t.client.pool.query(`
          drop trigger test_no_notices on notifications;
          drop function test_no_notices();`);
      }
      try {
        // The claim goes stale after a quarter of an hour, and the run is taken again.
        await runScheduleSweep(t.client.db, {
          now: ist('2026-12-22', '10:30'),
          scheduleIds: [scheduleId],
          deps: { store: objects.store },
        });
        expect(await scheduleRow(scheduleId)).toMatchObject({
          status: 'paused',
          pausedReason: 'ownerGone',
        });
        // No file was ever made and the name is refused by the guard: it is still said whose.
        const told = (await noticesOf(await t.actor('admin'))).map((n) => n.body);
        expect(told.some((body) => body.includes(`a scheduled report of ${fx.names.lead}`))).toBe(
          true,
        );
      } finally {
        await t.client.db.update(users).set({ status: 'active' }).where(mine);
      }
    });

    it('never pushes a file off the delivery list with times that were missed', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Long stop' });
      const { id: scheduleId } = await weekly(lead, id);
      await sweep(scheduleId);
      const [delivered] = await deliveriesOf(scheduleId);
      await t.client.db.insert(reportDeliveries).values(
        Array.from({ length: 40 }, (_x, i) => ({
          orgId: t.orgId,
          ownerId: lead.userId!,
          scheduleId,
          reportId: id,
          reportName: 'Long stop',
          status: 'failed',
          format: 'csv',
          errorCode: 'missed',
          ranAt: new Date(LATER.getTime() + (i + 1) * 60_000),
        })),
      );
      const listed = await as(lead, (s) => listDeliveries(s, { reportId: id }, { now: LATER }));
      expect(listed.map((d) => d.id)).toContain(delivered!.id);
      expect(listed.filter((d) => d.errorCode === 'missed')).toHaveLength(30);
    });

    it('will not save over, or quietly narrow, a report whose column is now hidden', async () => {
      const [made] = await t.client.db
        .insert(roles)
        .values({ orgId: t.orgId, key: 'sees_accounts', name: 'Sees accounts' })
        .returning({ id: roles.id });
      await t.client.db
        .insert(rolePermissions)
        .values({ orgId: t.orgId, roleId: made!.id, permission: 'people.bank.read' });
      await t.client.db.insert(roleAssignments).values({
        orgId: t.orgId,
        userId: lead.userId!,
        roleId: made!.id,
        scopeType: 'all',
        effectiveFrom: '2024-04-01',
      });
      const withBank = await loadActor(t.client.db, { orgId: t.orgId, userId: lead.userId! });
      const save = (name: string, part: Partial<QueryDef>) =>
        as(withBank, (s) =>
          createSaved(s, {
            name,
            datasetId: 'people',
            query: query({ columns: ['name'], ...part }),
          }),
        );
      const filtered = await save('With accounts', {
        filters: [{ field: 'bank', op: 'is_not_empty', values: [] }],
      });
      const shown = await save('Accounts column', { columns: ['name', 'bank'] });
      await t.client.db.delete(roleAssignments).where(eq(roleAssignments.roleId, made!.id));

      const view = await as(lead, (s) => getSaved(s, filtered.id));
      expect(view).toMatchObject({ blocked: true, removed: ['Filter on Bank account'] });
      await expect(
        as(lead, (s) =>
          updateSaved(s, { id: filtered.id, name: 'With accounts', query: view.query }),
        ),
      ).rejects.toMatchObject({ code: 'errors.reports.blocked' });
      const [stored] = await t.client.db
        .select()
        .from(savedReports)
        .where(eq(savedReports.id, filtered.id));
      expect((stored!.query as unknown as QueryDef).filters).toHaveLength(1);

      const narrower = await as(lead, (s) => getSaved(s, shown.id));
      expect(narrower).toMatchObject({ blocked: false, removed: ['Column Bank account'] });
      const change = { id: shown.id, name: 'Accounts column', query: narrower.query };
      await expect(as(lead, (s) => updateSaved(s, change))).rejects.toMatchObject({
        code: 'errors.reports.confirmRemoved',
      });
      await as(lead, (s) => updateSaved(s, { ...change, confirmRemoved: narrower.removed }));
      expect((await as(lead, (s) => getSaved(s, shown.id))).removed).toEqual([]);
    });

    it('refuses dates the records cannot be read for, and pauses a report that no longer fits', async () => {
      await expect(
        as(hr, (s) =>
          createSaved(s, {
            name: 'A year of days',
            datasetId: 'attendance_days',
            query: query({ period: { from: '2026-01-01', to: '2026-12-01' } }),
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.reports.period' });

      const id = await shared({ ...EMPLOYEES, name: 'Column went' });
      const { id: scheduleId } = await weekly(lead, id);
      await t.client.db
        .update(savedReports)
        .set({ query: query({ columns: ['name', 'shoe_size'] }) })
        .where(eq(savedReports.id, id));
      await sweep(scheduleId);
      expect(await scheduleRow(scheduleId)).toMatchObject({
        status: 'paused',
        pausedReason: 'columnGone',
      });
      expect((await deliveriesOf(scheduleId))[0]).toMatchObject({ errorCode: 'columnGone' });
    });

    it('says people who left are not in past attendance', async () => {
      const result = await as(hr, (s) =>
        runDataset(
          s,
          { datasetId: 'attendance_days', query: query({ period: { preset: 'last_month' } }) },
          { now: NOW },
        ),
      );
      expect(result.notes.join(' ')).toContain('have left');
    });

    it('shows no figure on a tile rather than a zero or a different one', async () => {
      const leave: SaveInput = {
        name: 'Leave by type',
        datasetId: 'leave_requests',
        query: query({ groups: [{ field: 'type' }], sums: ['days'] }),
      };
      const reportId = await shared(leave);
      const { id: boardId } = await as(lead, (s) =>
        createBoard(s, {
          name: 'Days',
          tiles: [{ key: 'a', reportId, kind: 'number', title: 'Days', measure: 'sum_days' }],
        }),
      );
      const tile = () => as(lead, (s) => tileData(s, { boardId, key: 'a' }, { now: NOW }));
      // The team has asked for no leave: nothing to total is empty, not nought.
      await expect(tile()).resolves.toMatchObject({ status: 'ok', value: null });
      await as(hr, (s) =>
        updateSaved(s, { id: reportId, name: leave.name, query: query({ columns: ['name'] }) }),
      );
      await expect(tile()).resolves.toEqual({ status: 'measure_gone' });
      await as(lead, (s) => updateBoard(s, { id: boardId, name: 'Days', tiles: [] }));
    });
  });

  describe('only its owner, at the database too', () => {
    it('refuses another’s schedule and dashboard, by service and by row-level policy', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Owner only' });
      const { id: scheduleId } = await weekly(lead, id);
      for (const attempt of [
        (s: ScopedSession) => setScheduleStatus(s, { id: scheduleId, status: 'paused' }),
        (s: ScopedSession) => removeSchedule(s, scheduleId),
        (s: ScopedSession) =>
          updateSchedule(s, { id: scheduleId, frequency: 'daily', at: '08:00', format: 'csv' }),
      ]) {
        await expect(as(hr, attempt)).rejects.toMatchObject({ code: 'errors.core.notFound' });
      }
      // The policy itself, with no service in front of it.
      await expect(
        as(hr, (s) =>
          s.tx.select().from(reportSchedules).where(eq(reportSchedules.id, scheduleId)),
        ),
      ).resolves.toEqual([]);
      await expect(
        as(hr, (s) =>
          s.tx
            .delete(reportSchedules)
            .where(eq(reportSchedules.id, scheduleId))
            .returning({ id: reportSchedules.id }),
        ),
      ).resolves.toEqual([]);
      const { id: boardId } = await as(hr, (s) => createBoard(s, { name: 'Private', tiles: [] }));
      await expect(as(lead, (s) => getBoard(s, boardId))).rejects.toMatchObject({
        code: 'errors.core.notFound',
      });
    });

    it('keeps a delivery to its owner at the database too', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Delivery rows' });
      const { id: scheduleId } = await weekly(lead, id);
      await sweep(scheduleId);
      const theirs = eq(reportDeliveries.scheduleId, scheduleId);
      await expect(
        as(lead, (s) => s.tx.select().from(reportDeliveries).where(theirs)),
      ).resolves.toHaveLength(1);
      await expect(
        as(hr, (s) => s.tx.select().from(reportDeliveries).where(theirs)),
      ).resolves.toEqual([]);
      await expect(
        as(hr, (s) =>
          s.tx
            .update(reportDeliveries)
            .set({ status: 'expired' })
            .where(theirs)
            .returning({ id: reportDeliveries.id }),
        ),
      ).resolves.toEqual([]);
    });

    it('lets nobody but the owner change a report or a dashboard, one who may share included', async () => {
      const director = await t.actor('director');
      const roleIds = [role('director')];
      const { id } = await as(hr, (s) => createSaved(s, { ...EMPLOYEES, name: 'For directors' }));
      await as(hr, (s) => shareSaved(s, { id, roleIds, userIds: [] }));
      const { id: boardId } = await as(hr, (s) =>
        createBoard(s, { name: 'For directors', tiles: [] }),
      );
      await as(hr, (s) => shareBoard(s, { id: boardId, roleIds, userIds: [] }));
      await expect(as(director, (s) => getBoard(s, boardId))).resolves.toMatchObject({
        mine: false,
        canShare: false,
      });
      for (const attempt of [
        (s: ScopedSession) =>
          updateSaved(s, { id, name: 'Theirs now', query: query({ columns: ['name'] }) }),
        (s: ScopedSession) => removeSaved(s, id),
        (s: ScopedSession) => shareSaved(s, { id, roleIds: [], userIds: [] }),
        (s: ScopedSession) => updateBoard(s, { id: boardId, name: 'Theirs now', tiles: [] }),
        (s: ScopedSession) => shareBoard(s, { id: boardId, roleIds: [], userIds: [] }),
        (s: ScopedSession) => removeBoard(s, boardId),
      ]) {
        await expect(as(director, attempt)).rejects.toMatchObject({ code: 'errors.core.notFound' });
      }
    });

    it('never tells a schedule’s owner a name given after the report was taken back', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'Team list' });
      const { id: scheduleId } = await weekly(lead, id);
      await sweep(scheduleId);
      await as(hr, (s) => shareSaved(s, { id, roleIds: [], userIds: [] }));
      await as(hr, (s) => updateSaved(s, { id, name: 'Redundancy list', query: EMPLOYEES.query }));
      await runScheduleSweep(t.client.db, {
        now: ist('2026-12-29', '10:00'),
        scheduleIds: [scheduleId],
        deps: { store: objects.store },
      });
      const told = JSON.stringify([
        await as(lead, (s) => listSchedules(s)),
        await as(lead, (s) => listDeliveries(s, {}, { now: LATER })),
        (await noticesOf(lead)).map((n) => [n.title, n.body]),
      ]);
      expect(told).not.toContain('Redundancy list');
      expect(told).toContain('Team list was not delivered');
    });

    it('does not let a weekly or monthly schedule be stored without its day', async () => {
      const id = await shared({ ...EMPLOYEES, name: 'No day' });
      const { id: scheduleId } = await weekly(lead, id);
      for (const change of [{ weekDay: null }, { frequency: 'monthly', monthDay: null }]) {
        await expect(
          t.client.db.update(reportSchedules).set(change).where(eq(reportSchedules.id, scheduleId)),
        ).rejects.toThrow();
      }
    });
  });

  describe('pay figures', () => {
    let runsOnly: Actor;
    let runsRole: string;
    /** The company the payroll story pays. */
    let paidEntity: string;

    beforeAll(async () => {
      await seedOpeningPay(t.client.db, t.orgId);
      const story = await startStory(t, { prefix: 'BPA' });
      const stated = await as(story.preparer, (s) =>
        recordNoEarlierPay(s, {
          personIds: (['director', 'head', 'lead', 'asha', 'bala', 'dev'] as const).map(
            (key) => story.team.fx.persons[key],
          ),
          reason: 'The company began paying here in August.',
          before: '2026-08',
        }),
      );
      await as(story.verifier, (s) =>
        approveRequest(s, stated.approvalRequestId, { comment: null }),
      );
      await addDebitAccount(story);
      await lockAugust(story);
      paidEntity = story.team.fx.entityId;
      // September is made and not computed: its people have no figures yet.
      await as(story.preparer, (s) =>
        createRun(s, {
          payGroupId: story.team.payGroupId,
          kind: 'regular',
          month: '2026-09',
        }),
      );
      pinClocks(() => NOW);

      // Someone who may open pay runs and reports, and may not see amounts.
      const [made] = await t.client.db
        .insert(roles)
        .values({ orgId: t.orgId, key: 'runs_only', name: 'Runs without amounts' })
        .returning({ id: roles.id });
      await t.client.db
        .insert(rolePermissions)
        .values(
          [
            'reports.report.read',
            'reports.report.export',
            'reports.saved.manage',
            'payroll.run.read',
          ].map((permission) => ({ orgId: t.orgId, roleId: made!.id, permission })),
        );
      await t.client.db.insert(roleAssignments).values({
        orgId: t.orgId,
        userId: t.userId('hrexec'),
        roleId: made!.id,
        scopeType: 'all',
        effectiveFrom: '2024-04-01',
      });
      runsOnly = await t.actor('hrexec');
      runsRole = made!.id;
    }, 300_000);

    const reveals = async (reportId: string) =>
      (await audits('reveal')).filter((a) => a.entityId === reportId);

    it('reads the same to a viewer without pay access, with a hidden total or without it', async () => {
      const payroll = await t.actor('admin');
      const make = async (name: string, sums: string[]) => {
        const { id } = await as(payroll, (s) =>
          createSaved(s, {
            name,
            datasetId: 'pay_runs',
            query: query({ groups: [{ field: 'entity' }], sums }),
          }),
        );
        await as(payroll, (s) => shareSaved(s, { id, roleIds: [runsRole], userIds: [] }));
        return id;
      };
      const withPay = await make('Runs by company, with net', ['net']);
      const without = await make('Runs by company', []);
      const open = (id: string) => as(runsOnly, (s) => runSaved(s, { id }, { now: NOW }));
      const a = await open(withPay);
      const b = await open(without);
      expect(a.total).toBeGreaterThan(0);
      expect({ ...a, name: '' }).toEqual({ ...b, name: '' });
      for (const key of ['gross', 'net']) {
        expect(a.fields.map((f) => f.key)).not.toContain(key);
        expect(JSON.stringify([a.columns, a.rows, a.query])).not.toContain(`"${key}"`);
      }
      expect(await reveals(withPay)).toEqual([]);
    });

    it('writes one reveal for a run that uses amounts, the same for a look, a file and a delivery', async () => {
      const payroll = await t.actor('admin');
      const { id } = await as(payroll, (s) =>
        createSaved(s, {
          name: 'Pay lines of August',
          datasetId: 'pay_lines',
          query: query({
            columns: ['name', 'component', 'amount'],
            period: { from: '2026-08-01', to: '2026-08-31' },
          }),
        }),
      );
      const look = await as(payroll, (s) => runSaved(s, { id }, { now: NOW }));
      expect(look.total).toBeGreaterThan(5);
      expect(look.rows.every((r) => r.amount !== HIDDEN_WORDS)).toBe(true);
      expect(await reveals(id)).toHaveLength(1);
      const file = await as(payroll, (s) => exportBuilt(s, { reportId: id }, 'xlsx', { now: NOW }));
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(Buffer.from(file.base64, 'base64') as never);
      // The heading, the rows, and a first line when something is left out.
      expect(book.worksheets[0]!.rowCount).toBe(look.total + (look.notes.length > 0 ? 2 : 1));
      expect(await reveals(id)).toHaveLength(2);
      const { id: scheduleId } = await weekly(payroll, id);
      expect(await sweep(scheduleId)).toMatchObject({ delivered: 1 });
      const entries = await reveals(id);
      expect(entries).toHaveLength(3);
      for (const entry of entries) {
        expect(entry.actorUserId).toBe(payroll.userId);
        expect(entry.metadata).toEqual({
          kind: 'salary',
          dataset: 'pay_lines',
          columns: ['component', 'amount'],
          rows: look.total,
        });
      }
      // A run not yet computed is said to be missing, not left out of the totals in silence.
      const september = await as(payroll, (s) =>
        runDataset(s, {
          datasetId: 'pay_lines',
          query: query({
            columns: ['name', 'amount'],
            period: { from: '2026-09-01', to: '2026-09-30' },
          }),
        }),
      );
      expect(september.notes.join(' ')).toContain('no calculated pay');

      // The pay dataset is not offered to someone without pay access.
      expect((await as(runsOnly, async (s) => listDatasets(s))).map((d) => d.id)).not.toContain(
        'pay_lines',
      );
      await expect(as(runsOnly, (s) => runSaved(s, { id }))).rejects.toMatchObject({
        code: 'errors.core.notFound',
      });
    });

    describe('the rest of the access rules', () => {
      /** Every right some dataset asks for. */
      const RIGHTS = [
        'reports.report.read',
        'reports.report.export',
        'reports.saved.manage',
        'people.profile.read',
        'org.position.read',
        'org.person.read',
        'attendance.record.read',
        'leave.request.read',
        'leave.balance.read',
        'recruitment.requisition.read',
        'recruitment.application.read',
        'payroll.run.read',
        'payroll.result.read',
        'expenses.claim.read',
        'offboarding.case.read',
      ];
      const DATASETS = [
        'attendance_days',
        'candidates',
        'claims',
        'exits',
        'leave_balances',
        'leave_requests',
        'pay_lines',
        'pay_runs',
        'people',
        'positions',
        'requisitions',
      ];

      type Scope = { scopeType: 'all' | 'entity' | 'department' | 'team'; scopeRef?: string };
      let made = 0;

      /** Gives a user a new role with these rights; returns how to take it back. */
      async function give(userId: string, permissions: string[], scope: Scope) {
        made += 1;
        const [role] = await t.client.db
          .insert(roles)
          .values({ orgId: t.orgId, key: `test_${made}`, name: `Test role ${made}` })
          .returning({ id: roles.id });
        await t.client.db
          .insert(rolePermissions)
          .values(
            permissions.map((permission) => ({ orgId: t.orgId, roleId: role!.id, permission })),
          );
        await t.client.db.insert(roleAssignments).values({
          orgId: t.orgId,
          userId,
          roleId: role!.id,
          effectiveFrom: '2024-04-01',
          ...scope,
        });
        return () =>
          t.client.db.delete(roleAssignments).where(eq(roleAssignments.roleId, role!.id));
      }

      /** A new staff login with exactly these grants. */
      async function login(...grants: [string[], Scope][]): Promise<Actor> {
        const id = randomUUID();
        await t.client.db.insert(users).values({
          id,
          orgId: t.orgId,
          name: 'Tara Demo-Tester',
          email: `${id}@demo.solarhr.test`,
          emailVerified: true,
          phoneNumber: await nextTestPhone(t.client.pool),
          phoneNumberVerified: true,
          userType: 'staff',
        });
        for (const [permissions, scope] of grants) await give(id, permissions, scope);
        return loadActor(t.client.db, { orgId: t.orgId, userId: id });
      }

      const everything = () => login([RIGHTS, { scopeType: 'all' }]);
      const askFor = (actor: Actor, datasetId: string, part: Partial<QueryDef> = {}) =>
        as(actor, (s) => runDataset(s, { datasetId, query: query(part) }, { now: NOW }));
      const AUGUST = { period: { from: '2026-08-01', to: '2026-08-31' } };

      const leaveOn = async (personId: string, date: string) => {
        const [version] = await t.client.db
          .select({ id: leaveTypeVersions.id, typeId: leaveTypeVersions.leaveTypeId })
          .from(leaveTypeVersions)
          .where(eq(leaveTypeVersions.orgId, t.orgId))
          .limit(1);
        await t.client.db.insert(leaveRequests).values({
          orgId: t.orgId,
          personId,
          leaveTypeId: version!.typeId,
          leaveTypeVersionId: version!.id,
          fromDate: date,
          toDate: date,
          milliDays: 1000,
          reason: 'Invented for the report builder tests.',
          status: 'approved',
          legalEntityId: fx.entityId,
          departmentId: fx.departmentId,
        });
      };

      beforeAll(async () => {
        const db = t.client.db;
        const place = { legalEntityId: fx.entityId, departmentId: fx.departmentId };
        await leaveOn(fx.persons.asha, '2026-12-01');

        const paidLeave = (
          await db
            .select({ id: leaveTypes.id, category: leaveTypes.category })
            .from(leaveTypes)
            .where(eq(leaveTypes.orgId, t.orgId))
        ).find((x) => x.category !== 'unpaid')!;
        await db.insert(leaveLedgerEntries).values({
          orgId: t.orgId,
          personId: fx.persons.asha,
          leaveTypeId: paidLeave.id,
          kind: 'opening',
          milliDays: 2000,
          effectiveOn: '2026-04-01',
          sourceType: 'opening',
          idempotencyKey: 'report-builder-test',
          ...place,
        });

        const [opening] = await db
          .select({ id: jobOpenings.id, requisitionId: jobOpenings.requisitionId })
          .from(jobOpenings)
          .where(eq(jobOpenings.orgId, t.orgId))
          .limit(1);
        const [source] = await db
          .select({ id: sourceTypes.id })
          .from(sourceTypes)
          .where(eq(sourceTypes.orgId, t.orgId))
          .limit(1);
        await db.insert(applications).values({
          orgId: t.orgId,
          number: 'APP/TEST/0001',
          openingId: opening!.id,
          requisitionId: opening!.requisitionId,
          fullName: 'Chitra Demo-Candidate',
          phone: await nextTestPhone(t.client.pool),
          sourceTypeId: source!.id,
          consentPurpose: 'recruitment',
          consentText: 'Invented consent.',
          consentVersion: '1',
          consentMethod: 'online',
          consentedAt: NOW,
          ...place,
        });

        // A claim starts as a draft (the table's own guard), then is sent.
        const [claim] = await db
          .insert(expenseClaims)
          .values({
            orgId: t.orgId,
            personId: fx.persons.asha,
            purpose: 'Invented site visit',
            raisedBy: lead.userId!,
            ...place,
          })
          .returning({ id: expenseClaims.id });
        await db
          .update(expenseClaims)
          .set({ status: 'submitted' })
          .where(eq(expenseClaims.id, claim!.id));

        const [job] = await db
          .select({ id: employments.id })
          .from(employments)
          .where(eq(employments.personId, fx.persons.bala));
        await db.insert(exitCases).values({
          orgId: t.orgId,
          personId: fx.persons.bala,
          employmentId: job!.id,
          reason: 'resignation',
          origin: 'hr',
          stage: 'pending',
          raisedOn: '2026-12-01',
          noticeStart: '2026-12-01',
          proposedLastDay: '2026-12-31',
          ...place,
        });

        // A July run of a second company, for those who see one company's amounts only.
        const [group] = await db.select().from(payrollRuns).where(eq(payrollRuns.orgId, t.orgId));
        await db.insert(payrollRuns).values({
          orgId: t.orgId,
          payGroupId: group!.payGroupId,
          legalEntityId: fx.entityId,
          periodFrom: '2026-07-01',
          periodTo: '2026-07-31',
          payDate: '2026-07-31',
        });
      }, 120_000);

      it('gives each dataset to those with its right, in their own companies only', async () => {
        const all = await everything();
        const elsewhere = await login([RIGHTS, { scopeType: 'entity', scopeRef: randomUUID() }]);
        const bare = await login([['reports.report.read'], { scopeType: 'all' }]);
        expect((await as(all, async (s) => listDatasets(s))).map((d) => d.id).sort()).toEqual(
          DATASETS,
        );
        for (const id of DATASETS) {
          const part = id === 'pay_lines' ? AUGUST : {};
          expect((await askFor(all, id, part)).total, id).toBeGreaterThan(0);
          expect((await askFor(elsewhere, id, part)).total, id).toBe(0);
          await expect(askFor(bare, id, part), id).rejects.toMatchObject({
            code: 'errors.core.accessDenied',
          });
          await expect(askFor(await t.actor('employee'), id, part), id).rejects.toMatchObject({
            code: 'errors.core.accessDenied',
          });
        }
      });

      it('says when a pay run adds nothing to a total because it is not calculated', async () => {
        const all = await everything();
        const byMonth = await askFor(all, 'pay_runs', {
          groups: [{ field: 'month', by: 'month' }],
          sums: ['net'],
        });
        expect(byMonth.notes.join(' ')).toContain('no calculated totals');
        // A report that totals no pay is missing nothing.
        const counted = await askFor(all, 'pay_runs', { groups: [{ field: 'entity' }] });
        expect(counted.notes).toEqual([]);
      });

      it('gives no row of any dataset to an empty department or to someone with no team', async () => {
        const nowhere = await login([RIGHTS, { scopeType: 'department', scopeRef: randomUUID() }]);
        const noTeam = await login([RIGHTS, { scopeType: 'team' }]);
        for (const id of DATASETS) {
          const part = id === 'pay_lines' ? AUGUST : {};
          expect((await askFor(nowhere, id, part)).total, `${id}, department`).toBe(0);
          expect((await askFor(noTeam, id, part)).total, `${id}, team`).toBe(0);
        }
      });

      it('offers only people the sharer may already see, and takes no one else', async () => {
        const sharer = await login([
          [
            'reports.report.read',
            'reports.saved.manage',
            'reports.saved.share',
            'people.profile.basic.read',
          ],
          { scopeType: 'entity', scopeRef: fx.entityId },
        ]);
        // Holds the right to reports, and has no person record for anyone to see.
        const unseen = await login([['reports.report.read'], { scopeType: 'all' }]);
        const offered = (await as(sharer, (s) => sharingChoices(s))).people.map((x) => x.id);
        expect(offered).toContain(lead.userId);
        expect(offered).not.toContain(unseen.userId);
        const { id } = await as(sharer, (s) =>
          createSaved(s, {
            name: 'My own',
            datasetId: 'people',
            query: query({ columns: ['name'] }),
          }),
        );
        await expect(
          as(sharer, (s) => shareSaved(s, { id, roleIds: [], userIds: [unseen.userId!] })),
        ).rejects.toMatchObject({ code: 'errors.reports.share' });
      });

      it('refuses a shared pay report to someone without pay access', async () => {
        const admin = await t.actor('admin');
        const { id } = await as(admin, (s) =>
          createSaved(s, {
            name: 'Pay lines, shared',
            datasetId: 'pay_lines',
            query: query({ columns: ['name', 'component'], ...AUGUST }),
          }),
        );
        await as(admin, (s) => shareSaved(s, { id, roleIds: [runsRole], userIds: [] }));
        // Each answers with something different; only the refusal matters.
        const opening: ((s: ScopedSession) => Promise<unknown>)[] = [
          (s) => runSaved(s, { id }),
          (s) => getSaved(s, id),
          (s) => exportBuilt(s, { reportId: id }, 'csv'),
        ];
        for (const attempt of opening) {
          await expect(as(runsOnly, attempt)).rejects.toMatchObject({
            code: 'errors.core.accessDenied',
          });
        }
        expect((await as(runsOnly, (s) => listSaved(s))).map((r) => r.id)).not.toContain(id);
        expect(await reveals(id)).toEqual([]);
      });

      it('lists a sealed column’s values only to a run that uses it, and writes that down', async () => {
        const all = await everything();
        const names = query({ columns: ['name'], ...AUGUST });
        const plain = await askFor(all, 'pay_lines', { columns: ['name'], ...AUGUST });
        expect(plain.choices).not.toHaveProperty('component');
        expect(plain.choices).not.toHaveProperty('effect');
        expect(plain.choices).toHaveProperty('department');
        const asked = await as(all, (s) =>
          runDataset(
            s,
            { datasetId: 'pay_lines', query: names, choicesFor: ['component'] },
            { now: NOW },
          ),
        );
        expect(asked.choices.component!.length).toBeGreaterThan(0);
        expect(asked.choices).not.toHaveProperty('section');
        const written = (await audits('reveal'))
          .filter((a) => a.actorUserId === all.userId)
          .map((a) => (a.metadata as { columns: string[] }).columns);
        expect(written).toHaveLength(2);
        expect(written).toEqual(expect.arrayContaining([[], ['component']]));
      });

      const oneCompany = () =>
        login(
          [
            ['reports.report.read', 'reports.saved.manage', 'payroll.run.read'],
            { scopeType: 'all' },
          ],
          [['payroll.result.read'], { scopeType: 'entity', scopeRef: paidEntity }],
        );

      it('a donut of net pay by company does not show the one company you may see as the whole', async () => {
        const viewer = await oneCompany();
        const runs = await askFor(viewer, 'pay_runs', { columns: ['entity', 'net'] });
        expect(runs.rows.some((r) => r.net === HIDDEN_WORDS)).toBe(true);
        expect(runs.rows.some((r) => r.net !== HIDDEN_WORDS && r.net !== null)).toBe(true);
        const { id: reportId } = await as(viewer, (s) =>
          createSaved(s, {
            name: 'Net by company',
            datasetId: 'pay_runs',
            query: query({ groups: [{ field: 'entity' }], sums: ['net'] }),
          }),
        );
        const { id: boardId } = await as(viewer, (s) =>
          createBoard(s, {
            name: 'Company split',
            tiles: [{ key: 'a', reportId, kind: 'donut', title: 'Net', measure: 'sum_net' }],
          }),
        );
        const tile = await as(viewer, (s) => tileData(s, { boardId, key: 'a' }, { now: NOW }));
        expect(tile).toMatchObject({ status: 'ok', withheld: 1 });
        expect((tile as { points: unknown[] }).points).toHaveLength(1);
        // The lines of the unseen company are not there at all, and that is said.
        const lines = await askFor(viewer, 'pay_lines', {
          period: { from: '2026-07-01', to: '2026-08-31' },
        });
        expect(lines.notes.join(' ')).toContain('whose amounts you may not see');
      });

      it('a chart over months shows the newest twelve, drawn oldest to newest', async () => {
        const all = await everything();
        for (let i = 0; i < 14; i++) {
          const month = `${2022 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
          await leaveOn(fx.persons.chetan, `${month}-10`);
        }
        const { id: reportId } = await as(all, (s) =>
          createSaved(s, {
            name: 'Leave by month',
            datasetId: 'leave_requests',
            query: query({
              filters: [{ field: 'from', op: 'before', values: ['2024-01-01'] }],
              groups: [{ field: 'from', by: 'month' }],
            }),
          }),
        );
        const { id: boardId } = await as(all, (s) =>
          createBoard(s, {
            name: 'Over time',
            tiles: [{ key: 'a', reportId, kind: 'line', title: 'Leave' }],
          }),
        );
        const tile = (await as(all, (s) => tileData(s, { boardId, key: 'a' }, { now: NOW }))) as {
          points: { label: string }[];
          more: number;
        };
        expect(tile.points.map((x) => x.label)).toHaveLength(12);
        expect(tile.points[0]!.label).toBe('Mar 2022');
        expect(tile.points.at(-1)!.label).toBe('Feb 2023');
        expect(tile.more).toBe(2);
      });

      it('shows a position’s holder only where the viewer may see people', async () => {
        const viewer = await login(
          [['reports.report.read', 'org.position.read'], { scopeType: 'all' }],
          [['org.person.read'], { scopeType: 'department', scopeRef: fx.departmentId }],
        );
        const result = await askFor(viewer, 'positions', {
          columns: ['seat', 'filled', 'holder'],
        });
        const filled = result.rows.filter((r) => r.filled === 'Filled');
        const inTeam = filled.filter((r) => String(r.seat).startsWith('BLD-'));
        const elsewhere = filled.filter((r) => !String(r.seat).startsWith('BLD-'));
        expect(inTeam.length).toBeGreaterThan(0);
        expect(inTeam.every((r) => r.holder !== HIDDEN_WORDS)).toBe(true);
        expect(elsewhere.some((r) => r.holder === HIDDEN_WORDS)).toBe(true);
      });

      it('refuses a delivered file once the owner’s rights have changed', async () => {
        const id = await shared({ ...EMPLOYEES, name: 'Rights change' });
        const { id: scheduleId } = await weekly(lead, id);
        await sweep(scheduleId);
        const [delivery] = await deliveriesOf(scheduleId);
        const takeBack = await give(lead.userId!, ['people.bank.read'], { scopeType: 'all' });
        const now = await loadActor(t.client.db, { orgId: t.orgId, userId: lead.userId! });
        await expect(
          as(now, (s) =>
            downloadDelivery(
              s,
              { id: delivery!.id },
              { now: LATER, deps: { store: objects.store } },
            ),
          ),
        ).rejects.toMatchObject({ code: 'errors.reports.rightsChanged' });
        await takeBack();
      });

      it('delivers nothing for a disabled owner', async () => {
        const id = await shared({ ...EMPLOYEES, name: 'Disabled owner' });
        const { id: scheduleId } = await weekly(lead, id);
        const mine = eq(users.id, lead.userId!);
        await t.client.db.update(users).set({ status: 'disabled' }).where(mine);
        try {
          expect(await sweep(scheduleId)).toMatchObject({ delivered: 0, failed: 1 });
          expect((await deliveriesOf(scheduleId))[0]).toMatchObject({
            errorCode: 'ownerGone',
            documentId: null,
          });
        } finally {
          await t.client.db.update(users).set({ status: 'active' }).where(mine);
        }
      });

      it('writes a name that looks like a formula as text in both files', async () => {
        const who = eq(people.id, fx.persons.chetan);
        await t.client.db.update(people).set({ fullName: '=1+1 Demo-Formula' }).where(who);
        try {
          const source = {
            datasetId: 'people',
            query: query({
              columns: ['name'],
              filters: [{ field: 'name', op: 'contains', values: ['=1+1'] }],
            }),
          };
          const take = (format: 'csv' | 'xlsx') =>
            as(lead, (s) => exportBuilt(s, source, format, { now: NOW }));
          const csv = Buffer.from((await take('csv')).base64, 'base64').toString('utf8');
          expect(csv).toContain("'=1+1 Demo-Formula");
          const book = new ExcelJS.Workbook();
          await book.xlsx.load(Buffer.from((await take('xlsx')).base64, 'base64') as never);
          const cell = book.worksheets[0]!.getCell('A2');
          expect(cell.type).not.toBe(ExcelJS.ValueType.Formula);
          expect(cell.value).toBe("'=1+1 Demo-Formula");
        } finally {
          await t.client.db.update(people).set({ fullName: fx.names.chetan }).where(who);
        }
      });
    });
  });
});
