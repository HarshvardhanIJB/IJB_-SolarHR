import { createHash } from 'node:crypto';
import { and, eq, inArray } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  employments,
  positions,
  rolePermissions,
  roleAssignments,
  roles,
  salaryStructures,
  users,
  type Database,
} from '@solarhr/db';
import {
  approveRequest,
  insertWorkflowVersion,
  loadActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { registerCompensationApprovals } from './approvals';
import { listComponents, saveComponent } from './components';
import { proposeContribution } from './contributions';
import { proposePayAssignment } from './assignments';
import { DEMO_EFFECTIVE_FROM } from './demo-policy';
import { ensureCompensationPacks } from './seed-packs';
import { seedRevisionLetter } from './seed-revisions';
import { employmentFactsList } from './common';
import {
  ALLOWANCE_EXCEPTION,
  CONTRIBUTION_SETTING,
  GRADE_STRUCTURE,
  INCREMENT_ITEM,
  PAY_ASSIGNMENT,
  ROLE_GRANTS,
  STRUCTURE_VERSION,
} from './permissions';
import { policyBook, salaryBand, listGrades } from './policy';
import {
  createDraftVersion,
  createStructure,
  proposeGradeMap,
  submitStructureVersion,
} from './structures';
import { bandLevels } from './validate';

/*
 * Demo data for the invented organisation (WP-30): permissions on the starter roles, the approval
 * workflows, the three company-policy packs with invented demo versions, a component library, one
 * standard structure mapped to every grade, and approved pay and contribution settings for a few
 * invented people. Everything is made the way the product makes it: a maker proposes, a second
 * person approves through the approval engine. Idempotent: skipped once structure STD exists.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:compensation:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const MAKER_EMAIL = 'hradmin@demo.solarhr.test';
export const REVIEWER_EMAIL = 'comp.reviewer@demo.solarhr.test';

const WORKFLOWS = [
  { entityType: STRUCTURE_VERSION, name: 'Salary structure approval' },
  { entityType: GRADE_STRUCTURE, name: 'Grade structure approval' },
  { entityType: PAY_ASSIGNMENT, name: 'Pay assignment approval' },
  { entityType: CONTRIBUTION_SETTING, name: 'Contribution settings approval' },
  { entityType: ALLOWANCE_EXCEPTION, name: 'Allowance exception approval' },
  { entityType: INCREMENT_ITEM, name: 'Increment approval' },
];

const BANDED: readonly string[] = [PAY_ASSIGNMENT, INCREMENT_ITEM];

/** Seats whose holders get pay and settings in the demo (others stay open for the demo flows). */
export const DEMO_PAID_SEATS = [
  'POS-0002',
  'POS-0003',
  'POS-0004',
  'POS-0005',
  'POS-0007',
  'POS-0009',
];

export async function seedCompensation(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; structure: boolean; paid: number }> {
  registerCompensationApprovals();
  let permissions = 0;
  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const entry of list) {
      const [permission, limit] = typeof entry === 'string' ? [entry, null] : entry;
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: limit,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      permissions += inserted.length;
    }
  }
  for (const workflow of WORKFLOWS) {
    const id = demoId(`workflow:${workflow.entityType}:v1`);
    const [existing] = await db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (existing) continue;
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: workflow.entityType,
        name: workflow.name,
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 48 }],
      },
      { id },
    );
  }
  // Pay outside its grade band takes one more step: a second version of the two pay workflows.
  for (const workflow of WORKFLOWS.filter((w) => BANDED.includes(w.entityType))) {
    const id = demoId(`workflow:${workflow.entityType}:v2`);
    const [existing] = await db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (existing) continue;
    await insertWorkflowVersion(
      db,
      orgId,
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
      { id },
    );
  }
  await ensureCompensationPacks(db, orgId, { withDemoValues: options.demoData !== false });
  await seedRevisionLetter(db, orgId);
  if (options.demoData === false) return { permissions, structure: false, paid: 0 };

  const [done] = await db
    .select({ id: salaryStructures.id })
    .from(salaryStructures)
    .where(and(eq(salaryStructures.orgId, orgId), eq(salaryStructures.code, 'STD')));
  if (done) return { permissions, structure: false, paid: 0 };
  const paid = await seedDemoStructure(db, orgId);
  return { permissions, structure: true, paid };
}

async function userIdOf(db: Database, orgId: string, email: string): Promise<string> {
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.email, email)));
  if (!user) throw new Error(`Demo user ${email} is missing: run the core seed first`);
  return user.id;
}

/** The second HR reviewer of the compensation demo (no password: cannot sign in). */
async function ensureReviewer(db: Database, orgId: string): Promise<string> {
  const id = demoId('user:reviewer');
  await db
    .insert(users)
    .values({
      id,
      orgId,
      name: 'Meera Demo-Reviewer',
      email: REVIEWER_EMAIL,
      emailVerified: true,
      userType: 'staff',
    })
    .onConflictDoNothing();
  const [hrRole] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, orgId), eq(roles.key, 'hr_admin')));
  if (hrRole) {
    await db
      .insert(roleAssignments)
      .values({
        id: demoId('assignment:reviewer:hr_admin'),
        orgId,
        userId: id,
        roleId: hrRole.id,
        scopeType: 'all',
        effectiveFrom: '2024-04-01',
      })
      .onConflictDoNothing();
  }
  return id;
}

