import { createHash } from 'node:crypto';
import { and, eq, inArray } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  committeeChanges,
  committeeMembers,
  committees,
  helpdeskCases,
  helpdeskCategories,
  helpdeskCategoryTargets,
  helpdeskFaq,
  helpdeskMessages,
  rolePermissions,
  roles,
  users,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import { COMMITTEE_CHANGE_ENTITY } from './constants';
import { EXTERNAL_ROLE_KEY, ROLE_GRANTS } from './permissions';
import { registerHelpdeskModule } from './register';
import { ensureHelpdeskPacks } from './seed-packs';

/*
 * Two functions, kept apart on purpose. `seedHelpdeskReference` is what a real site needs and
 * nothing invented: permissions on the starter roles, the external member's role, the two
 * committees (empty: the owner decides who sits on them), the approval workflow of a committee
 * change, the categories with their targets and the unverified time-limit packs.
 * `seedHelpdeskDemo` adds invented material for the demo organisation: FAQ articles, a few help
 * cases and a demo committee. Both are idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:helpdesk:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export const DEFAULT_CATEGORIES = [
  { key: 'pay', name: 'Pay and payslips', owner: 'payroll', sensitive: false, sort: 10 },
  { key: 'leave', name: 'Leave and attendance', owner: 'hr_executive', sensitive: false, sort: 20 },
  {
    key: 'letters',
    name: 'Letters and documents',
    owner: 'hr_executive',
    sensitive: false,
    sort: 30,
  },
  {
    key: 'benefits',
    name: 'Benefits and reimbursements',
    owner: 'hr_executive',
    sensitive: false,
    sort: 40,
  },
  {
    key: 'assets',
    name: 'Laptop, phone and equipment',
    owner: 'hr_executive',
    sensitive: false,
    sort: 50,
  },
  {
    key: 'personal',
    name: 'A personal or medical matter',
    owner: 'hr_admin',
    sensitive: true,
    sort: 60,
  },
  { key: 'other', name: 'Something else', owner: 'hr_executive', sensitive: false, sort: 90 },
] as const;

/** Hours of working time: [first response, resolution] by priority. Settings, changed on the categories screen. */
export const DEFAULT_TARGETS = {
  low: [24, 120],
  normal: [8, 72],
  high: [4, 24],
  urgent: [2, 8],
} as const;

export async function seedHelpdeskReference(
  db: Database,
  orgId: string,
): Promise<{ permissions: number; categories: number; committees: number }> {
  registerHelpdeskModule();
  const summary = { permissions: 0, categories: 0, committees: 0 };

  await db
    .insert(roles)
    .values({
      id: demoId('role:external_member'),
      orgId,
      key: EXTERNAL_ROLE_KEY,
      name: 'External committee member',
      description: 'A person from outside the company who sits on a committee. Holds nothing else.',
      isSystem: true,
    })
    .onConflictDoNothing();

  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const permission of list) {
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: null,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      summary.permissions += inserted.length;
    }
  }

  for (const [kind, name] of [
    ['grievance', 'Grievance Committee'],
    ['posh', 'Internal Committee'],
  ] as const) {
    const inserted = await db
      .insert(committees)
      .values({ id: demoId(`committee:${kind}`), orgId, kind, name })
      .onConflictDoNothing()
      .returning({ id: committees.id });
    summary.committees += inserted.length;
  }

  for (const c of DEFAULT_CATEGORIES) {
    const id = demoId(`category:${c.key}`);
    const inserted = await db
      .insert(helpdeskCategories)
      .values({
        id,
        orgId,
        key: c.key,
        name: c.name,
        ownerRoleKey: c.owner,
        sensitive: c.sensitive,
        sortOrder: c.sort,
      })
      .onConflictDoNothing()
      .returning({ id: helpdeskCategories.id });
    summary.categories += inserted.length;
    for (const [priority, [first, resolution]] of Object.entries(DEFAULT_TARGETS)) {
      await db
        .insert(helpdeskCategoryTargets)
        .values({
          id: demoId(`target:${c.key}:${priority}`),
          orgId,
          categoryId: id,
          priority,
          firstResponseHours: first,
          resolutionHours: resolution,
        })
        .onConflictDoNothing();
    }
  }

  const workflowId = demoId(`workflow:${COMMITTEE_CHANGE_ENTITY}:v1`);
  const [existing] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, workflowId)));
  if (!existing) {
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: COMMITTEE_CHANGE_ENTITY,
        name: 'Change to a committee (a second user approves)',
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: [
          {
            name: 'HR administrator',
            approver: { kind: 'role', ref: 'hr_admin' },
            slaHours: 72,
            escalateAfterHours: 72,
            escalateTo: { kind: 'role', ref: 'admin' },
          },
        ],
      } as Parameters<typeof insertWorkflowVersion>[2],
      { id: workflowId },
    );
  }

  await ensureHelpdeskPacks(db, orgId);
  return summary;
}

