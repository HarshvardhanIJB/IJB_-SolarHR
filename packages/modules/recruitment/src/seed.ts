import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  agencies,
  approvalRequests,
  approvalRequestSteps,
  approvalWorkflows,
  documentTypes,
  jdTemplates,
  jdTemplateVersions,
  jobOpenings,
  locations,
  requisitions,
  rolePermissions,
  roleAssignments,
  roles,
  sequenceFormats,
  sourceTypes,
  trackingLinks,
  users,
  type Database,
  type Executor,
} from '@solarhr/db';
import {
  approveRequest,
  insertWorkflowVersion,
  loadActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { positionIdsByCode } from '@solarhr/module-org';
import {
  closeRequisition,
  createRequisition,
  getRequisition,
  registerRequisitionApproval,
  submitRequisition,
} from './requisitions/service';
import { createOpening, publishOpening, updateOpening } from './openings/service';
import { addDaysISO, orgToday } from './util';
import { RESUME_MAX_BYTES, RESUME_MEDIA_TYPES } from './applications/validate';
import { SOURCE_KEYS } from './sources/service';
import { seedPipelineReference } from './pipeline/seed';
import { seedInterviewReference } from './interviews/seed';

/*
 * Demo data for the invented organisation (WP-13): permissions on the starter roles, source types,
 * the resume document type, the requisition workflow, a few job description templates, two demo
 * requisitions and one published opening. Everything here is invented. The director threshold in
 * the workflow is a demo value, not policy. Idempotent: stable ids, inserts skip what exists.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:recruitment:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const ALL = [
  'recruitment.requisition.read',
  'recruitment.requisition.create',
  'recruitment.requisition.manage',
  'recruitment.opening.read',
  'recruitment.opening.manage',
  'recruitment.jd.read',
  'recruitment.jd.manage',
  'recruitment.source.read',
  'recruitment.source.manage',
  'recruitment.application.read',
  'recruitment.application.create',
  'recruitment.application.contact.read',
];

const rolePermissionAdditions: Record<string, string[]> = {
  admin: ['recruitment.*'],
  hr_admin: ALL,
  hr_executive: ALL.filter(
    (p) => !['recruitment.requisition.manage', 'recruitment.source.manage'].includes(p),
  ),
  hiring_manager: [
    'recruitment.requisition.read',
    'recruitment.requisition.create',
    'recruitment.opening.read',
    'recruitment.jd.read',
    'recruitment.application.read',
    'documents.document.read',
  ],
  director: ['recruitment.requisition.read', 'recruitment.opening.read', 'recruitment.jd.read'],
};

const SOURCE_NAMES: Record<(typeof SOURCE_KEYS)[number], string> = {
  career_page: 'Career page',
  referral: 'Employee referral',
  agency: 'Agency',
  job_board: 'Job board',
  walk_in: 'Walk-in',
  internal_move: 'Internal move',
};

/** Director approval applies to grades at or above this rank (0 = C-Suite, 3 = L3). Demo value. */
export const DEMO_DIRECTOR_GRADE_RANK = 3;

export const REQUISITION_WORKFLOW_NAME = 'Manpower requisition approval (by grade, demo)';

const templates = [
  {
    name: 'Design Engineer',
    summary:
      'Prepare and check solar plant designs: layouts, single-line diagrams and yield estimates for rooftop and ground-mount projects.',
    responsibilities: [
      'Prepare layouts and single-line diagrams for new projects',
      'Run yield and shading studies and document the assumptions',
      'Check designs against the site survey and the client brief',
      'Coordinate design changes with procurement and the site team',
    ],
    requirements:
      'B.E./B.Tech in Electrical or Mechanical engineering. Experience with solar design tools is an advantage.',
  },
  {
    name: 'Site Engineer',
    summary:
      'Run day-to-day installation on a solar site and keep work to the approved design, quality plan and safety rules.',
    responsibilities: [
      'Plan and supervise installation work packages',
      'Check material received against the bill of quantities',
      'Record daily progress and raise site issues early',
      'Follow the safety plan and report incidents the same day',
    ],
    requirements:
      'Diploma or degree in Electrical or Civil engineering. Comfortable working on site.',
  },
  {
    name: 'HR Executive',
    summary:
      'Support hiring, onboarding and employee records for a growing engineering and projects team.',
    responsibilities: [
      'Screen applications and schedule interviews',
      'Prepare onboarding documents and welcome new joiners',
      'Keep employee records accurate and up to date',
    ],
    requirements: 'Graduate with one to three years in HR operations. Clear written communication.',
  },
];

export interface RecruitmentSeedSummary {
  permissions: number;
  workflowAdded: boolean;
  templates: number;
  /** Demo requisitions made through the services in this run (0 when they already existed). */
  demoRequisitions: number;
}

async function seedReferenceData(
  tx: Executor,
  orgId: string,
): Promise<Omit<RecruitmentSeedSummary, 'demoRequisitions'>> {
  let permissionCount = 0;
  for (const [roleKey, list] of Object.entries(rolePermissionAdditions)) {
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const permission of list) {
      await tx
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
        })
        .onConflictDoNothing();
      permissionCount += 1;
    }
  }

  for (const key of SOURCE_KEYS) {
    await tx
      .insert(sourceTypes)
      .values({ id: demoId(`source:${key}`), orgId, key, name: SOURCE_NAMES[key] })
      .onConflictDoNothing();
  }

  await tx
    .insert(documentTypes)
    .values({
      id: demoId('document-type:resume'),
      orgId,
      key: 'resume',
      name: 'Resume',
      allowedMediaTypes: [...RESUME_MEDIA_TYPES],
      maxSizeBytes: RESUME_MAX_BYTES,
      readPermission: 'recruitment.application.read',
      retentionDays: 730,
    })
    .onConflictDoNothing();

  for (const [kind, template] of [
    ['requisition', 'REQ/{ENTITY}/{FY_SHORT}/{SEQ:4}'],
    ['application', 'APP/{FY_SHORT}/{SEQ:5}'],
  ] as const) {
    const [existing] = await tx
      .select({ id: sequenceFormats.id })
      .from(sequenceFormats)
      .where(and(eq(sequenceFormats.orgId, orgId), eq(sequenceFormats.kind, kind)));
    if (!existing) {
      await tx
        .insert(sequenceFormats)
        .values({ orgId, legalEntityId: null, kind, template, reset: 'yearly', yearStartMonth: 4 });
    }
  }

  // Workflow: department head, HR, then a director step when the seat's grade rank is at or
  // below the threshold. The threshold is data in the workflow, not code.
  const [workflow] = await tx
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(
      and(
        eq(approvalWorkflows.orgId, orgId),
        eq(approvalWorkflows.entityType, 'recruitment.requisition'),
        eq(approvalWorkflows.name, REQUISITION_WORKFLOW_NAME),
      ),
    );
  if (!workflow) {
    await insertWorkflowVersion(
      tx,
      orgId,
      {
        entityType: 'recruitment.requisition',
        name: REQUISITION_WORKFLOW_NAME,
        effectiveFrom: new Date('2024-05-01T00:00:00+05:30'),
        fallbackRoleKey: 'hr_admin',
        steps: [
          {
            name: 'Department head',
            approver: { kind: 'resolver', ref: 'department_head' },
            slaHours: 48,
            escalateAfterHours: 24,
            escalateTo: { kind: 'role', ref: 'hr_admin' },
          },
          { name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 48 },
          {
            name: 'Director approval',
            approver: { kind: 'role', ref: 'director' },
            conditions: [{ fact: 'gradeRank', op: 'lte', value: DEMO_DIRECTOR_GRADE_RANK }],
            slaHours: 72,
          },
        ],
      },
      { id: demoId('workflow:recruitment.requisition:v2') },
    );
  }

  for (const t of templates) {
    const templateId = demoId(`jd-template:${t.name}`);
    await tx
      .insert(jdTemplates)
      .values({ id: templateId, orgId, name: t.name })
      .onConflictDoNothing();
    await tx
      .insert(jdTemplateVersions)
      .values({
        id: demoId(`jd-template:${t.name}:1`),
        orgId,
        templateId,
        version: 1,
        summary: t.summary,
        responsibilities: t.responsibilities,
        requirements: t.requirements,
      })
      .onConflictDoNothing();
  }

  await tx
    .insert(agencies)
    .values({
      id: demoId('agency:talent-partners'),
      orgId,
      name: 'Demo Talent Partners (invented)',
      contactName: 'Priya Demo-Agency',
      contactEmail: 'desk@talent.demo.solarhr.test',
      feeTerms:
        '8.33% of first-year fixed pay, payable 30 days after joining; replacement within 90 days.',
      feePercent: '8.33',
      agreementFrom: '2024-04-01',
      agreementTo: '2027-03-31',
    })
    .onConflictDoNothing();

  return { permissions: permissionCount, workflowAdded: !workflow, templates: templates.length };
}