export const DEMO_COMPONENTS = [
  {
    code: 'basic',
    label: 'Basic',
    category: 'basic',
    formula: 'round_rupee(annual_pay * 50% / 12)',
    paid: true,
    taxable: true,
    prorate: true,
    description: 'Half of the annual pay, paid monthly.',
  },
  {
    code: 'hra',
    label: 'House rent allowance',
    category: 'hra',
    formula: 'round_rupee(basic * 40%)',
    paid: true,
    taxable: true,
    prorate: true,
    description: 'A share of basic.',
  },
  {
    code: 'conveyance',
    label: 'Conveyance allowance',
    category: 'conveyance',
    formula: 'lookup(grade_allowances.conveyance, grade)',
    paid: true,
    taxable: true,
    prorate: false,
    description: 'The grade entitlement, from the grade policy.',
  },
  {
    code: 'mobile',
    label: 'Mobile allowance',
    category: 'other_allowances',
    formula: 'lookup(grade_allowances.mobile, grade)',
    paid: true,
    taxable: true,
    prorate: false,
    description: 'The grade entitlement, from the grade policy.',
  },
  {
    code: 'special',
    label: 'Special allowance',
    category: 'other_allowances',
    formula: 'round_rupee(annual_pay / 12) - basic - hra - conveyance - mobile',
    paid: true,
    taxable: true,
    prorate: true,
    description: 'The balance of the monthly pay.',
  },
] as const;

async function seedDemoStructure(db: Database, orgId: string): Promise<number> {
  await ensureReviewer(db, orgId);
  const as = async <R>(email: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db, await loadActor(db, { orgId, userId: await userIdOf(db, orgId, email) }), work);
  const maker = <R>(work: (s: ScopedSession) => Promise<R>) => as(MAKER_EMAIL, work);
  const approve = async (requestId: string) => {
    await as(REVIEWER_EMAIL, (s) => approveRequest(s, requestId));
  };

  for (const component of DEMO_COMPONENTS) await maker((s) => saveComponent(s, component));
  const structure = await maker((s) =>
    createStructure(s, {
      code: 'STD',
      name: 'Staff standard',
      description: 'The default structure of salaried staff.',
    }),
  );
  const gradeCodes = await maker(async (s) => (await listGrades(s)).map((g) => g.code));
  const gradeRows = await maker((s) => listGrades(s));

  const library = await maker((s) => listComponents(s));
  const draft = await maker((s) =>
    createDraftVersion(s, structure.id, {
      effectiveFrom: DEMO_EFFECTIVE_FROM,
      changeNote: 'First version.',
      grades: gradeCodes,
      levels: [],
      components: library
        .filter((c) => DEMO_COMPONENTS.some((d) => d.code === c.code))
        .sort(
          (a, b) =>
            DEMO_COMPONENTS.findIndex((d) => d.code === a.code) -
            DEMO_COMPONENTS.findIndex((d) => d.code === b.code),
        )
        .map((c) => ({
          code: c.code,
          revision: c.revision,
          label: c.label,
          category: c.category,
          formula: c.formula,
          eligibility: c.eligibility,
          paid: c.paid,
          taxable: c.taxable,
          prorate: c.prorate,
        })),
    }),
  );
  const submitted = await maker((s) => submitStructureVersion(s, draft.id));
  await approve(submitted.approvalRequestId);

  for (const grade of gradeRows) {
    const map = await maker((s) =>
      proposeGradeMap(s, {
        gradeId: grade.id,
        structureId: structure.id,
        effectiveFrom: DEMO_EFFECTIVE_FROM,
      }),
    );
    await approve(map.approvalRequestId);
  }

  // Pay and contribution settings for the invented people in a few seats.
  const seatRows = await db
    .select({ code: positions.code, employmentId: employments.id })
    .from(employments)
    .innerJoin(positions, eq(positions.id, employments.positionId))
    .where(and(eq(employments.orgId, orgId), inArray(positions.code, DEMO_PAID_SEATS)));
  let paid = 0;
  for (const row of seatRows) {
    const facts = await maker(async (s) => {
      const list = await employmentFactsList(s, DEMO_EFFECTIVE_FROM, 'compensation.pay.manage');
      return list.find((f) => f.employmentId === row.employmentId);
    });
    const stateCode = facts?.stateCode;
    if (!facts || !stateCode) continue;
    const band = await maker(async (s) =>
      salaryBand(await policyBook(s), facts.gradeCode, DEMO_EFFECTIVE_FROM),
    );
    if (!band) continue;
    // The middle of the band, to a whole thousand rupees.
    const middle = bandLevels(band)[1]!;
    const annual = (middle / 100_000n) * 100_000n;
    const effectiveFrom =
      facts.startDate > DEMO_EFFECTIVE_FROM ? facts.startDate : DEMO_EFFECTIVE_FROM;
    const pay = await maker((s) =>
      proposePayAssignment(s, row.employmentId, {
        annualPay: annual.toString(),
        effectiveFrom,
        reason: 'revision',
        note: 'Demo data.',
      }),
    );
    await approve(pay.approvalRequestId);
    const setting = await maker((s) =>
      proposeContribution(s, row.employmentId, {
        effectiveFrom,
        pfMember: true,
        pfRestrictToCeiling: true,
        pfEpsMember: true,
        pfVoluntary: { kind: 'none' },
        stateCode,
        minWage: null,
        note: 'Demo data.',
      }),
    );
    await approve(setting.approvalRequestId);
    paid += 1;
  }
  return paid;
}
