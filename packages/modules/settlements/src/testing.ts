import { and, eq, inArray, like, sql } from '@solarhr/db/orm';
import { leaveTypes, payrollLedgerMappings, roleAssignments, type Database } from '@solarhr/db';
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

/**
 * Removes the ledger mappings a test story saved (its ledgers are named `ledgerLike`) and gives
 * back the open end of the mappings its saves ended. Saving a mapping from a date ends the open
 * mapping of the same key on the day before (`saveMapping`); so, once the story's are gone, a
 * mapping of one of `keys` that ends on that day and has nothing after it is open again. Test data
 * only (triggers off).
 */
export async function removeStoryLedgerMappings(
  db: Database,
  input: { orgId: string; ledgerLike: string; keys: readonly string[]; from: string },
): Promise<void> {
  const eve = new Date(`${input.from}T00:00:00Z`);
  eve.setUTCDate(eve.getUTCDate() - 1);
  const ended = eve.toISOString().slice(0, 10);
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx
      .delete(payrollLedgerMappings)
      .where(
        and(
          eq(payrollLedgerMappings.orgId, input.orgId),
          like(payrollLedgerMappings.ledgerName, input.ledgerLike),
        ),
      );
    if (input.keys.length === 0) return;
    await tx
      .update(payrollLedgerMappings)
      .set({ effectiveTo: null })
      .where(
        and(
          eq(payrollLedgerMappings.orgId, input.orgId),
          inArray(payrollLedgerMappings.key, [...input.keys]),
          eq(payrollLedgerMappings.effectiveTo, ended),
          sql`not exists (select 1 from payroll_ledger_mappings later
                           where later.org_id = ${payrollLedgerMappings.orgId}
                             and later.key = ${payrollLedgerMappings.key}
                             and later.effective_from > ${payrollLedgerMappings.effectiveFrom})`,
        ),
      );
  });
}
