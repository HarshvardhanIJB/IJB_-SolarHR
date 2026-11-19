import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  costCentres,
  designations,
  employments,
  grades,
  numberSequences,
  people,
  positionDescriptions,
  positions,
  positionVersions,
  rolePermissions,
  sequenceFormats,
  type Executor,
} from '@solarhr/db';
import { insertWorkflowVersion } from '../approvals/workflows';

/*
 * WP-10 seed additions for the invented demo org: the grade master (C-Suite, L1 to L9), a few
 * designations and cost centres, a small organisation of fifteen seats (some vacant, one frozen,
 * one planned) held by invented people, and the approval workflows for structure changes and
 * hierarchy imports. Demo data, not policy. Idempotent.
 */

type SeedId = (name: string) => string;

const EFFECTIVE_FROM = '2024-04-01';

const orgRead = [
  'org.grade.read',
  'org.designation.read',
  'org.cost_centre.read',
  'org.position.read',
  'org.person.read',
];

const rolePermissionAdditions: Record<string, string[]> = {
  admin: ['org.*'],
  hr_admin: [
    ...orgRead,
    'org.position.manage',
    'org.person.contact.read',
    'org.grade.manage',
    'org.designation.manage',
    'org.cost_centre.manage',
    'org.import.read',
    'org.import.manage',
  ],
  hr_executive: [...orgRead, 'org.person.contact.read', 'org.import.read'],
  hiring_manager: [...orgRead, 'org.position.manage'],
  interviewer: ['org.grade.read', 'org.designation.read'],
  payroll: [
    'org.grade.read',
    'org.designation.read',
    'org.cost_centre.read',
    'org.position.read',
    'org.person.read',
  ],
  director: orgRead,
  employee: ['org.grade.read', 'org.designation.read', 'org.cost_centre.read'],
};

const gradeRows = [
  { code: 'C-SUITE', label: 'C-Suite', rank: 0 },
  ...Array.from({ length: 9 }, (_, i) => ({ code: `L${i + 1}`, label: `L${i + 1}`, rank: i + 1 })),
];

const designationRows = [
  { code: 'CEO', name: 'Chief Executive Officer' },
  { code: 'CFO', name: 'Chief Financial Officer' },
  { code: 'HEAD', name: 'Head of Department' },
  { code: 'MGR', name: 'Manager' },
  { code: 'SR-ENG', name: 'Senior Engineer' },
  { code: 'ENG', name: 'Engineer' },
  { code: 'EXEC', name: 'Executive' },
  { code: 'ANALYST', name: 'Analyst' },
];

const costCentreRows = [
  { code: 'CC-100', name: 'Corporate' },
  { code: 'CC-200', name: 'Engineering and design' },
  { code: 'CC-300', name: 'Projects and sites' },
];

interface SeatSeed {
  code: string;
  title: string;
  designation: string;
  dept: string;
  grade: string;
  entity: 'DHE' | 'DHP';
  location: string;
  reportsTo: string | null;
  inferred?: boolean;
  head?: boolean;
  status?: 'active' | 'frozen' | 'planned';
  /** Staff user key (the person is linked to that login) or an invented person's name; none = vacant. */
  holder?: { user: string; name: string } | { name: string };
  costCentre: string;
}

