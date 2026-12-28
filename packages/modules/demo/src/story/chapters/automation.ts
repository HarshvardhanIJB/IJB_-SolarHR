import { and, eq } from '@solarhr/db/orm';
import { automationRules, automationWebhookEndpoints } from '@solarhr/db';
import {
  createEndpoint,
  runRule,
  runWebhookDeliveries,
  saveRule,
  setRuleEnabled,
} from '@solarhr/module-automation';
import type { StoryContext, Tally } from '../context';
import { HR, part, type Chapter } from './shared';

/*
 * Automation rules with a history: a reminder to managers about leave left waiting, a checklist and
 * a signed message when somebody joins (made by the administrator, approved by HR), a weekly
 * reminder, and one rule of HR's still waiting for the administrator. The address is one that can never
 * resolve and a demo sends nothing outside, so the log shows the message as not sent. A rule that
 * exists is left as it is; running the sweep again adds nothing.
 */

const DAY = 86_400_000;
const ADDRESS = 'https://hooks.demo.invalid/solarhr';

interface Plan {
  name: string;
  /** Who writes it. */
  by: string;
  /** Who approves it, when it needs a second person. */
  approvedBy?: string;
  definition: (ids: { endpoint: string; hr: string }) => unknown;
  /** Days before the story's now that it was switched on. */
  since: number;
  /** Days before now of each sweep, oldest first. */
  sweeps: number[];
}

const PLANS: readonly Plan[] = [
  {
    name: 'Leave waiting more than a day',
    by: HR,
    since: 20,
    sweeps: [0],
    definition: () => ({
      trigger: { key: 'leave.waiting', days: 1 },
      conditions: [],
      actions: [
        {
          kind: 'notify',
          to: { type: 'manager' },
          title: 'Leave is waiting for you',
          message: '{{personName}} has waited {{days}} days for an answer on leave.',
        },
        {
          kind: 'task',
          to: { type: 'manager' },
          title: 'Decide the leave of {{personName}}',
          items: [],
          dueInDays: 2,
        },
      ],
      hourlyCap: 50,
    }),
  },
  {
    name: 'Welcome a new joiner',
    by: 'admin',
    approvedBy: HR,
    since: 30,
    sweeps: [0],
    definition: ({ endpoint, hr }) => ({
      trigger: { key: 'person.joined' },
      conditions: [],
      actions: [
        {
          kind: 'task',
          to: { type: 'person', userId: hr },
          title: 'Welcome {{personName}}',
          items: ['Introduce the team', 'Check the laptop and access', 'Book the first review'],
          dueInDays: 3,
        },
        { kind: 'webhook', endpointId: endpoint, include: ['personName', 'department'] },
      ],
      hourlyCap: 50,
    }),
  },
  {
    name: 'Monday look at the onboarding desk',
    by: HR,
    // One weekly slot in each window between checks, so the history has two runs and none missed.
    since: 14,
    sweeps: [7, 0],
    definition: () => ({
      trigger: { key: 'schedule', every: 'week', weekday: 1, time: '09:00' },
      conditions: [],
      actions: [
        {
          kind: 'notify',
          to: { type: 'role', roleKey: 'hr_admin' },
          title: 'Onboarding desk',
          message: 'Look at who joins this week and what is still waiting.',
        },
      ],
      hourlyCap: 10,
    }),
  },
  // Written by HR and left unapproved: it waits on the administrator sign-in, because the HR
  // administrator's inbox already holds as much as the demo allows one person.
  {
    name: 'Raise help requests waiting three days',
    by: HR,
    since: 0,
    sweeps: [],
    definition: () => ({
      trigger: { key: 'help.waiting', days: 3 },
      conditions: [],
      actions: [{ kind: 'set_field', field: 'help.case.priority', value: 'high' }],
      hourlyCap: 20,
    }),
  },
];

async function ruleNamed(ctx: StoryContext, name: string) {
  const [rule] = await ctx.db
    .select()
    .from(automationRules)
    .where(and(eq(automationRules.orgId, ctx.orgId), eq(automationRules.name, name)));
  return rule;
}

async function endpointId(ctx: StoryContext): Promise<string> {
  const [have] = await ctx.db
    .select({ id: automationWebhookEndpoints.id })
    .from(automationWebhookEndpoints)
    .where(eq(automationWebhookEndpoints.orgId, ctx.orgId))
    .limit(1);
  if (have) return have.id;
  // The secret is shown once and dropped here: nobody receives this demo address.
  const made = await ctx.as('admin', (s) =>
    createEndpoint(s, { name: 'Accounts system (demo)', url: ADDRESS }),
  );
  return made.id;
}

export const automationChapter: Chapter = {
  key: 'automation',
  // 357 on GitHub's run (the fixed day), plus ten percent, rounded up to ten.
  statementBudget: 400,
  dependsOn: ['people'],
  order: ['rules', 'runs', 'approved', 'webhooks not sent'],
  async run(ctx, tally: Tally): Promise<void> {
    const now = ctx.clock.now;
    const ids = { endpoint: await endpointId(ctx), hr: await ctx.userId(HR) };
    for (const plan of PLANS) {
      await part(tally, `the rule ${plan.name}`, async () => {
        const since = new Date(now.getTime() - plan.since * DAY);
        let rule = await ruleNamed(ctx, plan.name);
        if (!rule) {
          const saved = await ctx.as(plan.by, (s) =>
            saveRule(s, { name: plan.name, definition: plan.definition(ids) }, since),
          );
          tally.add('rules');
          if (saved.waiting && plan.approvedBy) {
            await ctx.approveAll(
              'automation.rule_version',
              saved.versionId,
              [plan.approvedBy],
              since,
            );
            tally.add('approved');
          }
          if (plan.sweeps.length > 0) {
            await ctx.as(plan.by, (s) =>
              setRuleEnabled(s, { ruleId: saved.ruleId, on: true }, since),
            );
          }
          rule = await ruleNamed(ctx, plan.name);
        }
        for (const ago of plan.sweeps) {
          const outcome = await runRule(ctx.db, rule!, {
            now: new Date(now.getTime() - ago * DAY),
          });
          tally.add('runs', outcome.runs);
        }
      });
    }
    await part(tally, 'the webhook log', async () => {
      const sent = await runWebhookDeliveries(ctx.db, { now, demo: true });
      tally.add('webhooks not sent', sent.notSent);
    });
  },
};
