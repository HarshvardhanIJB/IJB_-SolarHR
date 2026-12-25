import { and, eq } from '@solarhr/db/orm';
import { helpdeskCases, helpdeskCategories } from '@solarhr/db';
import {
  addEntry,
  advanceStage,
  assignCase,
  ensureHelpdeskDemoLimits,
  listMatters,
  raiseCase,
  raiseMatter,
  reply,
  seatDemoCommittees,
  type Priority,
} from '@solarhr/module-helpdesk';
import type { StoryContext, Tally } from '../context';
import { part, type Chapter } from './shared';

/*
 * Help requests and a grievance, so the help screens, the team queue and the confidential area show
 * how they look in use. Everything goes through the module's services, as the person named.
 *
 * Help: each demo sign-in has asked HR something, in a mix of states. Those who work the queue each
 * own a case somebody else raised (Mine), two cases wait with no owner and are past their first-reply
 * target (No owner, Past target), and the rest have been answered. The cases stay open, so the queue
 * is full on the day of the release and six weeks later.
 *
 * Confidential: a grievance the employee raised to the grievance committee (the director presides,
 * the manager sits); the committee acknowledged it. HR, the administrator, payroll and the others see
 * nothing of it, by design (the allow-list names them). The committees page lists who sits on each.
 */

interface Ask {
  /** The login that asks. */
  by: string;
  category: string;
  priority: Priority;
  subject: string;
  body: string;
  /** Days before today it was asked. */
  daysAgo: number;
  /** Or: hours before the story's "now" (for a case that is not yet past its target). */
  hoursAgo?: number;
  /** The worker who owns it and answers (none: it waits for someone). */
  owner?: string;
  /** The first answer. */
  answer?: string;
  /** The answer asks the person something and waits for them. */
  waits?: boolean;
}

const ASKS: readonly Ask[] = [
  // Waiting for someone, past the first-reply target (the team queue: No owner, Past target).
  {
    by: 'hradmin',
    category: 'benefits',
    priority: 'normal',
    subject: 'Site visit reimbursement still pending',
    body: 'I submitted the claim for the Jaipur site visit three weeks ago and it still shows as submitted. Could someone check where it is?',
    daysAgo: 3,
  },
  {
    by: 'employee',
    category: 'letters',
    priority: 'normal',
    subject: 'Address proof letter for a bank account',
    body: 'My bank asks for a letter from the company confirming my address and my employment. Please could HR issue one?',
    daysAgo: 4,
  },
  // Just asked, not yet past the target.
  {
    by: 'hrexec',
    category: 'assets',
    priority: 'low',
    subject: 'Access card for the second floor',
    body: 'My access card does not open the door of the second floor, where the team now sits. Could it be set up for that floor too?',
    daysAgo: 0,
    hoursAgo: 2,
  },
  {
    by: 'admin',
    category: 'leave',
    priority: 'low',
    subject: 'Leave carried over from last year',
    body: 'Does last year’s unused casual leave carry over? My balance does not show it and I am not sure whether it should.',
    daysAgo: 0,
    hoursAgo: 3,
  },
  // Owned and answered (Mine for the person who owns it).
  {
    by: 'payroll',
    category: 'leave',
    priority: 'normal',
    subject: 'Half day of leave shown as a full day',
    body: 'The half day I took on Friday appears as a full day of earned leave in my balance. Could you correct it?',
    daysAgo: 2,
    owner: 'hradmin',
    answer:
      'Thank you. I have asked the attendance team to check the day; I will write back once it is changed.',
  },
  {
    by: 'manager',
    category: 'letters',
    priority: 'normal',
    subject: 'Copy of a new joiner’s offer letter',
    body: 'I need a copy of the offer letter of the engineer who joined my team last month, for the file on the site.',
    daysAgo: 5,
    owner: 'hradmin',
    answer:
      'Could you tell me the name of the joiner and the site the file is for? I will send the copy with that.',
    waits: true,
  },
  {
    by: 'payrollexec',
    category: 'benefits',
    priority: 'normal',
    subject: 'Insurance card has not arrived',
    body: 'The medical insurance card promised for this quarter has not reached me. Could you check with the insurer?',
    daysAgo: 2,
    owner: 'hrexec',
    answer: 'I have asked the insurer to resend it by courier; they promised two working days.',
  },
  {
    by: 'director',
    category: 'letters',
    priority: 'high',
    subject: 'Visa support letter for a conference trip',
    body: 'I travel abroad for a conference next month and need a letter on company paper confirming my employment and the trip.',
    daysAgo: 1,
    owner: 'hrexec',
    answer: 'Drafting it now; I will share it for your check before it is signed.',
  },
  {
    by: 'itsupport',
    category: 'assets',
    priority: 'normal',
    subject: 'Replacement charger for a laptop',
    body: 'The charger of my laptop has started to heat up a lot. I would like it replaced before it fails.',
    daysAgo: 2,
    owner: 'admin',
    answer: 'A new charger is on order and will come with the next delivery to the office.',
  },
  {
    by: 'officeadmin',
    category: 'pay',
    priority: 'normal',
    subject: 'Tax regime on my payslip',
    body: 'My payslip shows the old tax regime although I chose the new one at the start of the year. Please check.',
    daysAgo: 3,
    owner: 'payroll',
    answer:
      'I see your declaration; I am checking when it was entered and will confirm the regime today.',
  },
  {
    by: 'interviewer',
    category: 'pay',
    priority: 'normal',
    subject: 'Interview panel allowance missing',
    body: 'The allowance for the interview panels I sat on last month is not on my payslip. Could someone look into it?',
    daysAgo: 2,
    owner: 'payrollexec',
    answer:
      'Noted. I am checking with the hiring team which panels you sat on and will add it to the next run.',
  },
];

