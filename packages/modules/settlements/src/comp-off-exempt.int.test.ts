import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attendanceHolidayClaims, personOvertimeClasses } from '@solarhr/db';
import { withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  balancesFor,
  listLeaveTypes,
  postLedgerEntry,
  syncCompOffCredits,
  trustedSession,
  type NewLedgerEntry,
} from '@solarhr/module-leave';
import { seedLeaveForTest } from '@solarhr/module-leave/testing';
import { compOffEarnedExempt } from './facts';
import { settlementLeave } from './pure';

/*
 * Which comp off days a settlement holds back, read from a real ledger: a credit for a day worked
 * goes by the class on that day, everything else by the class on the last working day. One person is exempt until 31 May 2026 and eligible from then;
 * another never has a class. Invented entries.
 */

const gate = await databaseTestGate();
const LWD = '2026-12-15';

describe.skipIf(!gate.available)('comp off held back from a settlement (database)', () => {
  let t: SeededTestDatabase;
  let hr: Actor;
  let compOff: string;
  let classed: string;
  let unclassed: string;

  const post = (
    entry: Pick<
      NewLedgerEntry,
      'personId' | 'kind' | 'milliDays' | 'effectiveOn' | 'sourceType' | 'sourceId' | 'explanation'
    > & { expiresOn?: string | null },
  ) =>
    withScope(t.client.db, hr, (s) =>
      postLedgerEntry(trustedSession(s), {
        ...entry,
        leaveTypeId: compOff,
        idempotencyKey: randomUUID(),
        legalEntityId: null,
        departmentId: null,
        createdBy: null,
      }),
    );
  const credit = (workDate: string, expiresOn: string | null) =>
    post({
      personId: classed,
      kind: 'credit',
      milliDays: 1000,
      effectiveOn: workDate,
      expiresOn,
      sourceType: 'comp_off',
      sourceId: randomUUID(),
      explanation: [{ code: 'comp_off.credit', params: { workDate }, versionIds: [] }],
    });
  const held = (personId: string) =>
    withScope(t.client.db, hr, async (s) => {
      const balances = await balancesFor(s, { personId, asOf: LWD });
      const exempt = await compOffEarnedExempt(s, personId, LWD, balances);
      return {
        exempt: exempt.get(compOff) ?? 0,
        balance: balances.find((b) => b.leaveTypeId === compOff)!,
      };
    });
  const classFrom = (overtimeClass: 'eligible' | 'exempt', effectiveFrom: string) =>
    t.client.db.insert(personOvertimeClasses).values({
      orgId: t.orgId,
      personId: classed,
      overtimeClass,
      effectiveFrom,
      reason: 'Duties checked.',
      status: 'approved',
      decidedAt: new Date(`${effectiveFrom}T00:00:00Z`),
      decidedBy: t.userId('admin'),
    });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
    hr = await t.actor('hradmin');
    classed = t.id('person:POS-0005');
    unclassed = t.id('person:POS-0012');
    compOff = (
      await withScope(t.client.db, hr, (s) => listLeaveTypes(trustedSession(s), { asOf: LWD }))
    ).find((x) => x.category === 'comp_off')!.id;
    await classFrom('exempt', '2026-01-01');
    await classFrom('eligible', '2026-06-01');
    // Earned while exempt, booked, then cancelled: the day goes back where it came from.
    await credit('2026-05-03', '2027-05-03');
    const request = randomUUID();
    for (const [kind, sourceType, milliDays] of [
      ['debit', 'request', -1000],
      ['adjustment', 'request_release', 1000],
    ] as const)
      await post({
        personId: classed,
        kind,
        sourceType,
        milliDays,
        effectiveOn: '2026-05-20',
        sourceId: request,
        explanation: [],
      });
    // Earned while exempt under a policy whose days never lapse.
    await credit('2026-04-05', null);
    // Brought in, dated after they became eligible.
    await post({
      personId: classed,
      kind: 'opening',
      sourceType: 'opening',
      milliDays: 500,
      effectiveOn: '2026-07-01',
      sourceId: randomUUID(),
      explanation: [],
    });
  }, 240_000);
  afterAll(() => t?.drop());

  it('goes by the day worked for a claim’s credit, and by the class on leaving for the rest', async () => {
    // Eligible on the last working day: the two days worked while exempt are held back; the balance
    // brought in has no day worked behind it and is theirs.
    expect((await held(classed)).exempt).toBe(2000);
    // Exempt again by the time they leave: the balance brought in is held back too.
    await classFrom('exempt', '2026-10-01');
    expect((await held(classed)).exempt).toBe(2500);
  });

  it('holds nothing back from someone with no class, and the settlement lines follow the policy', async () => {
    await t.client.db.insert(attendanceHolidayClaims).values({
      orgId: t.orgId,
      personId: unclassed,
      workDate: '2026-11-08',
      dayKind: 'weekly_off',
      workedMinutes: 480,
      outcome: 'comp_off',
      status: 'approved',
      decidedAt: new Date('2026-11-09T05:00:00Z'),
    });
    const synced = await withScope(t.client.db, hr, (s) =>
      syncCompOffCredits(
        s,
        { from: '2026-11-01', to: '2026-11-30' },
        { now: new Date('2026-11-10T05:00:00Z') },
      ),
    );
    expect(synced.credited).toBeGreaterThanOrEqual(1);
    const found = await held(unclassed);
    expect(found.exempt).toBe(0);
    const lines = settlementLeave({
      balances: [{ ...found.balance, exemptMilli: found.exempt }],
      listed: new Set([found.balance.code.toUpperCase()]),
    });
    expect(lines.warnings).toEqual([]);
    expect(lines.lines[0]).toMatchObject({ encashable: true, payableMilli: null });
    expect(found.balance.balanceMilli).toBeGreaterThan(0);
  });
});
