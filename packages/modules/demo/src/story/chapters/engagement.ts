import { and, eq } from '@solarhr/db/orm';
import {
  engagementAnnouncements,
  engagementAwards,
  engagementAwardTypes,
  engagementKudos,
  engagementPolicyPublications,
  engagementSurveys,
  engagementValues,
  people,
} from '@solarhr/db';
import {
  AWARD_ENTITY,
  acknowledgeAnnouncement,
  closeSurvey,
  createAnnouncement,
  createSurvey,
  giveKudos,
  nominate,
  openNextRuns,
  publishAnnouncement,
  publishPolicy,
  publishSurvey,
  setEngagementClockOverride,
  stopRepeating,
  submitSurvey,
  type SurveyInput,
} from '@solarhr/module-engagement';
import type { StoryContext, Tally } from '../context';
import { addDays } from '../clock';
import { HR, part, type Chapter } from './shared';

/*
 * Recognition, surveys and announcements, through the module's services as the person named: thank
 * you notes over the last weeks, two awards HR has approved and one waiting, a pulse that has run
 * twice (anonymous), a named question about safety kit, an open survey the demo sign-ins have not
 * answered, two announcements and a policy asked of everyone. Only logins of the story act; nobody
 * answers on behalf of a person who has no login.
 */

/** The demo logins that are people (some are absent on a site without the cast). */
const LOGINS = [
  'director',
  'hradmin',
  'hrexec',
  'manager',
  'employee',
  'interviewer',
  'payroll',
  'payrollexec',
  'itsupport',
  'officeadmin',
] as const;
/** Those a visitor does not sign in as: they may have answered and acknowledged already. */
const QUIET = ['payrollexec', 'itsupport', 'officeadmin'];

const KUDOS: readonly [by: string, to: string, value: string, daysAgo: number, message: string][] =
  [
    [
      'manager',
      'employee',
      'ownership',
      1,
      'Stayed until the inverter fault was traced and fixed.',
    ],
    [
      'director',
      'hradmin',
      'teamwork',
      2,
      'Made the new joiners feel at home in their first week.',
    ],
    [
      'employee',
      'interviewer',
      'craft',
      3,
      'The cable trays on the Nashik roof are a pleasure to see.',
    ],
    ['hradmin', 'manager', 'safety', 5, 'Stopped work when the wind picked up. Exactly right.'],
    [
      'payroll',
      'hrexec',
      'customer',
      8,
      'Answered every question the client had about site access.',
    ],
    ['interviewer', 'payroll', 'teamwork', 12, 'Sorted my reimbursement the same afternoon.'],
    [
      'hrexec',
      'director',
      'ownership',
      16,
      'Took the call from the site at night and saw it through.',
    ],
  ];

const PULSE_QUESTIONS: SurveyInput['questions'] = [
  { id: 'month', kind: 'scale', prompt: 'How has your month been?' },
  {
    id: 'nps',
    kind: 'nps',
    prompt: 'How likely are you to recommend this company as a place to work?',
  },
  {
    id: 'help',
    kind: 'single',
    prompt: 'What would help you most?',
    options: ['Clearer plans', 'Better tools', 'More training', 'Less travel'],
  },
  { id: 'why', kind: 'text', prompt: 'Anything you want us to know?', required: false },
];

const WORDS = [
  'Site plans arrive late and we lose the morning.',
  'The new harnesses are far better than the old ones.',
  'More notice before travel would help a lot.',
  'Good month. The team pulled together.',
  'Training on the new inverters, please.',
  'Payroll answered quickly. Thank you.',
  'Too many calls after hours.',
];

async function personOf(ctx: StoryContext, key: string) {
  if (!(await ctx.hasUser(key))) return null;
  const userId = await ctx.userId(key);
  const [row] = await ctx.db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.userId, userId)));
  return row?.id ?? null;
}

/** Runs one step on a day of the story, as the module sees it. */
async function on<R>(ctx: StoryContext, date: string, work: () => Promise<R>): Promise<R> {
  const instant = date === ctx.today ? ctx.clock.now : ctx.clock.at(date);
  setEngagementClockOverride(() => instant);
  try {
    return await work();
  } finally {
    setEngagementClockOverride(null);
  }
}

async function kudos(ctx: StoryContext, tally: Tally, ids: Map<string, string>) {
  const values = new Map(
    (
      await ctx.db
        .select({ id: engagementValues.id, key: engagementValues.key })
        .from(engagementValues)
        .where(eq(engagementValues.orgId, ctx.orgId))
    ).map((v) => [v.key, v.id]),
  );
  const told = new Set(
    (
      await ctx.db
        .select({ message: engagementKudos.message })
        .from(engagementKudos)
        .where(eq(engagementKudos.orgId, ctx.orgId))
    ).map((k) => k.message),
  );
  // Oldest first, so the feed reads in order.
  for (const [by, to, value, daysAgo, message] of [...KUDOS].reverse()) {
    const toPersonId = ids.get(to);
    const valueId = values.get(value);
    if (!ids.has(by) || !toPersonId || !valueId || told.has(message)) continue;
    await on(ctx, addDays(ctx.today, -daysAgo), () =>
      ctx.as(by, (s) => giveKudos(s, { toPersonId, valueId, message })),
    );
    tally.add('thank-you notes');
  }
}