const seats: SeatSeed[] = [
  {
    code: 'POS-0001',
    title: 'Chief Executive Officer',
    designation: 'CEO',
    dept: 'EXEC',
    grade: 'C-SUITE',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: null,
    head: true,
    holder: { user: 'director', name: 'Ananya Demo-Sen' },
    costCentre: 'CC-100',
  },
  {
    code: 'POS-0002',
    title: 'Head of Human Resources',
    designation: 'HEAD',
    dept: 'HR',
    grade: 'L1',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: 'POS-0001',
    head: true,
    holder: { user: 'hradmin', name: 'Kavita Demo-Rao' },
    costCentre: 'CC-100',
  },
  {
    code: 'POS-0003',
    title: 'HR Executive',
    designation: 'EXEC',
    dept: 'HR',
    grade: 'L5',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: 'POS-0002',
    holder: { user: 'hrexec', name: 'Rohan Demo-Iyer' },
    costCentre: 'CC-100',
  },
  {
    code: 'POS-0004',
    title: 'Head of Engineering',
    designation: 'HEAD',
    dept: 'ENG',
    grade: 'L1',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: 'POS-0001',
    head: true,
    holder: { user: 'manager', name: 'Farhan Demo-Sheikh' },
    costCentre: 'CC-200',
  },
  {
    code: 'POS-0005',
    title: 'Senior Design Engineer',
    designation: 'SR-ENG',
    dept: 'ENG',
    grade: 'L4',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: 'POS-0004',
    holder: { user: 'employee', name: 'Sameer Demo-Patil' },
    costCentre: 'CC-200',
  },
  {
    code: 'POS-0006',
    title: 'Design Engineer',
    designation: 'ENG',
    dept: 'ENG',
    grade: 'L6',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: 'POS-0005',
    costCentre: 'CC-200',
  },
  {
    code: 'POS-0007',
    title: 'Design Engineer',
    designation: 'ENG',
    dept: 'ENG',
    grade: 'L5',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: 'POS-0004',
    holder: { user: 'interviewer', name: 'Lakshmi Demo-Menon' },
    costCentre: 'CC-200',
  },
  {
    code: 'POS-0008',
    title: 'Chief Financial Officer',
    designation: 'CFO',
    dept: 'FIN',
    grade: 'C-SUITE',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: 'POS-0001',
    head: true,
    holder: { name: 'Isha Demo-Banerjee' },
    costCentre: 'CC-100',
  },
  {
    code: 'POS-0009',
    title: 'Payroll Manager',
    designation: 'MGR',
    dept: 'FIN',
    grade: 'L3',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: 'POS-0008',
    holder: { user: 'payroll', name: 'Vikram Demo-Bose' },
    costCentre: 'CC-100',
  },
  {
    code: 'POS-0010',
    title: 'Procurement Manager',
    designation: 'MGR',
    dept: 'PROC',
    grade: 'L3',
    entity: 'DHP',
    location: 'AMD-BR',
    reportsTo: 'POS-0001',
    head: true,
    costCentre: 'CC-300',
  },
  {
    code: 'POS-0011',
    title: 'Head of Projects',
    designation: 'HEAD',
    dept: 'PROJ',
    grade: 'L1',
    entity: 'DHP',
    location: 'AMD-BR',
    reportsTo: 'POS-0001',
    head: true,
    holder: { name: 'Tarun Demo-Joshi' },
    costCentre: 'CC-300',
  },
  {
    code: 'POS-0012',
    title: 'Site Engineer',
    designation: 'ENG',
    dept: 'SITE',
    grade: 'L6',
    entity: 'DHP',
    location: 'GJ-SITE-01',
    reportsTo: 'POS-0011',
    holder: { name: 'Neha Demo-Kapoor' },
    costCentre: 'CC-300',
  },
  {
    code: 'POS-0013',
    title: 'Quality Engineer',
    designation: 'ENG',
    dept: 'QA',
    grade: 'L6',
    entity: 'DHP',
    location: 'AMD-BR',
    reportsTo: 'POS-0011',
    inferred: true,
    costCentre: 'CC-300',
  },
  {
    code: 'POS-0014',
    title: 'Sales Manager',
    designation: 'MGR',
    dept: 'SALES',
    grade: 'L3',
    entity: 'DHP',
    location: 'AMD-BR',
    reportsTo: 'POS-0001',
    head: true,
    status: 'frozen',
    costCentre: 'CC-100',
  },
  {
    code: 'POS-0015',
    title: 'Data Analyst',
    designation: 'ANALYST',
    dept: 'IT',
    grade: 'L6',
    entity: 'DHE',
    location: 'PUN-HO',
    reportsTo: 'POS-0001',
    head: true,
    status: 'planned',
    costCentre: 'CC-100',
  },
];

const workflows: { seedName: string; entityType: string; name: string }[] = [
  {
    seedName: 'workflow:org.position_change:v1',
    entityType: 'org.position_change',
    name: 'Position change approval (demo)',
  },
  {
    seedName: 'workflow:org.import_batch:v1',
    entityType: 'org.import_batch',
    name: 'Organisation import approval (demo)',
  },
];