const DEMO_FAQ = [
  {
    key: 'payslip',
    title: 'Where do I find my payslip?',
    keywords: 'payslip salary pay slip download',
    body: 'Your payslip is published on the last working day of the month. Open Pay, then My payslips. If it is not there by the second working day, raise a case in Pay and payslips.',
  },
  {
    key: 'leave-balance',
    title: 'How do I check my leave balance?',
    keywords: 'leave balance days casual sick earned',
    body: 'Open Leave from the menu: your balances by type are at the top. Balances are updated when a request is approved.',
  },
  {
    key: 'letter',
    title: 'How do I get an employment letter?',
    keywords: 'letter employment certificate experience address proof',
    body: 'Raise a case in Letters and documents and say what the letter is for. HR issues it within three working days.',
  },
  {
    key: 'reimbursement',
    title: 'My reimbursement has not arrived',
    keywords: 'reimbursement expenses claim paid',
    body: 'Approved claims are paid with the next payroll. Open Expenses to see the status of each claim before you raise a case.',
  },
] as const;

/** Invented material for the demo organisation. Never run against a real site. */
export async function seedHelpdeskDemo(
  db: Database,
  orgId: string,
): Promise<{ faq: number; cases: number; members: number }> {
  registerHelpdeskModule();
  const summary = { faq: 0, cases: 0, members: 0 };
  for (const f of DEMO_FAQ) {
    const inserted = await db
      .insert(helpdeskFaq)
      .values({
        id: demoId(`faq:${f.key}`),
        orgId,
        title: f.title,
        body: f.body,
        keywords: f.keywords,
        published: true,
      })
      .onConflictDoNothing()
      .returning({ id: helpdeskFaq.id });
    summary.faq += inserted.length;
  }

  const byEmail = async (key: string) => {
    const [u] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.email, `${key}@demo.solarhr.test`)));
    return u?.id ?? null;
  };
  const employee = await byEmail('employee');
  const hrexec = await byEmail('hrexec');
  const [leaveCategory] = await db
    .select({ id: helpdeskCategories.id })
    .from(helpdeskCategories)
    .where(and(eq(helpdeskCategories.orgId, orgId), eq(helpdeskCategories.key, 'leave')));
  if (employee && leaveCategory) {
    const at = new Date();
    const caseId = demoId('case:leave-balance');
    const inserted = await db
      .insert(helpdeskCases)
      .values({
        id: caseId,
        orgId,
        reference: 'HD-DEMO-LEAV',
        categoryId: leaveCategory.id,
        priority: 'normal',
        subject: 'My earned leave balance looks too low',
        requesterUserId: employee,
        ownerUserId: hrexec,
        openedAt: at,
      })
      .onConflictDoNothing()
      .returning({ id: helpdeskCases.id });
    if (inserted.length > 0) {
      await db.insert(helpdeskMessages).values({
        orgId,
        caseId,
        kind: 'public',
        authorUserId: employee,
        body: 'I joined last April but my earned leave shows only three days. Could you check?',
        createdAt: at,
      });
      summary.cases += 1;
    }
  }

  // A demo grievance committee: invented members, added the way a real one is (one proposes, another approves).
  const admin = await byEmail('admin');
  const hradmin = await byEmail('hradmin');
  const director = await byEmail('director');
  const [committee] = await db
    .select({ id: committees.id })
    .from(committees)
    .where(and(eq(committees.orgId, orgId), eq(committees.kind, 'grievance')));
  if (admin && hradmin && committee) {
    for (const [key, user, role] of [
      ['presiding', director, 'presiding'],
      ['member', hrexec, 'member'],
    ] as const) {
      if (!user) continue;
      const [already] = await db
        .select({ id: committeeMembers.id })
        .from(committeeMembers)
        .where(
          and(
            eq(committeeMembers.committeeId, committee.id),
            inArray(committeeMembers.userId, [user]),
          ),
        );
      if (already) continue;
      const changeId = demoId(`change:grievance:${key}`);
      await db
        .insert(committeeChanges)
        .values({
          id: changeId,
          orgId,
          committeeId: committee.id,
          kind: 'add',
          userId: user,
          memberRole: role,
          reason: 'Demo committee',
          status: 'approved',
          proposedBy: admin,
          decidedBy: hradmin,
          decidedAt: new Date(),
        })
        .onConflictDoNothing();
      await db
        .insert(committeeMembers)
        .values({ orgId, committeeId: committee.id, userId: user, role, changeId })
        .onConflictDoNothing();
      summary.members += 1;
    }
  }
  return summary;
}
