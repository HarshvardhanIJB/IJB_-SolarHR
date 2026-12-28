import { and, desc, eq } from '@solarhr/db/orm';
import { absenceCases, absencePayChoices, people } from '@solarhr/db';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { simplePdf } from '@solarhr/module-joining';
import { convertAbsenceToLossOfPay } from '@solarhr/module-leave';
import {
  ABSENCE_PAY_ENTITY,
  chooseAbsencePay,
  getAbsenceCase,
  openAbsenceCase,
  prepareNotice,
  recordDispatch,
  runAbsenceNotices,
} from '@solarhr/module-offboarding';
import { addDays, atStoryTime, weekday } from '../clock';
import type { StoryContext, Tally } from '../context';
import { realTimeStore } from './joiners';
import { HR, HR_CHECKER, part, personByName, type Chapter } from './shared';

/*
 * One person who has stopped coming without resigning, part-way through: the time chapter records
 * nothing for her from `ABSENT_DAYS` days before today, HR opens the case two weeks ago, the first
 * notice is delivered by hand, the second follows once her time to reply has passed and is still
 * running, and how this month is paid has been asked for by HR and approved by a second HR
 * administrator, so nothing is left waiting in anyone's inbox. On a later release the month's pay
 * run goes on without her the same way (`answerAbsence`), and she stays absent in attendance.
 */

/** Compliance officer: no other chapter gives her a part. */
export const STOPPED_COMING = 'Nandini Demo-Shah';
export const ABSENT_DAYS = 24;
const OPENED_DAYS_AGO = 14;
const ADDRESS = '22 Demo Society, Invented Road, Pune 411004';
const WITNESS = 'Pooja Demo-Nair';

/** Her case in the story, the newest if a visitor has opened another. */
async function storyCase(ctx: StoryContext) {
  const [found] = await ctx.db
    .select({
      id: absenceCases.id,
      stage: absenceCases.stage,
      absentFrom: absenceCases.absentFrom,
      outcomeOn: absenceCases.outcomeOn,
    })
    .from(absenceCases)
    .innerJoin(people, eq(people.id, absenceCases.personId))
    .where(and(eq(absenceCases.orgId, ctx.orgId), eq(people.fullName, STOPPED_COMING)))
    .orderBy(desc(absenceCases.openedOn))
    .limit(1);
  return found;
}

/**
 * Whether she was away on a day: from the first day of her case once there is one (a later release
 * must not punch her in), else from `ABSENT_DAYS` before today; until the day she came back.
 */
export async function awayOn(ctx: StoryContext): Promise<(date: string) => boolean> {
  const found = await storyCase(ctx);
  const from = found?.absentFrom ?? addDays(ctx.today, -ABSENT_DAYS);
  const back = found?.stage === 'returned' ? found.outcomeOn : null;
  return (date) => date >= from && (!back || date < back);
}

/**
 * What a pay run cannot go on with while an absence case is open. For the story's own case HR does
 * what the case screen offers: a month with days worked is asked to be paid (the approval records
 * the absent days as loss of pay), a month without any is asked to be left out and `leaveOut` takes
 * her out of the run, a second HR administrator agreeing each time; days still undecided under an
 * approved choice are recorded as loss of pay, as the case's day list offers. Anything else (a visitor's case,
 * or a choice a visitor made) is HR's to decide: the answer is true and the run waits.
 */
export async function answerAbsence(
  ctx: StoryContext,
  month: string,
  findings: readonly { key: string; personId: string | null; personName: string }[],
  at: Date,
  leaveOut: (personId: string) => Promise<void>,
): Promise<boolean> {
  for (const finding of findings) {
    const found = finding.personName === STOPPED_COMING ? await storyCase(ctx) : undefined;
    const out = finding.key === 'absence_leave_out';
    if (found && finding.personId && finding.key === 'absence_days_undecided') {
      await recordLossOfPay(ctx, found.id, finding.personId, month, at);
      continue;
    }
    if (!found || !finding.personId || !(out || finding.key === 'absence_pay_choice')) return true;
    const [agreed] = await ctx.db
      .select({ choice: absencePayChoices.choice })
      .from(absencePayChoices)
      .where(
        and(
          eq(absencePayChoices.caseId, found.id),
          eq(absencePayChoices.month, `${month}-01`),
          eq(absencePayChoices.status, 'approved'),
        ),
      )
      .limit(1);
    if (!agreed)
      // At the run's own time: the case's months are counted from the story's today.
      await atStoryTime(at, async () => {
        const asked = await ctx.as(HR, (s) =>
          chooseAbsencePay(s, {
            caseId: found.id,
            month,
            choice: out ? 'leave_out' : 'pay_worked',
            reason: out
              ? 'Still not heard from: nothing is paid for this month now.'
              : 'Pay the days worked while we wait to hear from her.',
          }),
        );
        await ctx.approveAll(ABSENCE_PAY_ENTITY, asked.id, [HR_CHECKER], at);
      });
    if (out) await leaveOut(finding.personId);
  }
  return false;
}