async function awards(ctx: StoryContext, tally: Tally, ids: Map<string, string>) {
  const [type] = await ctx.db
    .select({ id: engagementAwardTypes.id })
    .from(engagementAwardTypes)
    .where(and(eq(engagementAwardTypes.orgId, ctx.orgId), eq(engagementAwardTypes.key, 'month')));
  const [existing] = await ctx.db
    .select({ id: engagementAwards.id })
    .from(engagementAwards)
    .where(eq(engagementAwards.orgId, ctx.orgId))
    .limit(1);
  if (!type || existing) return;
  // One waits with the HR administrator, so the demo shows that decision; the inboxes are bounded.
  const nominations: [by: string, to: string, citation: string, approve: boolean][] = [
    ['manager', 'employee', 'Kept the Nashik commissioning on its date.', true],
    ['director', 'hrexec', 'Ran the joining drive for the new site crew.', true],
    ['employee', 'interviewer', 'Taught the whole crew the new torque checks.', false],
  ];
  for (const [by, to, citation, approve] of nominations) {
    const personId = ids.get(to);
    if (!ids.has(by) || !personId) continue;
    await on(ctx, addDays(ctx.today, -4), async () => {
      const { id } = await ctx.as(by, (s) => nominate(s, { typeId: type.id, personId, citation }));
      tally.add('nominations');
      if (!approve) return;
      const request = await ctx.requestOf(AWARD_ENTITY, id);
      if (request) await ctx.approve(request.id, HR, ctx.clock.at(addDays(ctx.today, -4), '16:00'));
    });
  }
}

/** Each login answers: scores move a little between runs so the comparison says something. */
async function answer(
  ctx: StoryContext,
  surveyId: string,
  logins: readonly string[],
  lift: number,
) {
  for (const [i, login] of logins.entries()) {
    await ctx.as(login, (s) =>
      submitSurvey(s, {
        surveyId,
        answers: {
          month: Math.min(5, 2 + ((i + lift) % 4)),
          nps: Math.min(10, 5 + ((i + 2 * lift) % 6)),
          help: i % 4,
          ...(i < WORDS.length ? { why: WORDS[i]! } : {}),
        },
      }),
    );
  }
}

async function created(ctx: StoryContext, title: string): Promise<boolean> {
  const [row] = await ctx.db
    .select({ id: engagementSurveys.id })
    .from(engagementSurveys)
    .where(and(eq(engagementSurveys.orgId, ctx.orgId), eq(engagementSurveys.title, title)))
    .limit(1);
  return Boolean(row);
}

async function surveys(ctx: StoryContext, tally: Tally, logins: string[]) {
  const make = async (date: string, input: SurveyInput) =>
    on(ctx, date, async () => {
      const { id } = await ctx.as(HR, (s) => createSurvey(s, input));
      await ctx.as(HR, (s) => publishSurvey(s, id));
      tally.add('surveys');
      return id;
    });

  const pulse = 'Monthly pulse';
  if (!(await created(ctx, pulse))) {
    const opened = addDays(ctx.today, -45);
    const first = await make(opened, {
      title: pulse,
      intro: 'Five minutes, once a month.',
      anonymous: true,
      groupAttributes: ['department'],
      audience: { departmentIds: [], locationIds: [], gradeIds: [], legalEntityIds: [] },
      questions: PULSE_QUESTIONS,
      opensOn: opened,
      closesOn: addDays(opened, 7),
      repeats: 'monthly',
    });
    await on(ctx, addDays(opened, 2), () => answer(ctx, first, logins, 0));
    await on(ctx, addDays(opened, 7), () => ctx.as(HR, (s) => closeSurvey(s, first)));
    const next = addDays(ctx.today, -12);
    await on(ctx, next, () => ctx.asSystem((s) => openNextRuns(s, next)));
    const [second] = await ctx.db
      .select()
      .from(engagementSurveys)
      .where(and(eq(engagementSurveys.seriesId, first), eq(engagementSurveys.occurrence, 2)));
    if (second) {
      await on(ctx, next, () => answer(ctx, second.id, logins, 1));
      await on(ctx, next, () => ctx.as(HR, (s) => closeSurvey(s, second.id)));
      await ctx.as(HR, (s) => stopRepeating(s, second.id));
      tally.add('surveys');
    }
  }

  const kit = 'New safety kit: your view';
  if (!(await created(ctx, kit))) {
    const opened = addDays(ctx.today, -20);
    const id = await make(opened, {
      title: kit,
      anonymous: false,
      audience: { departmentIds: [], locationIds: [], gradeIds: [], legalEntityIds: [] },
      questions: [
        { id: 'fit', kind: 'scale', prompt: 'How well does the new harness fit you?' },
        {
          id: 'need',
          kind: 'multiple',
          prompt: 'What else do you need on site?',
          options: ['Gloves', 'Head torch', 'Cooling vest'],
          required: false,
        },
      ],
      opensOn: opened,
      closesOn: addDays(opened, 6),
    });
    await on(ctx, addDays(opened, 1), async () => {
      for (const [i, login] of logins.slice(0, 6).entries()) {
        await ctx.as(login, (s) =>
          submitSurvey(s, { surveyId: id, answers: { fit: 3 + (i % 3), need: [i % 3] } }),
        );
      }
    });
    await on(ctx, addDays(opened, 6), () => ctx.as(HR, (s) => closeSurvey(s, id)));
  }

  const open = 'How is work going?';
  if (!(await created(ctx, open))) {
    const opened = addDays(ctx.today, -2);
    const id = await make(opened, {
      title: open,
      intro: 'Tell us what is working and what is not.',
      anonymous: true,
      groupAttributes: ['department'],
      audience: { departmentIds: [], locationIds: [], gradeIds: [], legalEntityIds: [] },
      questions: PULSE_QUESTIONS,
      opensOn: opened,
      // Long enough that the survey is still open weeks after a release.
      closesOn: addDays(ctx.today, 75),
    });
    await on(ctx, ctx.today, () =>
      answer(
        ctx,
        id,
        logins.filter((l) => QUIET.includes(l)),
        0,
      ),
    );
  }
}