export async function seedOrganisation(tx: Executor, orgId: string, seedId: SeedId): Promise<void> {
  for (const [roleKey, permissionList] of Object.entries(rolePermissionAdditions)) {
    for (const permission of permissionList) {
      await tx
        .insert(rolePermissions)
        .values({
          id: seedId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: seedId(`role:${roleKey}`),
          permission,
        })
        .onConflictDoNothing();
    }
  }
  for (const grade of gradeRows) {
    await tx
      .insert(grades)
      .values({ id: seedId(`grade:${grade.code}`), orgId, ...grade })
      .onConflictDoNothing();
  }
  for (const designation of designationRows) {
    await tx
      .insert(designations)
      .values({ id: seedId(`designation:${designation.code}`), orgId, ...designation })
      .onConflictDoNothing();
  }
  for (const centre of costCentreRows) {
    await tx
      .insert(costCentres)
      .values({ id: seedId(`cost-centre:${centre.code}`), orgId, ...centre })
      .onConflictDoNothing();
  }
  await tx
    .insert(sequenceFormats)
    .values({
      id: seedId('sequence-format:position'),
      orgId,
      legalEntityId: null,
      kind: 'position',
      template: 'POS-{SEQ:4}',
      reset: 'never',
      yearStartMonth: 4,
    })
    .onConflictDoNothing();
  await tx
    .insert(numberSequences)
    .values({
      id: seedId('number-sequence:position'),
      orgId,
      legalEntityId: null,
      kind: 'position',
      periodKey: 'all',
      lastValue: BigInt(seats.length),
    })
    .onConflictDoNothing();

  for (const seat of seats) {
    const positionId = seedId(`position:${seat.code}`);
    await tx
      .insert(positions)
      .values({ id: positionId, orgId, code: seat.code })
      .onConflictDoNothing();
    // Skip seats that already have any version: later approved changes must not be overlapped.
    const [hasVersion] = await tx
      .select({ id: positionVersions.id })
      .from(positionVersions)
      .where(eq(positionVersions.positionId, positionId))
      .limit(1);
    if (!hasVersion)
      await tx
        .insert(positionVersions)
        .values({
          id: seedId(`position-version:${seat.code}:1`),
          orgId,
          positionId,
          effectiveFrom: EFFECTIVE_FROM,
          status: seat.status ?? 'active',
          title: seat.title,
          designationId: seedId(`designation:${seat.designation}`),
          departmentId: seedId(`department:${seat.dept}`),
          gradeId: seedId(`grade:${seat.grade}`),
          legalEntityId: seedId(`entity:${seat.entity}`),
          locationId: seedId(`location:${seat.location}`),
          costCentreId: seedId(`cost-centre:${seat.costCentre}`),
          reportsToPositionId: seat.reportsTo ? seedId(`position:${seat.reportsTo}`) : null,
          reportsToInferred: seat.inferred ?? false,
          isDepartmentHead: seat.head ?? false,
          changeReason: 'Demo data',
        })
        .onConflictDoNothing();
    if (!seat.holder) continue;
    const personId = seedId(`person:${seat.code}`);
    await tx
      .insert(people)
      .values({
        id: personId,
        orgId,
        fullName: seat.holder.name,
        workEmail: 'user' in seat.holder ? `${seat.holder.user}@demo.solarhr.test` : null,
        phone: null,
        userId: 'user' in seat.holder ? seedId(`user:${seat.holder.user}`) : null,
      })
      .onConflictDoNothing();
    await tx
      .insert(employments)
      .values({
        id: seedId(`employment:${seat.code}`),
        orgId,
        personId,
        positionId,
        startDate: EFFECTIVE_FROM,
        source: 'seed',
      })
      .onConflictDoNothing();
  }

  for (const [code, summary, lines] of [
    [
      'POS-0004',
      'Leads engineering and design for all solar projects.',
      [
        'Own the design standards and review process',
        'Plan engineering capacity with the head of projects',
        'Sign off design changes before issue',
      ],
    ],
    [
      'POS-0005',
      'Prepares and reviews solar plant designs.',
      ['Prepare single-line diagrams and layouts', 'Review designs by junior engineers'],
    ],
  ] as const) {
    await tx
      .insert(positionDescriptions)
      .values({
        id: seedId(`position-description:${code}:1`),
        orgId,
        positionId: seedId(`position:${code}`),
        version: 1,
        summary,
        responsibilities: [...lines],
        effectiveFrom: EFFECTIVE_FROM,
      })
      .onConflictDoNothing();
  }

  for (const workflow of workflows) {
    const id = seedId(workflow.seedName);
    const [existing] = await tx
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (existing) continue;
    await insertWorkflowVersion(
      tx,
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
}
