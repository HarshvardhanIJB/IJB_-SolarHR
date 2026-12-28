import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, isNull, notInArray } from '@solarhr/db/orm';
import { departments, employments, payAssignments, personOvertimeClasses } from '@solarhr/db';
import { RulesError } from '@solarhr/rules';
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
import type * as Policy from './policy';
import type * as Validate from './validate';
import { computeSample } from './validate';
import { policyBook } from './policy';
import { createCompStaff, seedCompensationForTest } from './testing';

/* HR's check list: two people classed exempt, one on a wage under the supervisory wage. */

// The rule book as it is, unless a test makes reading it fail.
vi.mock('./policy', async (importOriginal) => {
  const real = await importOriginal<typeof Policy>();
  return { ...real, policyBook: vi.fn(real.policyBook) };
});

vi.mock('./validate', async (importOriginal) => {
  const real = await importOriginal<typeof Validate>();
  return { ...real, computeSample: vi.fn(real.computeSample) };
});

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
    // NEHA on ₹2,52,000 a year (invented), Sameer's pay row under another employment and amount:
    // ₹21,000 a month in all, over the threshold, but under it in wages once the allowances the
    // Codes leave out are taken off.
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
      annualPayEnc: await getFieldCipher().encrypt('25200000', {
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

  it('is for those who both read pay and propose classes', async () => {
    await expect(as('employee', (s) => exemptionChecks(s))).rejects.toThrow(AccessDeniedError);
    // Payroll reads pay and proposes nothing.
    await expect(as('payroll', (s) => exemptionChecks(s))).rejects.toThrow(AccessDeniedError);
    const executive = await (
      await createCompStaff(t, { name: 'Esha Demo-Executive', roleKey: 'hr_executive' })
    ).actor();
    const seen = await withScope(t.client.db, executive, (s) => exemptionChecks(s));
    expect(seen.people).toHaveLength(1);
  });

  it('names an exempt person with no pay on record instead of passing them over', async () => {
    const paid = await t.client.db.select({ id: payAssignments.employmentId }).from(payAssignments);
    const [unpaid] = await t.client.db
      .select({ personId: employments.personId })
      .from(employments)
      .where(
        and(
          eq(employments.orgId, t.orgId),
          isNull(employments.endDate),
          notInArray(
            employments.id,
            paid.map((p) => p.id),
          ),
        ),
      )
      .limit(1);
    await t.client.db.insert(personOvertimeClasses).values({
      orgId: t.orgId,
      personId: unpaid!.personId,
      overtimeClass: 'exempt',
      effectiveFrom: '2026-01-01',
      reason: 'Duties checked.',
      status: 'approved',
      decidedAt: new Date('2026-01-01T00:00:00Z'),
      decidedBy: t.userId('admin'),
    });
    const result = await as('hradmin', (s) => exemptionChecks(s));
    expect(result.notChecked.map((p) => [p.personId, p.why])).toEqual([
      [unpaid!.personId, 'no_pay'],
    ]);
    expect(result.outsideScope).toBe(0);
  });

  it('counts, without naming, the exempt people a reader may not see the pay of', async () => {
    const codes = await t.client.db
      .select({ code: departments.code })
      .from(departments)
      .where(eq(departments.orgId, t.orgId))
      .limit(3);
    let outside = 0;
    for (const [i, { code }] of codes.entries()) {
      const actor = await (
        await createCompStaff(t, {
          name: `Deepa Demo-Scoped ${i}`,
          roleKey: 'hr_executive',
          scope: { department: code },
        })
      ).actor();
      const result = await withScope(t.client.db, actor, (s) => exemptionChecks(s));
      // Three are exempt: each is listed, listed as unpaid, above the wage (Sameer) or counted.
      const seen = result.people.length + result.notChecked.length;
      expect(seen + result.outsideScope).toBeLessThanOrEqual(3);
      expect(seen + result.outsideScope).toBeGreaterThanOrEqual(2);
      outside = Math.max(outside, result.outsideScope);
    }
    expect(outside).toBeGreaterThan(0);
  });

  it('says the limit is not in the rules only for that, and fails loudly on anything else', async () => {
    vi.mocked(policyBook).mockResolvedValueOnce({
      resolve: () => {
        throw new RulesError('NO_RULE', 'No rule in force.');
      },
    } as never);
    expect(await as('hradmin', (s) => exemptionChecks(s))).toMatchObject({
      knownThreshold: false,
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(policyBook).mockRejectedValueOnce(new Error('connection lost'));
    await expect(as('hradmin', (s) => exemptionChecks(s))).rejects.toThrow('connection lost');
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(`org=${t.orgId}`));
    logged.mockRestore();
  });

  it('names a person whose wage was worked out with a line that failed, instead of trusting it', async () => {
    vi.mocked(computeSample).mockReturnValueOnce({
      facts: { wageBases: { code_wages: 99_999_999n } },
      issues: [{ code: 'RULE_ERROR', severity: 'blocking', params: {} }],
    } as never);
    const result = await as('hradmin', (s) => exemptionChecks(s));
    expect(result.notChecked.map((p) => p.why)).toContain('not_worked_out');
  });
});
