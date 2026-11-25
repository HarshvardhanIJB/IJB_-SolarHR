import { and, eq } from '@solarhr/db/orm';
import { legalEntityRegistrations, roleAssignments, roles } from '@solarhr/db';
import { approveRequest } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { proposePayAssignment } from '@solarhr/module-compensation';
import { proposeIdentifier } from '@solarhr/module-people';
import { as, seedPayrollOutputsForTest, type Story } from '@solarhr/module-payroll-outputs/testing';
import { seedStatutory } from './seed';
import { registerStatutoryModule } from './register-module';

registerStatutoryModule();

export * from '@solarhr/module-payroll-outputs/testing';

/*
 * Test kit: the payroll outputs story (a locked August for an invented team) plus this module's
 * seed, the entity's registrations, UAN and ESI numbers for the invented people, and a person on
 * pay low enough to be covered by ESI. Every number is invented.
 */

export async function seedStatutoryForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedPayrollOutputsForTest(t, options);
  return seedStatutory(t.client.db, t.orgId);
}

type Key = keyof Story['team']['fx']['persons'];

/** The team's entity gets the registrations the calendar looks for (invented numbers). */
export async function addRegistrations(st: Story, from = '2024-01-01'): Promise<void> {
  const entityId = st.team.fx.entityId;
  const rows: {
    kind: 'pf' | 'esi' | 'pt' | 'lwf' | 'tan';
    state: string | null;
    number: string;
  }[] = [
    { kind: 'pf', state: null, number: `DEMO${st.prefix}PF0001` },
    { kind: 'esi', state: null, number: `DEMO${st.prefix}ESI01` },
    { kind: 'pt', state: 'MH', number: `DEMO${st.prefix}PT-MH` },
    { kind: 'lwf', state: 'MH', number: `DEMO${st.prefix}LWF-MH` },
    { kind: 'tan', state: null, number: `DEMO${st.prefix}TAN01` },
  ];
  for (const r of rows)
    await st.t.client.db
      .insert(legalEntityRegistrations)
      .values({
        orgId: st.t.orgId,
        legalEntityId: entityId,
        kind: r.kind,
        stateCode: r.state,
        registrationNumber: r.number,
        authority: 'Demo office (invented)',
        effectiveFrom: from,
      })
      .onConflictDoNothing();
}

let counter = 0;
const digits = (n: number, width: number) => String(n).padStart(width, '0');

/** A UAN for each person of the team except those named (and an ESIC number for those asked for). */
export async function addStatutoryIds(
  st: Story,
  options: { withoutUan?: Key[]; esic?: Key[] } = {},
): Promise<void> {
  const salt = [...st.prefix].reduce((a, c) => a + c.charCodeAt(0), 0);
  for (const key of Object.keys(st.team.fx.persons) as Key[]) {
    const personId = st.team.fx.persons[key];
    counter += 1;
    const kinds: ['uan' | 'esic', string][] = [];
    if (!options.withoutUan?.includes(key))
      kinds.push(['uan', `10${digits(salt, 4)}${digits(counter, 6)}`]);
    if (options.esic?.includes(key))
      kinds.push(['esic', `55${digits(salt, 3)}${digits(counter, 5)}`]);
    for (const [kind, value] of kinds) {
      const proposed = await as(st, st.team.hr, (s) =>
        proposeIdentifier(s, personId, { kind, value, effectiveFrom: '2026-01-01' }),
      );
      await as(st, st.approver, (s) => approveRequest(s, proposed.approvalRequestId));
    }
  }
}

/** Revises one person's annual pay (paise as text) from a date before the first month, so they are covered by ESI. */
export async function revisePay(
  st: Story,
  key: Key,
  annualPay: string,
  effectiveFrom = '2026-06-01',
): Promise<void> {
  const employmentId = st.team.employments[key];
  const pay = await as(st, st.team.hr, (s) =>
    proposePayAssignment(s, employmentId, {
      annualPay,
      effectiveFrom,
      reason: 'revision',
      note: 'Statutory test.',
    }),
  );
  await as(st, st.approver, (s) => approveRequest(s, pay.approvalRequestId));
}

/** Gives an existing login one more role, org-wide (a person who both records and could confirm). */
export async function grantExtraRole(st: Story, userId: string, roleKey: string): Promise<void> {
  const [role] = await st.t.client.db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, st.t.orgId), eq(roles.key, roleKey)));
  await st.t.client.db
    .insert(roleAssignments)
    .values({
      orgId: st.t.orgId,
      userId,
      roleId: role!.id,
      scopeType: 'all',
      effectiveFrom: '2024-04-01',
    })
    .onConflictDoNothing();
}
