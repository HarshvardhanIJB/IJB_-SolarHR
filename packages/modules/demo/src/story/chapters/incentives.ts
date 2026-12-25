import { and, desc, eq, ne } from '@solarhr/db/orm';
import { incentiveCycles, incentiveSchemes } from '@solarhr/db';
import {
  APPROVE_ENTITY,
  VERIFY_ENTITY,
  approveCycle,
  closeZeroCycle,
  computeCycleNow,
  createCycle,
  cycleAfter,
  cycleRules,
  enterInput,
  listCycles,
  nextPeriod,
  sendForVerification,
  verifyCycle,
} from '@solarhr/module-incentives';
import { addDays, lastDayOf } from '../clock';
import type { StoryContext, Tally } from '../context';
import { timeline } from '../timeline';
import { HR, part, personByName, type Chapter } from './shared';

/*
 * Incentives: two of the six demo schemes (panels installed, by slab; referral of a joiner) in use,
 * through the module's own services, as the people named.
 *
 * A scheme's cycles follow one another and the next cannot be opened while one waits to be paid, so
 * the story works in two parts around the pay chapter:
 *   - before pay (`incentives`): the cycles of each scheme from its first day, those with nothing to
 *     pay closed as such, up to the last one that ends in the second-last closed month; that one has
 *     inputs, is computed, verified and approved, and the run of its month pays it (it is "paid"
 *     once the run is locked);
 *   - after pay (`incentives-late`): the cycles after it, up to the newest one that has ended. The
 *     newest of panels installed is computed and waits for HR to send it; the newest of referrals is
 *     computed and sent, and waits for payroll to verify it (the one request the story adds to a
 *     role's inbox: the inboxes have bounds the story test holds).
 *
 * Who does what: HR enters the inputs; the HR executive opens, computes and sends; payroll verifies;
 * the HR administrator approves (never the one who computed or verified). Paid referrals are the
 * employee's and the interviewer's own statements; the site crew's panels are paid with the runs.
 * Everyone else on a demo sign-in is on no scheme, so their statements page is rightly empty.
 *
 * A second run adds nothing: a cycle that waits stays as it is, and an input entered twice is refused.
 */

const PREPARER = 'hrexec';
const ENTERER = HR;
const CLOSER = HR;
const APPROVER = HR;

type Target = 'computed' | 'sent' | 'verified' | 'approved';

interface Row {
  who: string;
  value: string;
  /** Text naming what happened (a referral); panels need none. */
  ref?: string;
}

interface Plan {
  code: string;
  /** Inputs of the cycle paid by the run of an older month. */
  paid: Row[];
  /** Inputs of the newest cycle that has ended. */
  newest: Row[];
  /** How far the newest cycle is taken, and who verifies it when it is. */
  newestTarget: Target;
  newestVerifier: string;
  paidVerifier: string;
  evidence: (from: string, to: string) => string;
}

const PLANS: readonly Plan[] = [
  {
    code: 'sitepanels',
    paid: [
      { who: 'Imran Demo-Qureshi', value: '14' },
      { who: 'Kavya Demo-Patel', value: '9' },
      { who: 'Vivek Demo-Jadhav', value: '22' },
    ],
    newest: [
      { who: 'Imran Demo-Qureshi', value: '11' },
      { who: 'Kavya Demo-Patel', value: '16' },
      { who: 'Vivek Demo-Jadhav', value: '8' },
    ],
    newestTarget: 'computed',
    newestVerifier: 'payrollexec',
    paidVerifier: 'payroll',
    evidence: (from, to) => `Panels installed per the site log, ${from} to ${to}`,
  },
  {
    code: 'referral',
    // The value is the days the referred person has completed at the company (the scheme pays at 90).
    paid: [
      {
        who: 'Sameer Demo-Patil',
        value: '104',
        ref: 'Referral: Aarav Demo-Khanna, design engineer',
      },
      {
        who: 'Lakshmi Demo-Menon',
        value: '96',
        ref: 'Referral: Meghna Demo-Rao, CAD technician',
      },
    ],
    newest: [
      {
        who: 'Kiran Demo-Shetty',
        value: '93',
        ref: 'Referral: Dev Demo-Iyer, support technician',
      },
    ],
    newestTarget: 'sent',
    newestVerifier: 'payroll',
    paidVerifier: 'payroll',
    evidence: () => 'Days completed by the referred joiner, from the joining record',
  },
];