/** Staff user who is the second HR reviewer in the demo (no password: cannot sign in). */
const REVIEWER_EMAIL = 'reviewer@demo.solarhr.test';

async function userIdOf(ex: Executor, orgId: string, email: string): Promise<string> {
  const [user] = await ex
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.email, email)));
  if (!user) throw new Error(`Demo user ${email} is missing: run the core seed first`);
  return user.id;
}

/**
 * Demo requisitions are made the way the product makes them: a maker creates and submits, the
 * approvers decide step by step through the approval engine, HR makes and publishes the opening.
 * Only what cannot be set through a service is pinned afterwards (numbers, dates, the page address)
 * so the demo looks the same on every run. Skipped when `REQ/DEMO/0001` already exists.
 */
async function seedDemoRequisitions(db: Database, orgId: string): Promise<number> {
  const [done] = await db
    .select({ id: requisitions.id })
    .from(requisitions)
    .where(and(eq(requisitions.orgId, orgId), eq(requisitions.number, 'REQ/DEMO/0001')));
  if (done) return 0;
  // The seed runs as its own process: the approval entity must be registered here.
  registerRequisitionApproval();

  // A second HR administrator, so HR review and the first step are decided by different people.
  const [hrRole] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, orgId), eq(roles.key, 'hr_admin')));
  const reviewerId = demoId('user:reviewer');
  await db
    .insert(users)
    .values({
      id: reviewerId,
      orgId,
      name: 'Nisha Demo-Reviewer',
      email: REVIEWER_EMAIL,
      emailVerified: true,
      userType: 'staff',
    })
    .onConflictDoNothing();
  if (hrRole) {
    await db
      .insert(roleAssignments)
      .values({
        id: demoId('assignment:reviewer:hr_admin'),
        orgId,
        userId: reviewerId,
        roleId: hrRole.id,
        scopeType: 'all',
        effectiveFrom: '2024-04-01',
      })
      .onConflictDoNothing();
  }

  const as = async <R>(email: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db, await loadActor(db, { orgId, userId: await userIdOf(db, orgId, email) }), work);
  const [qa] = await db
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.code, 'AMD-BR')));
  const manager = await userIdOf(db, orgId, 'manager@demo.solarhr.test');
  const today = await orgToday(db, orgId);
  const seats = await as('admin@demo.solarhr.test', (s) =>
    positionIdsByCode(s, ['POS-0013', 'POS-0006']),
  );
  const quality = seats.get('POS-0013');
  const design = seats.get('POS-0006');
  if (!quality || !design || !qa) return 0;

  const approve = async (email: string, requisitionId: string, viewer: string) => {
    const view = await as(viewer, (s) => getRequisition(s, requisitionId));
    await as(email, (s) => approveRequest(s, view.approvalRequestId!));
  };
  const settle = async (requisitionId: string, viewer: string, expected: string) => {
    const view = await as(viewer, (s) => getRequisition(s, requisitionId));
    if (view.state !== expected)
      throw new Error(`Demo requisition ended ${view.state}, not ${expected}`);
  };

  // 1. Quality Engineer: approved by the HR administrators (the department has no head seat
  //    filled, so the first step falls to HR), with a published opening.
  const maker1 = 'admin@demo.solarhr.test';
  const r1 = await as(maker1, (s) =>
    createRequisition(s, {
      positionId: quality,
      reason: 'replacement',
      replacedLeftOn: '2026-09-30',
      budgetMinPaise: '60000000',
      budgetMaxPaise: '84000000',
      targetJoinDate: addDaysISO(today, 60),
      justification: 'Replaces the engineer who left in September; site inspections are queuing.',
      hiringManagerUserId: manager,
    }),
  );
  await as(maker1, (s) => submitRequisition(s, r1.id));
  await approve('hradmin@demo.solarhr.test', r1.id, maker1);
  await approve(REVIEWER_EMAIL, r1.id, maker1);
  await settle(r1.id, maker1, 'approved');

  const opening = await as('hradmin@demo.solarhr.test', (s) =>
    createOpening(s, { requisitionId: r1.id, jd: { source: 'none' } }),
  );
  // The seat has no description: the demo's own text, written as the opening's job description.
  await db
    .update(jobOpenings)
    .set({
      slug: 'quality-engineer-ahmedabad-demo',
      jdSource: 'seed',
      jdSummary:
        'Inspect installation work against the approved design and quality plan, and close out findings with the site teams.',
      jdResponsibilities: [
        'Carry out stage inspections on site and record findings with photographs',
        'Raise non-conformance reports and follow them to closure',
        'Check test results before handover',
      ],
      jdRequirements: 'Diploma or degree in Electrical or Mechanical engineering.',
    })
    .where(eq(jobOpenings.id, opening.id));
  await as('hradmin@demo.solarhr.test', (s) =>
    updateOpening(s, opening.id, {
      summary:
        'Join the quality team that inspects our solar plants before they are handed over. Site visits across Gujarat.',
      locationId: qa.id,
      locationLabel: qa.name,
      keyRequirements: [
        'Two or more years in construction or solar quality',
        'Comfortable travelling to sites',
      ],
      experienceMinYears: 2,
      experienceMaxYears: 6,
      closesOn: '2027-12-31',
    }),
  );
  await as('hradmin@demo.solarhr.test', (s) => publishOpening(s, opening.id));
  const [jobBoard] = await db
    .select({ id: sourceTypes.id })
    .from(sourceTypes)
    .where(and(eq(sourceTypes.orgId, orgId), eq(sourceTypes.key, 'job_board')));
  if (jobBoard) {
    await db
      .insert(trackingLinks)
      .values({
        id: demoId('tracking:quality:board'),
        orgId,
        openingId: opening.id,
        sourceTypeId: jobBoard.id,
        label: 'Demo job board',
        ref: 'demoboard',
      })
      .onConflictDoNothing();
  }

  // 2. Design Engineer: approved by the head of Engineering and HR, then closed when the work
  //    moved to another team.
  const maker2 = 'hrexec@demo.solarhr.test';
  const r2 = await as(maker2, (s) =>
    createRequisition(s, {
      positionId: design,
      reason: 'replacement',
      budgetMinPaise: '55000000',
      budgetMaxPaise: '72000000',
      targetJoinDate: addDaysISO(today, 60),
      justification: 'Earlier hire that was closed when the work moved to another team.',
      hiringManagerUserId: manager,
    }),
  );
  await as(maker2, (s) => submitRequisition(s, r2.id));
  await approve('manager@demo.solarhr.test', r2.id, maker2);
  await approve('hradmin@demo.solarhr.test', r2.id, maker2);
  await settle(r2.id, maker2, 'approved');
  await as('hradmin@demo.solarhr.test', (s) =>
    closeRequisition(s, r2.id, 'Work moved to another team'),
  );

  // Pinned so the demo reads the same on every run (numbers, dates).
  await db
    .update(requisitions)
    .set({
      number: 'REQ/DEMO/0001',
      targetJoinDate: '2027-01-15',
      decidedAt: new Date('2026-10-12T10:00:00+05:30'),
    })
    .where(eq(requisitions.id, r1.id));
  await db
    .update(requisitions)
    .set({
      number: 'REQ/DEMO/0002',
      targetJoinDate: '2026-06-01',
      closedAt: new Date('2026-07-20T10:00:00+05:30'),
    })
    .where(eq(requisitions.id, r2.id));
  // The decisions of the approval steps carry fixed dates too.
  for (const [requisitionId, days] of [
    [r1.id, ['2026-10-11', '2026-10-12']],
    [r2.id, ['2026-05-10', '2026-05-12']],
  ] as const) {
    const [request] = await db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, requisitionId));
    for (const [index, day] of days.entries()) {
      await db
        .update(approvalRequestSteps)
        .set({ completedAt: new Date(`${day}T10:00:00+05:30`) })
        .where(
          and(
            eq(approvalRequestSteps.requestId, request!.id),
            eq(approvalRequestSteps.stepOrder, index + 1),
          ),
        );
    }
  }
  await db
    .update(jobOpenings)
    .set({ publishedAt: new Date('2026-10-15T10:00:00+05:30') })
    .where(eq(jobOpenings.id, opening.id));
  return 2;
}

/** Reference data (one transaction), then the demo requisitions through the services. Idempotent. */
export async function seedRecruitment(
  db: Database,
  orgId: string,
): Promise<RecruitmentSeedSummary> {
  const base = await db.transaction(async (tx) => {
    const reference = await seedReferenceData(tx, orgId);
    await seedPipelineReference(tx, orgId);
    await seedInterviewReference(tx, orgId);
    return reference;
  });
  return { ...base, demoRequisitions: await seedDemoRequisitions(db, orgId) };
}