/** HR records loss of pay on the undecided days of the case up to the run's month. */
async function recordLossOfPay(
  ctx: StoryContext,
  caseId: string,
  personId: string,
  month: string,
  at: Date,
): Promise<void> {
  await atStoryTime(at, async () => {
    const view = await ctx.as(HR, (s) => getAbsenceCase(s, caseId));
    for (const day of view.days)
      if (day.state === 'undecided' && day.date.slice(0, 7) <= month)
        await ctx.as(HR, (s) =>
          convertAbsenceToLossOfPay(
            s,
            { personId, date: day.date, reason: 'Absent without notice; no leave applied for.' },
            { now: at },
          ),
        );
  });
}

const workingDayFrom = (date: string) => {
  let d = date;
  while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, 1);
  return d;
};

function on<R>(ctx: StoryContext, date: string, hhmm: string, work: (now: Date) => Promise<R>) {
  const now = ctx.clock.at(date, hhmm);
  return atStoryTime(now, () => work(now));
}

/** The letter of a prepared notice: drawn by the real renderer when there is one. */
async function draw(ctx: StoryContext, date: string): Promise<void> {
  const real = process.env['DEMO_STORY_RENDER'] === 'true' ? createChromiumPdfRenderer() : null;
  const renderer = real ?? {
    fontCss: '',
    render: async () =>
      Buffer.from(
        simplePdf('Demo document: absence notice', [
          `Demo document for ${STOPPED_COMING}.`,
          'Invented for the SolarHR demo. It belongs to no real person.',
        ]),
      ),
  };
  try {
    const at = ctx.clock.at(date, '11:30');
    await atStoryTime(at, () =>
      runAbsenceNotices(ctx.db, { renderer, store: realTimeStore(), now: () => at }),
    );
  } finally {
    if (real) await real.close();
  }
}

/** Prepares the next notice on a day and delivers it by hand. */
async function deliver(
  ctx: StoryContext,
  tally: Tally,
  caseId: string,
  date: string,
): Promise<string | null> {
  const notice = await on(ctx, date, '11:00', () =>
    ctx.as(HR, (s) => prepareNotice(s, { caseId })),
  );
  await draw(ctx, date);
  const { replyDueOn } = await on(ctx, date, '16:00', () =>
    ctx.as(HR, (s) =>
      recordDispatch(s, {
        noticeId: notice.id,
        channel: 'by_hand',
        address: ADDRESS,
        sentOn: date,
        witness: WITNESS,
      }),
    ),
  );
  tally.add('absence notices delivered');
  return replyDueOn;
}

async function story(ctx: StoryContext, tally: Tally): Promise<void> {
  const person = await personByName(ctx, STOPPED_COMING);
  if (!person) {
    tally.skip(`${STOPPED_COMING} is not on the books`);
    return;
  }
  const [existing] = await ctx.db
    .select({ id: absenceCases.id })
    .from(absenceCases)
    .where(and(eq(absenceCases.orgId, ctx.orgId), eq(absenceCases.personId, person.personId)))
    .limit(1);
  // Once a case exists it is the story's, or a visitor's to take further.
  if (existing) return;
  const openOn = workingDayFrom(addDays(ctx.today, -OPENED_DAYS_AGO));
  const { id: caseId } = await on(ctx, openOn, '10:00', () =>
    ctx.as(HR, (s) => openAbsenceCase(s, { personId: person.personId, source: 'alert' })),
  );
  tally.add('absence cases opened');
  const firstDue = await deliver(ctx, tally, caseId, openOn);
  if (firstDue) {
    const next = workingDayFrom(addDays(firstDue, 1));
    if (next <= ctx.today) await deliver(ctx, tally, caseId, next);
  }
  // At the story's own now, which a release on a fixed day does not share with the machine.
  const now = ctx.clock.now;
  ctx.clock.pin(now);
  await atStoryTime(now, async () => {
    const view = await ctx.as(HR, (s) => getAbsenceCase(s, caseId));
    const month = view.payMonths.at(-1);
    if (!month) return;
    const choice = await ctx.as(HR, (s) =>
      chooseAbsencePay(s, {
        caseId,
        month: month.month,
        choice: month.workedDays ? 'pay_worked' : 'leave_out',
        reason: month.workedDays
          ? 'Pay the days worked while we wait to hear from her.'
          : 'No day worked this month: pay later.',
      }),
    );
    await ctx.approveAll(ABSENCE_PAY_ENTITY, choice.id, [HR_CHECKER], now);
  });
}

export const absenceChapter: Chapter = {
  key: 'absence',
  // 256 counted on GitHub once owed months read the service chain and the brought-in figures.
  statementBudget: 290,
  dependsOn: ['people', 'time'],
  order: ['absence cases opened', 'absence notices delivered'],
  async run(ctx, tally) {
    await part(tally, `the absence of ${STOPPED_COMING}`, () => story(ctx, tally));
  },
};