type SchemeRow = typeof incentiveSchemes.$inferSelect;

export const incentivesChapter: Chapter = {
  key: 'incentives',
  statementBudget: 3720,
  dependsOn: ['people'],
  order: [
    'inputs entered',
    'cycles opened',
    'cycles with nothing to pay closed',
    'cycles approved',
  ],
  async run(ctx, tally) {
    const line = await timeline(ctx);
    // The last closed month whose run is paid (not merely locked): the second-last closed month.
    const month = line.closed.at(-2) ?? line.closed.at(-1);
    if (!month) return;
    for (const plan of PLANS)
      await part(tally, `the ${plan.code} cycles before pay`, () =>
        walk(ctx, tally, plan, lastDayOf(month), 'paid'),
      );
  },
};

export const incentivesLateChapter: Chapter = {
  key: 'incentives-late',
  statementBudget: 1000,
  dependsOn: ['people', 'pay'],
  order: [
    'inputs entered',
    'cycles opened',
    'cycles with nothing to pay closed',
    'cycles approved',
  ],
  async run(ctx, tally) {
    for (const plan of PLANS)
      await part(tally, `the ${plan.code} cycles after pay`, () =>
        walk(ctx, tally, plan, addDays(ctx.today, -1), 'newest'),
      );
  },
};

/** The story's instant on a day, never after the story's now. */
function stamp(ctx: StoryContext, date: string, hhmm: string): Date {
  const at = ctx.clock.at(date, hhmm);
  return at > ctx.clock.now ? ctx.clock.now : at;
}

async function schemeOf(ctx: StoryContext, code: string): Promise<SchemeRow | null> {
  const [row] = await ctx.db
    .select()
    .from(incentiveSchemes)
    .where(and(eq(incentiveSchemes.orgId, ctx.orgId), eq(incentiveSchemes.code, code)));
  return row ?? null;
}

async function lastCycle(ctx: StoryContext, schemeId: string) {
  const [row] = await ctx.db
    .select({
      id: incentiveCycles.id,
      status: incentiveCycles.status,
      periodFrom: incentiveCycles.periodFrom,
      periodTo: incentiveCycles.periodTo,
    })
    .from(incentiveCycles)
    .where(
      and(
        eq(incentiveCycles.orgId, ctx.orgId),
        eq(incentiveCycles.schemeId, schemeId),
        ne(incentiveCycles.status, 'cancelled'),
      ),
    )
    .orderBy(desc(incentiveCycles.periodFrom))
    .limit(1);
  return row ?? null;
}

/**
 * Takes a scheme's cycles up to the last one that ends on or before `limit`. That one gets the plan's
 * inputs and is taken as far as its target; the cycles before it have nothing to pay and are closed.
 */
async function walk(
  ctx: StoryContext,
  tally: Tally,
  plan: Plan,
  limit: string,
  which: 'paid' | 'newest',
): Promise<void> {
  const scheme = await schemeOf(ctx, plan.code);
  if (!scheme) {
    tally.note(`the ${plan.code} scheme is not set up here`);
    return;
  }
  const target: Target = which === 'paid' ? 'approved' : plan.newestTarget;
  const verifier = which === 'paid' ? plan.paidVerifier : plan.newestVerifier;
  for (let guard = 0; guard < 120; guard += 1) {
    const last = await lastCycle(ctx, scheme.id);
    if (last && last.status !== 'paid' && last.status !== 'closed') {
      // One that is not finished: a draft or computed one is taken on, and then it waits (an approved
      // one for the run that pays it, a verified or sent one for the person who decides it).
      if (last.status === 'approved') return;
      // One of a later period than this part works on is left as it is (the later part takes it on).
      if (last.periodTo > limit) return;
      await advance(ctx, tally, scheme.id, last, target, verifier);
      const now = await lastCycle(ctx, scheme.id);
      if (!now || (now.status !== 'closed' && now.status !== 'paid')) return;
      continue;
    }
    const next = await ctx.as(PREPARER, (s) => nextPeriod(s, scheme));
    if (!next || next.cycle.to > limit) return;
    const rules = await ctx.as(PREPARER, (s) => cycleRules(s, scheme));
    const after = cycleAfter(next.cycle, rules);
    const final = !after || after.to > limit;
    const { from, to } = next.cycle;
    if (final) await enterPlanned(ctx, tally, scheme.id, plan, which, from, to);
    ctx.clock.pin(stamp(ctx, addDays(to, 1), '10:30'));
    const opened = await ctx.as(PREPARER, (s) => createCycle(s, { schemeId: scheme.id }));
    tally.add('cycles opened');
    await advance(
      ctx,
      tally,
      scheme.id,
      { id: opened.id, status: 'draft', periodFrom: from, periodTo: to },
      final ? target : 'approved',
      verifier,
    );
    if (final) return;
  }
}

