import { createHash } from 'node:crypto';
import { and, eq, inArray } from '@solarhr/db/orm';
import {
  committeeChanges,
  committeeMembers,
  committees,
  helpdeskCases,
  helpdeskCategories,
  helpdeskFaq,
  helpdeskMessages,
  users,
  type Database,
} from '@solarhr/db';
import { applyHelpdeskReference } from './reference';
import { registerHelpdeskModule } from './register';

/*
 * `seedHelpdeskReference` calls the reference data (`reference.ts`: what a real site needs, nothing
 * invented). `seedHelpdeskDemo` adds invented material for the demo organisation only: FAQ articles,
 * a help case and a demo grievance committee. Both are idempotent.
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

/** Reference data for a seeded organisation (see `reference.ts`). */
export async function seedHelpdeskReference(
  db: Database,
  orgId: string,
): Promise<{ permissions: number; categories: number; committees: number }> {
  return applyHelpdeskReference({ db, orgId });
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
