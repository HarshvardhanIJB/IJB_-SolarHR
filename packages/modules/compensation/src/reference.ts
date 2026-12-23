import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { packsReference } from '@solarhr/module-rules';
import { registerCompensationApprovals } from './approvals';
import { COMPENSATION_PACKS } from './packs';
import {
  ALLOWANCE_EXCEPTION,
  CONTRIBUTION_SETTING,
  GRADE_STRUCTURE,
  INCREMENT_ITEM,
  PAY_ASSIGNMENT,
  ROLE_GRANTS,
  STRUCTURE_VERSION,
} from './permissions';
import { revisionLetterReference } from './seed-revisions';

/*
 * Compensation's reference data (WP-30), applied once per organisation: grants on the starter
 * roles, the approval workflows (a second version of the two pay workflows adds a step for pay
 * outside its grade band), the three company-policy packs (their shapes only) and the revision
 * letter's document type and template. Components, structures, policy versions and pay are the
 * company's own: a real site enters them; the demo seed adds invented ones.
 */

const WORKFLOWS = [
  { entityType: STRUCTURE_VERSION, name: 'Salary structure approval' },
  { entityType: GRADE_STRUCTURE, name: 'Grade structure approval' },
  { entityType: PAY_ASSIGNMENT, name: 'Pay assignment approval' },
  { entityType: CONTRIBUTION_SETTING, name: 'Contribution settings approval' },
  { entityType: ALLOWANCE_EXCEPTION, name: 'Allowance exception approval' },
  { entityType: INCREMENT_ITEM, name: 'Increment approval' },
];

const BANDED: readonly string[] = [PAY_ASSIGNMENT, INCREMENT_ITEM];

/** Returns how many role permissions were added. */
export async function applyCompensationReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'compensation', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'compensation', `compensation:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'admin',
      steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 48 }],
    });
  }
  // Pay outside its grade band takes one more step: a second version of the two pay workflows.
  for (const workflow of WORKFLOWS.filter((w) => BANDED.includes(w.entityType))) {
    await workflowOnce(
      ctx,
      'compensation',
      `compensation:workflow:${workflow.entityType}:v2`,
      {
        entityType: workflow.entityType,
        name: workflow.name,
        effectiveFrom: new Date('2024-04-02T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: [
          { name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 48 },
          {
            name: 'Outside the grade band',
            approver: { kind: 'role', ref: 'payroll' },
            conditions: [{ fact: 'outOfBand', op: 'eq', value: 'yes' }],
            slaHours: 48,
          },
        ],
      },
      2,
    );
  }
  await packsReference(ctx, 'compensation', COMPENSATION_PACKS);
  await revisionLetterReference(ctx);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'compensation',
  register: registerCompensationApprovals,
  apply: async (ctx) => {
    await applyCompensationReference(ctx);
  },
});
