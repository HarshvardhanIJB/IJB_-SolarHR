import { and, eq, isNull } from '@solarhr/db/orm';
import { sequenceFormats } from '@solarhr/db';
import {
  defineReferenceData,
  grantOnce,
  workflowOnce,
  type ReferenceContext,
  type WorkflowInput,
} from '@solarhr/core';
import { packsReference } from '@solarhr/module-rules';
import { ACTUALS_ENTITY, SEQUENCE_KIND, TRIP_ENTITY } from './constants';
import { TRAVEL_PACKS } from './packs';
import { ROLE_GRANTS } from './permissions';
import { registerTravelModule } from './register';

/*
 * Travel's reference data (WP-42), applied once per organisation: grants on the starter roles, the
 * approval workflow of a trip (reporting manager, then HR when a choice is above the entitlement,
 * as data), the workflow of actuals that are not as approved, the number format of trip serials
 * and the travel policy pack (its shape only). Ledger names and policy values are the company's
 * own: a real site enters them; the demo seed adds invented ones.
 */

const WORKFLOWS: WorkflowInput[] = [
  {
    entityType: TRIP_ENTITY,
    name: 'Trip request (reporting manager, HR when above the entitlement)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: [
      {
        name: 'Reporting manager',
        approver: { kind: 'resolver', ref: 'reporting_manager' },
        slaHours: 72,
        escalateAfterHours: 72,
        escalateTo: { kind: 'role', ref: 'hr_admin' },
      },
      {
        name: 'HR exception approval',
        approver: { kind: 'role', ref: 'hr_admin' },
        conditions: [{ fact: 'hasException', op: 'eq', value: true }],
        slaHours: 48,
      },
    ],
  },
  // Actuals that are not what was approved go back to the reporting manager.
  {
    entityType: ACTUALS_ENTITY,
    name: 'Trip actuals not as approved (reporting manager)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: [
      {
        name: 'Reporting manager',
        approver: { kind: 'resolver', ref: 'reporting_manager' },
        slaHours: 72,
        escalateAfterHours: 72,
        escalateTo: { kind: 'role', ref: 'hr_admin' },
      },
    ],
  },
];

/** Returns how many role permissions were added. */
export async function applyTravelReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'travel', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'travel', `travel:workflow:${workflow.entityType}:v1`, workflow);
  }

  // Trip serials: e.g. DHE-TRP-26-27-00001, gapless per legal entity and financial year.
  await ctx.once(`travel:sequence-format:${SEQUENCE_KIND}`, async () => {
    const [format] = await ctx.db
      .select({ id: sequenceFormats.id })
      .from(sequenceFormats)
      .where(
        and(
          eq(sequenceFormats.orgId, ctx.orgId),
          eq(sequenceFormats.kind, SEQUENCE_KIND),
          isNull(sequenceFormats.legalEntityId),
        ),
      );
    if (format) return false;
    await ctx.db.insert(sequenceFormats).values({
      orgId: ctx.orgId,
      legalEntityId: null,
      kind: SEQUENCE_KIND,
      template: '{ENTITY}-TRP-{FY_SHORT}-{SEQ:5}',
      reset: 'yearly',
      yearStartMonth: 4,
    });
    return true;
  });

  await packsReference(ctx, 'travel', TRAVEL_PACKS);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'travel',
  register: registerTravelModule,
  apply: async (ctx) => {
    await applyTravelReference(ctx);
  },
});
