import { roles, sequenceFormats } from '@solarhr/db';
import { corePermissions as p } from '../access/permissions';
import { defineReferenceData, type ReferenceContext } from '../reference/index';
import { grantOnce } from '../reference/items';
import { accessReference } from './access';
import { approvalsReference } from './approvals';
import { documentsReference } from './documents';
import { organisationReference } from './org';
import { peopleReference } from './people';
import { rulesAccessReference } from './rules';

/*
 * Core's reference data: the starter roles and their grants, the number formats, and the approval,
 * document, structure, people and rules-studio reference of the core seed files. Applied once per
 * organisation (packages/core/src/reference). The demo seed applies the same pieces, in its own
 * order, with demo ids and demo values.
 */

const read = (resource: string) => p[`core.${resource}.read` as keyof typeof p];
const referenceRead = [read('entity'), read('location'), read('department')];

/** Starter roles. Later modules add their permissions to these roles in their own seed step. */
export const starterRoles: {
  key: string;
  name: string;
  permissions: (string | [string, 'team' | 'self'])[];
}[] = [
  { key: 'admin', name: 'System administrator', permissions: ['core.*'] },
  {
    key: 'hr_admin',
    name: 'HR administrator',
    permissions: [
      p['core.org.read'],
      p['core.entity.read'],
      p['core.entity.manage'],
      p['core.location.read'],
      p['core.location.manage'],
      p['core.department.read'],
      p['core.department.manage'],
      p['core.bank_account.read'],
      p['core.bank_account.manage'],
      p['core.user.read'],
      p['core.user.manage'],
      p['core.role.read'],
      p['core.audit.read'],
      p['sensitive.aadhaar.reveal'],
      p['sensitive.pan.reveal'],
      p['sensitive.bank_account.reveal'],
    ],
  },
  {
    key: 'hr_executive',
    name: 'HR executive',
    permissions: [
      p['core.org.read'],
      ...referenceRead,
      p['core.bank_account.read'],
      p['core.user.read'],
      p['sensitive.aadhaar.reveal'],
      p['sensitive.pan.reveal'],
    ],
  },
  {
    key: 'hiring_manager',
    name: 'Hiring manager',
    permissions: [...referenceRead, [p['core.user.read'], 'team']],
  },
  { key: 'interviewer', name: 'Interviewer', permissions: [read('department'), read('location')] },
  {
    key: 'payroll',
    name: 'Payroll',
    permissions: [
      ...referenceRead,
      p['core.bank_account.read'],
      p['core.user.read'],
      p['sensitive.bank_account.reveal'],
      p['sensitive.pan.reveal'],
      p['sensitive.salary.reveal'],
    ],
  },
  {
    key: 'director',
    name: 'Director',
    permissions: [
      p['core.org.read'],
      ...referenceRead,
      p['core.bank_account.read'],
      p['core.user.read'],
      p['core.role.read'],
      p['core.audit.read'],
    ],
  },
  {
    key: 'employee',
    name: 'Employee',
    permissions: [...referenceRead, [p['core.user.read'], 'self']],
  },
  { key: 'candidate', name: 'Candidate', permissions: [[p['core.user.read'], 'self']] },
];

/** The starter roles (system roles) and their core grants. */
export async function rolesReference(ctx: ReferenceContext): Promise<void> {
  for (const role of starterRoles) {
    await ctx.once(`core:role:${role.key}`, async () => {
      const inserted = await ctx.db
        .insert(roles)
        .values({
          id: ctx.id(`role:${role.key}`),
          orgId: ctx.orgId,
          key: role.key,
          name: role.name,
          isSystem: true,
        })
        .onConflictDoNothing()
        .returning({ id: roles.id });
      return inserted.length > 0;
    });
  }
  await grantOnce(
    ctx,
    'core',
    Object.fromEntries(starterRoles.map((role) => [role.key, role.permissions])),
    '',
  );
}

const formats = [
  { kind: 'employee_code', template: '{ENTITY}{SEQ:4}', reset: 'never' as const },
  { kind: 'requisition', template: 'REQ/{ENTITY}/{FY_SHORT}/{SEQ:4}', reset: 'yearly' as const },
  { kind: 'offer', template: 'OFR/{ENTITY}/{FY_SHORT}/{SEQ:4}', reset: 'yearly' as const },
  { kind: 'voucher', template: 'EXP/{ENTITY}/{FY_SHORT}/{SEQ:5}', reset: 'yearly' as const },
];

/** The organisation-wide number formats (employee codes, requisitions, offers, vouchers). */
export async function formatsReference(ctx: ReferenceContext): Promise<void> {
  for (const format of formats) {
    await ctx.once(`core:sequence-format:${format.kind}`, async () => {
      const inserted = await ctx.db
        .insert(sequenceFormats)
        .values({
          id: ctx.id(`sequence-format:${format.kind}`),
          orgId: ctx.orgId,
          legalEntityId: null,
          kind: format.kind,
          template: format.template,
          reset: format.reset,
          yearStartMonth: 4,
        })
        .onConflictDoNothing()
        .returning({ id: sequenceFormats.id });
      return inserted.length > 0;
    });
  }
}

export const coreReference = defineReferenceData({
  module: 'core',
  async apply(ctx) {
    await rolesReference(ctx);
    await formatsReference(ctx);
    await approvalsReference(ctx);
    await accessReference(ctx);
    await documentsReference(ctx);
    await organisationReference(ctx);
    await peopleReference(ctx);
    await rulesAccessReference(ctx);
  },
});
