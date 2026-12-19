import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { leaveTypes } from '@solarhr/db';
import { withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerAttendanceApprovals, requestRegularisation } from '@solarhr/module-attendance';
import { applyForLeave, registerLeaveSeams, runAccrual } from '@solarhr/module-leave';
import { listPublicOpenings } from '@solarhr/module-recruitment';
import { grantRole, ist, pinClocks, seedHomeForTest } from './testing';
import {
  delegateCandidates,
  delegationsView,
  inboxView,
  loadHome,
  loadOrganisation,
  loadTeam,
  mineView,
  navigationFor,
  requestDetailView,
} from './index';

/*
 * Every read of this package runs on its session's one connection, one after another. `pg` accepts a
 * second query while one is running, warns that a later major version will not, and the dev server
 * passes the warning on to the browser console. Each entry point is called here with a watch on the
 * driver: no query may start on a connection that is still answering another. The process warning is
 * checked too, but `pg` raises it only once per process, so the watch is what holds for every entry.
 */

const gate = await databaseTestGate();
const NOW = ist('2026-11-06', '10:00');

const ALREADY_RUNNING = /client\.query\(\) when the client is already executing a query/;

type Query = (...args: unknown[]) => unknown;

/** The text of each query that started while another was running on the same connection. */
async function overlapsIn(work: () => Promise<unknown>): Promise<string[]> {
  const original = pg.Client.prototype.query;
  const running = new WeakMap<object, number>();
  const overlaps: string[] = [];
  let seen = 0;
  pg.Client.prototype.query = function watched(this: pg.Client, ...args: unknown[]) {
    seen += 1;
    const before = running.get(this) ?? 0;
    const first = args[0] as string | { text?: string };
    if (before > 0) overlaps.push(typeof first === 'string' ? first : (first.text ?? '?'));
    running.set(this, before + 1);
    const done = () => {
      running.set(this, running.get(this)! - 1);
    };
    const last = args.at(-1);
    if (typeof last === 'function') {
      args[args.length - 1] = (...result: unknown[]) => {
        done();
        (last as Query)(...result);
      };
      return (original as unknown as Query).apply(this, args);
    }
    const result = (original as unknown as Query).apply(this, args);
    void (result as Promise<unknown>).then(done, done);
    return result;
  } as typeof original;
  try {
    await work();
  } finally {
    pg.Client.prototype.query = original;
  }
  // A watch that sees nothing would pass whatever the code does.
  expect(seen).toBeGreaterThan(0);
  return overlaps;
}

describe.skipIf(!gate.available)('one query at a time on a session’s connection', () => {
  let t: SeededTestDatabase;
  let employee: Actor;
  let manager: Actor;
  let hr: Actor;
  const warnings: string[] = [];
  const onWarning = (warning: Error) => {
    if (warning.name === 'DeprecationWarning' && ALREADY_RUNNING.test(warning.message))
      warnings.push(warning.message);
  };
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedHomeForTest(t);
    registerLeaveSeams();
    registerAttendanceApprovals();
    pinClocks(() => NOW);
    employee = await grantRole(t, 'employee', 'employee');
    manager = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    hr = await t.actor('hradmin');
    await as(hr, (s) => runAccrual(s, { from: '2026-01-01', to: '2026-11-06' }, { now: NOW }));
    // A leave request and a correction wait for the manager: the inbox's rows and facts have work.
    const [leave] = await t.client.db
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(and(eq(leaveTypes.orgId, t.orgId), eq(leaveTypes.code, 'EL')));
    await as(employee, (s) =>
      applyForLeave(s, {
        leaveTypeId: leave!.id,
        fromDate: '2026-11-10',
        toDate: '2026-11-11',
        startPortion: 'full',
        endPortion: 'full',
        reason: 'Family function out of town',
      }),
    );
    await as(employee, (s) =>
      requestRegularisation(
        s,
        { workDate: '2026-11-05', kind: 'wfh', reason: 'Worked from home on Thursday' },
        { now: NOW },
      ),
    );
    process.on('warning', onWarning);
  }, 300_000);

  afterAll(() => {
    process.off('warning', onWarning);
    pinClocks(null);
    return t?.drop();
  });

  const people = [
    ['an employee', () => employee],
    ['a manager', () => manager],
    ['HR', () => hr],
  ] as const;

  describe.each(people)('for %s', (_name, actor) => {
    const clean = async (work: Parameters<typeof withScope<unknown>>[2]) =>
      expect(await overlapsIn(() => as(actor(), work))).toEqual([]);

    it('navigation', () => clean((s) => navigationFor(s)));
    it('home', () => clean((s) => loadHome(s, { now: NOW })));
    it('team', () => clean((s) => loadTeam(s, { now: NOW })));
    it('organisation', () => clean((s) => loadOrganisation(s, { now: NOW })));
    it('inbox', () => clean((s) => inboxView(s, { now: NOW })));
    it('requests I made', () => clean((s) => mineView(s, { now: NOW })));
    it('delegations', () => clean((s) => delegationsView(s, { now: NOW })));
    it('delegate search', () => clean((s) => delegateCandidates(s, 'Kavita')));
  });

  it('the organisation space takes one connection, its public openings included', async () => {
    const connect = vi.spyOn(t.client.pool, 'connect');
    try {
      const page = await as(employee, (s) => loadOrganisation(s, { now: NOW }));
      expect(connect).toHaveBeenCalledTimes(1);
      const open = await listPublicOpenings(t.client.db, t.orgId);
      expect(open.openings.length).toBeGreaterThan(0);
      expect(page.vacancies.map((v) => v.slug)).toEqual(
        open.openings.slice(0, 8).map((o) => o.slug),
      );
    } finally {
      connect.mockRestore();
    }
  });

  it('the sheet of each waiting request', async () => {
    const { rows } = await as(manager, (s) => inboxView(s, { now: NOW }));
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(
        await overlapsIn(() =>
          as(manager, (s) => requestDetailView(s, row.requestId, { now: NOW })),
        ),
        row.entityType,
      ).toEqual([]);
    }
  });

  it('raised no warning from the driver', async () => {
    // `process.emitWarning` delivers on a later tick.
    await new Promise((resolve) => setImmediate(resolve));
    expect(warnings).toEqual([]);
  });
});