async function enterPlanned(
  ctx: StoryContext,
  tally: Tally,
  schemeId: string,
  plan: Plan,
  which: 'paid' | 'newest',
  from: string,
  to: string,
): Promise<void> {
  ctx.clock.pin(stamp(ctx, addDays(to, 1), '09:30'));
  for (const row of which === 'paid' ? plan.paid : plan.newest) {
    const person = await personByName(ctx, row.who);
    if (!person) continue;
    try {
      await ctx.as(ENTERER, (s) =>
        enterInput(s, {
          schemeId,
          measure: 'value',
          personId: person.personId,
          ref: row.ref ?? '',
          periodFrom: from,
          periodTo: to,
          value: row.value,
          shares: [],
          evidence: plan.evidence(from, to),
        }),
      );
      tally.add('inputs entered');
    } catch (error) {
      // Entered by an earlier run (or by someone on the site): not entered again.
      const code = String((error as { code?: string }).code ?? '');
      if (code !== 'errors.incentives.duplicateInput' && code !== 'errors.incentives.cycleLocked')
        throw error;
    }
  }
}

interface Open {
  id: string;
  status: string;
  periodFrom: string;
  periodTo: string;
}

/** Takes a cycle as far as its target; one with nothing to pay is closed as that instead. */
async function advance(
  ctx: StoryContext,
  tally: Tally,
  schemeId: string,
  cycle: Open,
  target: Target,
  verifier: string,
): Promise<void> {
  const day = (n: number) => addDays(cycle.periodTo, n);
  let status = cycle.status;
  let total: string | null = null;
  if (status === 'draft') {
    ctx.clock.pin(stamp(ctx, day(1), '11:00'));
    total = (await ctx.as(PREPARER, (s) => computeCycleNow(s, cycle.id))).totalPaise;
    status = 'computed';
  }
  if (status === 'computed') {
    if (total === null) {
      const rows = await ctx.as(PREPARER, (s) => listCycles(s, { schemeId }));
      total = rows.find((r) => r.id === cycle.id)?.totalPaise ?? '0';
    }
    if (BigInt(total) === 0n) {
      ctx.clock.pin(stamp(ctx, day(1), '12:00'));
      await ctx.as(CLOSER, (s) =>
        closeZeroCycle(s, { cycleId: cycle.id, reason: 'No inputs came in for this cycle' }),
      );
      tally.add('cycles with nothing to pay closed');
      return;
    }
    if (target === 'computed') return;
    const sent = await ctx.requestOf(VERIFY_ENTITY, cycle.id);
    if (sent?.status !== 'pending') {
      ctx.clock.pin(stamp(ctx, day(1), '15:00'));
      await ctx.as(PREPARER, (s) => sendForVerification(s, { cycleId: cycle.id }));
    }
    if (target === 'sent') return;
    ctx.clock.pin(stamp(ctx, day(2), '11:00'));
    await ctx.as(verifier, (s) => verifyCycle(s, { cycleId: cycle.id }));
    status = 'verified';
  }
  if (status === 'verified') {
    if (target === 'verified') return;
    const asked = await ctx.requestOf(APPROVE_ENTITY, cycle.id);
    if (asked?.status !== 'pending') return;
    ctx.clock.pin(stamp(ctx, day(3), '15:00'));
    await ctx.as(APPROVER, (s) => approveCycle(s, { cycleId: cycle.id }));
    tally.add('cycles approved');
  }
}
