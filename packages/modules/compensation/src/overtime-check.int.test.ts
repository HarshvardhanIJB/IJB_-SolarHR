import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { payAssignments, personOvertimeClasses } from '@solarhr/db';
import { AccessDeniedError, getFieldCipher, withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerOrgModule } from '@solarhr/module-org';
import { registerPeopleModule } from '@solarhr/module-people';
import { PAY_PURPOSE } from './assignments';
import { exemptionChecks, registerCompensationModule } from './index';
import { seedCompensationForTest } from './testing';

/* HR's check list: two people classed exempt, one on a wage under the supervisory wage. */

registerOrgModule();
registerPeopleModule();
registerCompensationModule();
const gate = await databaseTestGate();
const SAMEER = 'POS-0005'; // has demo pay, far above the threshold
const NEHA = 'POS-0012'; // no demo pay

describe.skipIf(!gate.available)('overtime exemption check (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(who: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, await t.actor(who), work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedCompensationForTest(t);
    // NEHA on ₹1,80,000 a year (invented): Sameer's pay row under another employment and amount.
    const [theirs] = await t.client.db
      .select()
      .from(payAssignments)
      .where(
        and(
          eq(payAssignments.employmentId, t.id(`employment:${SAMEER}`)),
          eq(payAssignments.status, 'active'),
        ),
      );
    await t.client.db.insert(payAssignments).values({
      ...theirs!,
      id: undefined,
      employmentId: t.id(`employment:${NEHA}`),
      annualPayEnc: await getFieldCipher().encrypt('18000000', {
        orgId: t.orgId,
        purpose: PAY_PURPOSE,
      }),
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
    });
    await t.client.db.insert(personOvertimeClasses).values(
      [SAMEER, NEHA].map((seat) => ({
        orgId: t.orgId,
        personId: t.id(`person:${seat}`),
        overtimeClass: 'exempt' as const,
        effectiveFrom: '2026-01-01',
        reason: 'Duties checked.',
        status: 'approved' as const,
        decidedAt: new Date('2026-01-01T00:00:00Z'),
        decidedBy: t.userId('admin'),
      })),
    );
  }, 240_000);
  afterAll(() => t?.drop());

  it('lists only the exempt person at or under the supervisory wage, with no amount', async () => {
    const result = await as('hradmin', (s) => exemptionChecks(s));
    expect(result.knownThreshold).toBe(true);
    expect(result.people).toEqual([
      {
        personId: t.id(`person:${NEHA}`),
        name: expect.any(String),
        title: expect.any(String),
        gradeCode: expect.any(String),
      },
    ]);
  });

  it('is for those who may read pay', async () => {
    await expect(as('employee', (s) => exemptionChecks(s))).rejects.toThrow(AccessDeniedError);
  });
});