/** The grievance the employee raised, and what the committee did with it. */
const GRIEVANCE = {
  words:
    'The shift roster of the site team was changed three times this month without notice, and twice I learned of it on the day. I would like the committee to look at how roster changes are announced and to ask that they are told at least two days ahead.',
  notice:
    'The committee has received your grievance and will consider it at its next meeting. You will be told of any decision here.',
  note: 'Received. Raise the roster notice period at the next meeting; ask the site supervisor how the last changes were announced.',
} as const;

const HOUR = 3_600_000;

export const helpdeskChapter: Chapter = {
  key: 'helpdesk',
  statementBudget: 420,
  dependsOn: [],
  order: ['help requests', 'answers', 'committee members', 'grievances'],
  async run(ctx: StoryContext, tally: Tally): Promise<void> {
    await helpRequests(ctx, tally);
    await grievance(ctx, tally);
  },
};

async function categoryId(ctx: StoryContext, key: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ id: helpdeskCategories.id })
    .from(helpdeskCategories)
    .where(and(eq(helpdeskCategories.orgId, ctx.orgId), eq(helpdeskCategories.key, key)));
  return row?.id ?? null;
}

async function helpRequests(ctx: StoryContext, tally: Tally): Promise<void> {
  const now = ctx.clock.now;
  for (const ask of ASKS) {
    await part(tally, `help request ${ask.subject}`, async () => {
      if (!(await ctx.hasUser(ask.by))) return;
      const requester = await ctx.userId(ask.by);
      const [have] = await ctx.db
        .select({ id: helpdeskCases.id })
        .from(helpdeskCases)
        .where(
          and(
            eq(helpdeskCases.orgId, ctx.orgId),
            eq(helpdeskCases.requesterUserId, requester),
            eq(helpdeskCases.subject, ask.subject),
          ),
        );
      if (have) return;
      const category = await categoryId(ctx, ask.category);
      if (!category) throw new Error(`the ${ask.category} category is missing`);
      const opened = ask.hoursAgo
        ? new Date(now.getTime() - ask.hoursAgo * HOUR)
        : ctx.clock.at(ctx.clock.today, '10:30');
      const askedAt = ask.hoursAgo ? opened : new Date(opened.getTime() - ask.daysAgo * 24 * HOUR);
      ctx.clock.pin(askedAt);
      const { id } = await ctx.as(ask.by, (s) =>
        raiseCase(s, {
          categoryId: category,
          priority: ask.priority,
          subject: ask.subject,
          body: ask.body,
        }),
      );
      tally.add('help requests');
      if (!ask.owner) return;
      const ownerId = await ctx.userId(ask.owner);
      ctx.clock.pin(new Date(askedAt.getTime() + 2 * HOUR));
      await ctx.as(ask.owner, (s) => assignCase(s, { caseId: id, ownerUserId: ownerId }));
      if (!ask.answer) return;
      ctx.clock.pin(new Date(askedAt.getTime() + 3 * HOUR));
      await ctx.as(ask.owner, (s) =>
        reply(s, { caseId: id, body: ask.answer ?? '', waitForEmployee: ask.waits === true }),
      );
      tally.add('answers');
    });
  }
  ctx.clock.pin(null);
}

async function grievance(ctx: StoryContext, tally: Tally): Promise<void> {
  await part(tally, 'the demo committees', async () => {
    // The release step's seed seats them; seated again here (nothing changes when they sit), so the
    // grievance does not depend on the order the seed ran in.
    await ensureHelpdeskDemoLimits(ctx.db, ctx.orgId);
    tally.add(
      'committee members',
      await seatDemoCommittees(ctx.db, ctx.orgId, ['grievance', 'posh']),
    );
  });
  await part(tally, 'the grievance', async () => {
    if (!(await ctx.hasUser('employee')) || !(await ctx.hasUser('director'))) return;
    // The complainant reads the matters they raised: one grievance is the one the story made.
    const mine = await ctx.as('employee', (s) => listMatters(s));
    const raised = mine.some((m) => m.kind === 'grievance' && m.viewer === 'complainant');
    if (raised) return;
    ctx.clock.pin(ctx.clock.now);
    const matter = await ctx.as('employee', (s) =>
      raiseMatter(s, {
        kind: 'grievance',
        words: GRIEVANCE.words,
        respondents: [],
        named: [],
        aboutManager: false,
      }),
    );
    tally.add('grievances');
    await ctx.as('director', async (s) => {
      await advanceStage(s, { matterId: matter.id, to: 'acknowledged', note: 'Received' });
      await addEntry(s, {
        matterId: matter.id,
        kind: 'notice',
        body: GRIEVANCE.notice,
        audience: 'complainant',
      });
      await addEntry(s, {
        matterId: matter.id,
        kind: 'note',
        body: GRIEVANCE.note,
        audience: 'committee',
      });
    });
  });
  ctx.clock.pin(null);
}
