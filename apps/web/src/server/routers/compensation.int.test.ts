import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

/** The compensation procedures: every one checks its permission, on the server, with a test. */
describe.skipIf(!gate.available)('compensation tRPC (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedCompensationForTest(t);
  }, 600_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const as = (key: string | null) =>
    createCaller(
      contextFor(
        key === null
          ? null
          : {
              userId: t.userId(key),
              orgId: t.orgId,
              userType: key === 'candidate' ? 'candidate' : 'staff',
              twoFactorEnabled: true,
            },
      ),
    );
  const procedures = () =>
    Object.keys(
      (appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures,
    ).filter((path) => path.startsWith('compensation.'));
  const call = async (caller: unknown, path: string) => {
    let node = caller as Record<string, unknown>;
    for (const part of path.split('.')) node = node[part] as Record<string, unknown>;
    try {
      await (node as unknown as (input: unknown) => Promise<unknown>)({});
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };

  /** The signed-in person's own pay letters: any login may ask, and only ever gets their own. */
  const OWN = [
    'compensation.revisions.myLetters',
    'compensation.revisions.letterLink',
    'compensation.revisions.signLetter',
  ];
  const guarded = () => procedures().filter((path) => !OWN.includes(path));
  /** Reached the service: not refused for want of a permission (bad input or not found is fine). */
  const reached = (code: string) => !['FORBIDDEN', 'UNAUTHORIZED'].includes(code);

  it('has procedures to check', () => {
    expect(procedures().length).toBeGreaterThan(25);
  });

  it('refuses every procedure when signed out', async () => {
    for (const path of procedures()) expect(await call(as(null), path), path).toBe('UNAUTHORIZED');
  });

  it('refuses every procedure to staff with no compensation permission', async () => {
    // The interviewer and the employee hold none; the hiring manager only reads the grade policy.
    for (const key of ['interviewer', 'employee', 'candidate'])
      for (const path of guarded()) {
        const code = await call(as(key), path);
        expect(['FORBIDDEN', 'UNAUTHORIZED'], `${key} ${path}`).toContain(code);
      }
    // The manager also reads and proposes increments for the team (WP-38), and nothing else.
    const managerMay = [
      'compensation.policy.matrix',
      'compensation.policy.grades',
      'compensation.increments.cycles',
      'compensation.increments.cycle',
      'compensation.increments.eligible',
      'compensation.increments.propose',
    ];
    for (const path of guarded().filter((p) => !managerMay.includes(p)))
      expect(await call(as('manager'), path), `manager ${path}`).toBe('FORBIDDEN');
  });

  it('lets each starter role do what its permissions allow, and no more', async () => {
    // HR executive: manages structures and components, cannot reveal or read payroll input.
    expect(await call(as('hrexec'), 'compensation.structures.list')).toBe('OK');
    expect(await call(as('hrexec'), 'compensation.policy.matrix')).toBe('OK');
    expect(await call(as('hrexec'), 'compensation.pay.employees')).toBe('OK');
    // The director reads the policy only.
    expect(await call(as('director'), 'compensation.policy.matrix')).toBe('OK');
    expect(await call(as('director'), 'compensation.structures.list')).toBe('FORBIDDEN');
    // Revealing needs the pay permission first and the reveal permission in the service.
    const reveal = await as('hrexec')
      .compensation.pay.reveal({ assignmentId: t.id('none'), reason: 'Looking at the amount' })
      .then(
        () => 'OK',
        (e: unknown) => (e instanceof TRPCError ? e.code : String(e)),
      );
    expect(['FORBIDDEN', 'NOT_FOUND']).toContain(reveal);
  });

  it('revisions and increments: each procedure checks its own permission (WP-38)', async () => {
    // Own letters: any login may ask; the answer holds only their own.
    for (const key of ['employee', 'interviewer', 'hradmin'])
      expect(reached(await call(as(key), 'compensation.revisions.myLetters')), key).toBe(true);
    const revisionRead = ['compensation.revisions.list', 'compensation.revisions.get'];
    const revisionPropose = [
      'compensation.revisions.preview',
      'compensation.revisions.propose',
      'compensation.revisions.employees',
      'compensation.revisions.dates',
    ];
    const incrementRead = ['compensation.increments.cycles', 'compensation.increments.cycle'];
    const incrementPropose = [
      'compensation.increments.eligible',
      'compensation.increments.propose',
    ];
    const incrementManage = [
      'compensation.increments.open',
      'compensation.increments.close',
      'compensation.increments.decide',
    ];
    const all = [
      ...revisionRead,
      ...revisionPropose,
      ...incrementRead,
      ...incrementPropose,
      ...incrementManage,
    ];
    // role -> what it may reach (the grants in the compensation module's ROLE_GRANTS)
    const may: Record<string, string[]> = {
      hradmin: all,
      hrexec: [...revisionRead, ...revisionPropose, ...incrementRead, ...incrementPropose],
      payroll: [...revisionRead, ...incrementRead],
      director: incrementRead,
      manager: [...incrementRead, ...incrementPropose],
      interviewer: [],
      employee: [],
    };
    for (const [role, allowed] of Object.entries(may))
      for (const path of all)
        expect(reached(await call(as(role), path)), `${role} ${path}`).toBe(allowed.includes(path));
  });

  it('money never crosses as a number: the pay list is masked', async () => {
    const rows = await as('hradmin').compensation.pay.list();
    expect(rows.length).toBeGreaterThan(0);
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/"(amount|annualPay|annualPayPaise)":\s*\d/);
    for (const row of rows)
      if (row.current) expect(row.current.place).not.toHaveProperty('basisPoints');
  });
});
