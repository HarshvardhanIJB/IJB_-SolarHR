import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { auditLog, personBankAccounts, personIdentifiers } from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  ConflictError,
  getFieldCipher,
  isValidSensitive,
  NotFoundError,
  rejectRequest,
  ValidationError,
  withScope,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import {
  findIdentifierHolders,
  listBankAccounts,
  listIdentifiers,
  personActivity,
  proposeBankAccount,
  proposeIdentifier,
  recordPersonConsent,
  revealBankAccount,
  revealIdentifier,
  registerPeopleModule,
} from './index';
import { createSeededTestDatabase, seatPerson, type SeededTestDatabase } from './testing';

registerPeopleModule();
const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

/** A well-formed Aadhaar-shaped number (Verhoeff digit found with core's own checker). */
function aadhaar(base: string): string {
  for (let d = 0; d <= 9; d += 1)
    if (isValidSensitive('aadhaar', `${base}${d}`)) return `${base}${d}`;
  throw new Error('no check digit');
}

describe.skipIf(!gate.available)('identifiers and bank accounts (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, await t.actor(key), work);
  const isha = () => seatPerson(t, 'POS-0008'); // finance, DHE: no PAN, no bank account on file
  const tarun = () => seatPerson(t, 'POS-0011'); // projects, DHP: no Aadhaar, no consent
  const PAN = 'QWERT5678Z';
  const BANK = '998877665544';

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  });
  afterAll(() => t?.drop());

  it('stores nothing readable: the value exists only as an encrypted envelope, blind index and last four', async () => {
    const logged: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      }),
    );
    try {
      const proposed = await as('hrexec', (s) =>
        proposeIdentifier(s, isha(), { kind: 'pan', value: PAN, effectiveFrom: '2026-04-01' }),
      );
      await as('hradmin', (s) => approveRequest(s, proposed.approvalRequestId));
      await as('hrexec', (s) =>
        proposeBankAccount(s, isha(), {
          accountHolderName: 'Isha Demo-Banerjee',
          bankName: 'Demo Bank (invented)',
          ifsc: 'DEMO0001234',
          accountNumber: BANK,
          effectiveFrom: '2026-04-01',
        }),
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const db = t.client.db;
    const identifiers = await db
      .select()
      .from(personIdentifiers)
      .where(eq(personIdentifiers.personId, isha()));
    const banks = await db
      .select()
      .from(personBankAccounts)
      .where(eq(personBankAccounts.personId, isha()));
    for (const text of [JSON.stringify(identifiers), JSON.stringify(banks)]) {
      expect(text).not.toContain(PAN);
      expect(text).not.toContain(BANK);
    }
    expect(identifiers[0]!.valueEnc).not.toContain(PAN);
    expect(identifiers[0]!.valueLast4).toBe(PAN.slice(-4));
    expect(identifiers[0]!.valueBidx).toMatch(/\S{16,}/);

    // Not in audit rows (before, after or metadata), approvals, notifications or logs.
    const audits = await db.select().from(auditLog);
    expect(
      JSON.stringify(audits, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toContain(PAN);
    expect(
      JSON.stringify(audits, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toContain(BANK);
    for (const table of ['approval_requests', 'notifications', 'notification_deliveries']) {
      const rows = await db.execute(sql.raw(`select * from ${table}`));
      const text = JSON.stringify(rows.rows);
      expect(text).not.toContain(PAN);
      expect(text).not.toContain(BANK);
    }
    expect(logged.join('\n')).not.toContain(PAN);
    expect(logged.join('\n')).not.toContain(BANK);
  });

  it('shows masked values by default and the full value only through a reveal with a reason', async () => {
    const overview = await as('hradmin', (s) => listIdentifiers(s, isha()));
    expect(overview.kinds.pan.current?.masked).toBe('XXXXXX' + PAN.slice(-4));
    expect(JSON.stringify(overview)).not.toContain(PAN);
    const bank = await as('hradmin', (s) => listBankAccounts(s, isha()));
    expect(bank.pending?.masked).toBe('XXXXXX' + BANK.slice(-4));
    expect(JSON.stringify(bank)).not.toContain(BANK);

    const id = overview.kinds.pan.current!.id;
    // A reason is required.
    expect(
      await errorOf(as('hradmin', (s) => revealIdentifier(s, isha(), id, '   '))),
    ).toBeInstanceOf(ValidationError);
    expect(
      await errorOf(as('hradmin', (s) => revealIdentifier(s, isha(), id, 'abc'))),
    ).toBeInstanceOf(ValidationError);
    const before = (await t.client.db.select().from(auditLog).where(eq(auditLog.action, 'reveal')))
      .length;
    const value = await as('hradmin', (s) =>
      revealIdentifier(s, isha(), id, 'PAN check for Form 16'),
    );
    expect(value).toBe(PAN);
    const reveals = await t.client.db.select().from(auditLog).where(eq(auditLog.action, 'reveal'));
    expect(reveals.length).toBe(before + 1);
    const last = reveals.at(-1)!;
    expect(last.entityId).toBe(isha());
    expect(last.metadata).toMatchObject({ kind: 'pan', reason: 'PAN check for Form 16' });
    expect(
      JSON.stringify(last, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toContain(PAN);
  });

  it('needs the specific reveal permission, in a scope that covers the person', async () => {
    const id = (await as('hradmin', (s) => listIdentifiers(s, isha()))).kinds.pan.current!.id;
    // The employee role has no reveal permission (and cannot see Isha at all).
    expect(
      await errorOf(as('employee', (s) => revealIdentifier(s, isha(), id, 'curious about it'))),
    ).toBeInstanceOf(NotFoundError);
    // HR executive for DHE: may reveal PAN and Aadhaar of DHE people, but has no bank-account reveal.
    expect(
      await as('hrexec', (s) => revealIdentifier(s, isha(), id, 'verifying a Form 16 query')),
    ).toBe(PAN);
    const bankId = (await as('hradmin', (s) => listBankAccounts(s, isha()))).pending!.id;
    expect(
      await errorOf(
        as('hrexec', (s) => revealBankAccount(s, isha(), bankId, 'verifying a payment query')),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    // Payroll may reveal bank numbers: the account is still pending, and reveal works on any row.
    expect(
      await as('payroll', (s) => revealBankAccount(s, isha(), bankId, 'salary payment check')),
    ).toBe(BANK);
    // Entity scope: an HR executive for DHE cannot reach a DHP person's identifiers.
    const taruns = await as('hradmin', (s) => listIdentifiers(s, tarun()));
    expect(
      await errorOf(
        as('hrexec', (s) =>
          revealIdentifier(s, tarun(), taruns.kinds.pan.current!.id, 'trying another entity'),
        ),
      ),
    ).toBeInstanceOf(NotFoundError);
  });

  it('checks formats on the server and refuses duplicates without decrypting', async () => {
    const errorOfPropose = (kind: 'aadhaar' | 'pan' | 'uan' | 'esic', value: string) =>
      errorOf(
        as('hradmin', (s) =>
          proposeIdentifier(s, tarun(), { kind, value, effectiveFrom: '2026-04-01' }),
        ),
      );
    expect(await errorOfPropose('pan', 'ABC123')).toBeInstanceOf(ValidationError);
    expect(await errorOfPropose('pan', 'abcde12345')).toBeInstanceOf(ValidationError);
    expect(await errorOfPropose('uan', '12345')).toBeInstanceOf(ValidationError);
    expect(await errorOfPropose('esic', '12345')).toBeInstanceOf(ValidationError);
    // 12 digits but the check digit is wrong.
    const good = aadhaar('23456789012');
    const bad = `${good.slice(0, 11)}${(Number(good[11]) + 1) % 10}`;
    expect(await errorOfPropose('aadhaar', bad)).toBeInstanceOf(ValidationError);
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeBankAccount(s, tarun(), {
            accountHolderName: 'Tarun',
            bankName: 'Demo Bank',
            ifsc: 'BAD1',
            accountNumber: '123456789',
            effectiveFrom: '2026-04-01',
          }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);

    // Duplicates: Isha's PAN is on file; proposing it for Tarun is refused. Nothing is decrypted.
    const decrypt = vi.spyOn(getFieldCipher(), 'decrypt');
    try {
      expect(await errorOfPropose('pan', PAN)).toBeInstanceOf(ConflictError);
      const holders = await as('hradmin', (s) => findIdentifierHolders(s, 'pan', PAN));
      expect(holders).toEqual([isha()]);
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      decrypt.mockRestore();
    }
    // The error does not say whose number it is.
    const error = (await errorOfPropose('pan', PAN)) as ConflictError;
    expect(error.code).toBe('errors.people.duplicateIdentifier');
    expect(error.message).not.toContain('Isha');
  });

  it('needs a recorded consent before Aadhaar is collected', async () => {
    const number = aadhaar('23456789012');
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeIdentifier(s, tarun(), {
            kind: 'aadhaar',
            value: number,
            effectiveFrom: '2026-04-01',
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.people.aadhaarConsent' });
    const before = await as('hradmin', (s) => listIdentifiers(s, tarun()));
    expect(before.aadhaarConsent).toBe(false);
    await as('hradmin', (s) =>
      recordPersonConsent(s, tarun(), {
        typeKey: 'identity_proof',
        text: 'I agree to my Aadhaar number being collected to verify my identity for statutory registration.',
      }),
    );
    const proposed = await as('hradmin', (s) =>
      proposeIdentifier(s, tarun(), {
        kind: 'aadhaar',
        value: number,
        effectiveFrom: '2026-04-01',
      }),
    );
    expect(proposed.id).toBeTruthy();
    const after = await as('hradmin', (s) => listIdentifiers(s, tarun()));
    expect(after.aadhaarConsent).toBe(true);
    expect(after.kinds.aadhaar.pending?.masked).toBe(`XXXX XXXX ${number.slice(-4)}`);
  });

  it('keeps a change pending until a second person approves it; the maker cannot approve', async () => {
    const previous = (await as('hradmin', (s) => listIdentifiers(s, seatPerson(t, 'POS-0003'))))
      .kinds.pan;
    expect(previous.current).not.toBeNull();
    const target = seatPerson(t, 'POS-0003');
    const proposed = await as('hrexec', (s) =>
      proposeIdentifier(s, target, {
        kind: 'pan',
        value: 'LMNOP4321Q',
        effectiveFrom: '2026-05-01',
      }),
    );
    // Pending: the value in force is unchanged and the new one is shown as pending.
    const pending = (await as('hradmin', (s) => listIdentifiers(s, target))).kinds.pan;
    expect(pending.current!.id).toBe(previous.current!.id);
    expect(pending.pending?.masked).toBe('XXXXXX321Q');
    expect(pending.pending?.approvalRequestId).toBe(proposed.approvalRequestId);
    // A second open request for the same kind is refused.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeIdentifier(s, target, {
            kind: 'pan',
            value: 'LMNOP9999Q',
            effectiveFrom: '2026-05-01',
          }),
        ),
      ),
    ).toBeInstanceOf(ConflictError);
    // The maker cannot approve their own change, and someone who is not an approver cannot either.
    expect(
      await errorOf(as('hrexec', (s) => approveRequest(s, proposed.approvalRequestId))),
    ).toBeInstanceOf(AccessDeniedError);
    // A second person approves: the new value becomes current, the old one is closed the day before.
    await as('hradmin', (s) => approveRequest(s, proposed.approvalRequestId));
    const done = (await as('hradmin', (s) => listIdentifiers(s, target))).kinds.pan;
    expect(done.pending).toBeNull();
    expect(done.current!.id).toBe(proposed.id);
    expect(done.history.map((row) => row.status)).toEqual(['superseded']);
    expect(done.history[0]!.effectiveTo).toBe('2026-04-30');
    // And the activity shows the whole story without any value.
    const activity = await as('hradmin', (s) => personActivity(s, target));
    expect(activity.map((row) => row.action)).toEqual(
      expect.arrayContaining(['people.identifier.propose', 'people.identifier.activate']),
    );
    expect(JSON.stringify(activity)).not.toContain('LMNOP4321Q');
  });

  it('applies the same maker-checker rule to bank accounts, and a rejection changes nothing', async () => {
    const target = seatPerson(t, 'POS-0004');
    const current = (await as('hradmin', (s) => listBankAccounts(s, target))).current!;
    const proposed = await as('hrexec', (s) =>
      proposeBankAccount(s, target, {
        accountHolderName: 'Farhan Demo-Sheikh',
        bankName: 'Other Demo Bank (invented)',
        ifsc: 'OTHR0005678',
        accountNumber: '556677889900',
        effectiveFrom: '2026-06-01',
      }),
    );
    const pending = await as('hradmin', (s) => listBankAccounts(s, target));
    expect(pending.current!.id).toBe(current.id);
    expect(pending.pending!.id).toBe(proposed.id);
    expect(
      await errorOf(as('hrexec', (s) => approveRequest(s, proposed.approvalRequestId))),
    ).toBeInstanceOf(AccessDeniedError);
    await as('hradmin', (s) =>
      rejectRequest(s, proposed.approvalRequestId, { comment: 'wrong IFSC' }),
    );
    const rejected = await as('hradmin', (s) => listBankAccounts(s, target));
    expect(rejected.current!.id).toBe(current.id);
    expect(rejected.pending).toBeNull();
    expect(rejected.history[0]!.status).toBe('rejected');

    // Proposed again and approved: the account changes and the old one keeps its history.
    const again = await as('hrexec', (s) =>
      proposeBankAccount(s, target, {
        accountHolderName: 'Farhan Demo-Sheikh',
        bankName: 'Other Demo Bank (invented)',
        ifsc: 'OTHR0005678',
        accountNumber: '556677889900',
        effectiveFrom: '2026-06-01',
      }),
    );
    // The maker is hradmin when they propose themselves: they cannot approve, an administrator can.
    const own = await as('hradmin', (s) =>
      proposeIdentifier(s, target, {
        kind: 'esic',
        value: '1234567890',
        effectiveFrom: '2026-06-01',
      }),
    );
    expect(
      await errorOf(as('hradmin', (s) => approveRequest(s, own.approvalRequestId))),
    ).toBeInstanceOf(AccessDeniedError);
    await as('admin', (s) => approveRequest(s, own.approvalRequestId));
    await as('hradmin', (s) => approveRequest(s, again.approvalRequestId));
    const finalState = await as('hradmin', (s) => listBankAccounts(s, target));
    expect(finalState.current!.id).toBe(again.id);
    expect(finalState.history.map((row) => row.status).sort()).toEqual(['rejected', 'superseded']);
  });

  it('refuses people who may not see identifiers at all', async () => {
    // A manager sees the reduced record only: no identifier or bank section.
    expect(
      await errorOf(as('manager', (s) => listIdentifiers(s, seatPerson(t, 'POS-0005')))),
    ).toBeDefined();
    expect(
      await errorOf(as('manager', (s) => listBankAccounts(s, seatPerson(t, 'POS-0005')))),
    ).toBeDefined();
    // Nobody can overwrite a stored number in place: the database refuses it.
    const row = (await t.client.db.select().from(personIdentifiers).limit(1))[0]!;
    await expect(
      t.client.db
        .update(personIdentifiers)
        .set({ valueEnc: 'tampered' })
        .where(eq(personIdentifiers.id, row.id)),
    ).rejects.toThrow();
  });
});
