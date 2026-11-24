import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, rolePermissions } from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  NotFoundError,
  ValidationError,
  withScope,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { proposeBankAccount, registerPeopleModule, revealPayoutAccounts } from './index';
import {
  addStaffUser,
  createSeededTestDatabase,
  seatPerson,
  type SeededTestDatabase,
} from './testing';

registerPeopleModule();
const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('payout accounts for a set of people (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, await t.actor(key), work);
  const isha = () => seatPerson(t, 'POS-0008'); // finance, DHE
  const tarun = () => seatPerson(t, 'POS-0011'); // projects, DHP: no bank account
  const ACCOUNT = '776655443322';
  const reason = 'Salary payout file, test run';

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    const proposed = await as('hrexec', (s) =>
      proposeBankAccount(s, isha(), {
        accountHolderName: 'Isha Demo-Banerjee',
        bankName: 'Demo Bank (invented)',
        ifsc: 'DEMO0001234',
        accountNumber: ACCOUNT,
        effectiveFrom: '2026-04-01',
      }),
    );
    await as('hradmin', (s) => approveRequest(s, proposed.approvalRequestId));
    // The dedicated permission goes to the payroll role only.
    await t.client.db
      .insert(rolePermissions)
      .values({ orgId: t.orgId, roleId: t.id('role:payroll'), permission: 'people.bank.payout.read' });
  });
  afterAll(() => t?.drop());

  it('needs its own permission', async () => {
    expect(
      await errorOf(
        as('hradmin', (s) =>
          revealPayoutAccounts(s, { personIds: [isha()], onDate: '2026-08-31', reason }),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('gives the numbers of everyone asked for in one call, lists who has none, and audits once without a value', async () => {
    const before = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'reveal_payout_accounts'));
    const result = await as('payroll', (s) =>
      revealPayoutAccounts(s, { personIds: [isha(), tarun()], onDate: '2026-08-31', reason }),
    );
    expect(result.accounts).toHaveLength(1);
    expect(result.accounts[0]).toMatchObject({
      personId: isha(),
      accountNumber: ACCOUNT,
      ifsc: 'DEMO0001234',
    });
    expect(result.missing).toEqual([tarun()]);
    const entries = (
      await t.client.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'reveal_payout_accounts'))
    ).slice(before.length);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.metadata).toMatchObject({ people: 2, found: 1, reason });
    const text = JSON.stringify(
      await t.client.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.orgId, t.orgId))),
      (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
    );
    expect(text).not.toContain(ACCOUNT);
  });

  it('does not give an account that was not in force on the date', async () => {
    const result = await as('payroll', (s) =>
      revealPayoutAccounts(s, { personIds: [isha()], onDate: '2026-03-31', reason }),
    );
    expect(result.accounts).toEqual([]);
    expect(result.missing).toEqual([isha()]);
  });

  it('refuses the whole call when anyone is out of reach, and asks for a reason', async () => {
    const dhp = await addStaffUser(t, {
      name: 'Payroll for DHP only',
      role: 'payroll',
      scope: 'entity',
      ref: t.id('entity:DHP'),
      personId: null,
    });
    const scoped = withScope(t.client.db, dhp, (s) =>
      revealPayoutAccounts(s, { personIds: [isha(), tarun()], onDate: '2026-08-31', reason }),
    );
    expect(await errorOf(scoped)).toBeInstanceOf(NotFoundError);
    expect(
      await errorOf(
        as('payroll', (s) =>
          revealPayoutAccounts(s, { personIds: [isha()], onDate: '2026-08-31', reason: 'x' }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
    expect(
      await errorOf(
        as('payroll', (s) =>
          revealPayoutAccounts(s, { personIds: [], onDate: '2026-08-31', reason }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
  });
});