async function announcements(ctx: StoryContext, tally: Tally, logins: string[]) {
  const items = [
    {
      title: 'Town hall on the first Friday of the month',
      body: 'We meet at 4 pm in Pune and on the call. Bring your questions.',
      pinned: true,
      mustAcknowledge: false,
      daysAgo: 9,
    },
    {
      title: 'Harness checks before every climb',
      body: 'Check your harness and anchor before each climb and note it in the site book.',
      pinned: false,
      mustAcknowledge: true,
      daysAgo: 3,
    },
  ];
  for (const item of items) {
    const [existing] = await ctx.db
      .select({ id: engagementAnnouncements.id })
      .from(engagementAnnouncements)
      .where(
        and(
          eq(engagementAnnouncements.orgId, ctx.orgId),
          eq(engagementAnnouncements.title, item.title),
        ),
      );
    if (existing) continue;
    const date = addDays(ctx.today, -item.daysAgo);
    const id = await on(ctx, date, async () => {
      const made = await ctx.as(HR, (s) =>
        createAnnouncement(s, {
          title: item.title,
          body: item.body,
          audience: { departmentIds: [], locationIds: [], gradeIds: [], legalEntityIds: [] },
          publishOn: date,
          pinned: item.pinned,
          mustAcknowledge: item.mustAcknowledge,
          ackDueOn: item.mustAcknowledge ? addDays(ctx.today, 7) : null,
        }),
      );
      await ctx.as(HR, (s) => publishAnnouncement(s, made.id));
      return made.id;
    });
    tally.add('announcements');
    if (!item.mustAcknowledge) continue;
    await on(ctx, ctx.today, async () => {
      for (const login of logins.filter((l) => QUIET.includes(l) || l === 'manager')) {
        await ctx.as(login, (s) => acknowledgeAnnouncement(s, id));
      }
    });
  }
}

async function policy(ctx: StoryContext, tally: Tally) {
  const [existing] = await ctx.db
    .select({ id: engagementPolicyPublications.id })
    .from(engagementPolicyPublications)
    .where(eq(engagementPolicyPublications.orgId, ctx.orgId))
    .limit(1);
  if (existing) return;
  await on(ctx, ctx.today, () =>
    ctx.as(HR, (s) =>
      publishPolicy(s, {
        policyKey: 'it_use_policy',
        audience: { departmentIds: [], locationIds: [], gradeIds: [], legalEntityIds: [] },
        dueDays: 14,
      }),
    ),
  );
  tally.add('policy published');
}

export const engagementChapter: Chapter = {
  key: 'engagement',
  statementBudget: 1150,
  dependsOn: ['people'],
  order: ['thank-you notes', 'nominations', 'surveys', 'announcements'],
  async run(ctx, tally) {
    const ids = new Map<string, string>();
    for (const key of LOGINS) {
      const id = await personOf(ctx, key);
      if (id) ids.set(key, id);
    }
    const logins = [...ids.keys()];
    await part(tally, 'thank-you notes', () => kudos(ctx, tally, ids));
    await part(tally, 'awards', () => awards(ctx, tally, ids));
    await part(tally, 'surveys', () => surveys(ctx, tally, logins));
    await part(tally, 'announcements', () => announcements(ctx, tally, logins));
    await part(tally, 'policy publication', () => policy(ctx, tally));
  },
};
