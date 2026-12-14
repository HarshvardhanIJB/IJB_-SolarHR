import { and, eq } from '@solarhr/db/orm';
import { leaveTypes, roleAssignments } from '@solarhr/db';
import { systemActor, withScope, type Actor } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { postLedgerEntry } from '@solarhr/module-leave';
import {
  pinClocks as pinOutputClocks,
  seedPayrollOutputsForTest,
  type Story,
} from '@solarhr/module-payroll-outputs/testing';
import { setSettlementsClockOverride } from './clock';
import { allowNoSettlementGates } from './gates';
import { registerSettlementsModule } from './register';
import { seedSettlements } from './seed';

registerSettlementsModule();

export * from '@solarhr/module-payroll-outputs/testing';
export { allowNoSettlementGates } from './gates';

/*
 * Test kit for the settlements module: everything the payroll outputs need (payroll run, period
 * close, attendance, leave, compensation) plus this module's permissions, workflows, document type
 * and settlement policy. The invented team and story come from payroll-outputs' kit.
 */

export async function seedSettlementsForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedPayrollOutputsForTest(t, options);
  // Settlements alone: nothing stands in front of them here, said explicitly (gates.ts).
  allowNoSettlementGates();
  return seedSettlements(t.client.db, t.orgId, options);
}

/** Pins every clock the story reads, this module's included (null restores the real clocks). */
export function pinAllClocks(clock: Date | null): void {
  pinOutputClocks(clock);
  setSettlementsClockOverride(clock ? () => clock : null);
}

/** Credits days of a leave type (by code) to a person, as an adjustment (invented test data). */
export async function creditLeave(
  st: Story,
  personId: string,
  code: string,
  milliDays: number,
  effectiveOn: string,
  key: string,
): Promise<void> {
  const db = st.t.client.db;
  const [type] = await db
    .select({ id: leaveTypes.id })
    .from(leaveTypes)
    .where(and(eq(leaveTypes.orgId, st.t.orgId), eq(leaveTypes.code, code)));
  if (!type) throw new Error(`No leave type ${code}`);
  await withScope(db, systemActor(st.t.orgId), async (t) => {
    await postLedgerEntry(t, {
      personId,
      leaveTypeId: type.id,
      kind: 'adjustment',
      milliDays,
      effectiveOn,
      sourceType: 'adjustment',
      idempotencyKey: `settlements-test:${key}`,
      explanation: [{ code: 'test_credit', params: {}, versionIds: [] }],
      legalEntityId: st.team.fx.entityId,
      departmentId: st.team.fx.departmentId,
      createdBy: null,
    });
  });
}

/** Gives a login a role limited to one department. */
export async function grantDepartmentRole(
  t: Pick<SeededTestDatabase, 'client' | 'orgId' | 'id'>,
  actor: Actor,
  roleKey: string,
  departmentId: string,
): Promise<void> {
  await t.client.db
    .insert(roleAssignments)
    .values({
      orgId: t.orgId,
      userId: actor.userId!,
      roleId: t.id(`role:${roleKey}`),
      scopeType: 'department',
      scopeRef: departmentId,
      effectiveFrom: '2024-04-01',
    })
    .onConflictDoNothing();
}
