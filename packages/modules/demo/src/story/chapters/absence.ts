import { and, eq } from '@solarhr/db/orm';
import { absenceCases } from '@solarhr/db';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { simplePdf } from '@solarhr/module-joining';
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
 * administrator, so nothing is left waiting in anyone's inbox.
 */

/** Compliance officer: no other chapter gives her a part. */
export const STOPPED_COMING = 'Nandini Demo-Shah';
export const ABSENT_DAYS = 24;
const OPENED_DAYS_AGO = 14;
const ADDRESS = '22 Demo Society, Invented Road, Pune 411004';
const WITNESS = 'Pooja Demo-Nair';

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
  await ctx.approveAll(ABSENCE_PAY_ENTITY, choice.id, [HR_CHECKER], ctx.clock.now);
}

export const absenceChapter: Chapter = {
  key: 'absence',
  dependsOn: ['people', 'time'],
  order: ['absence cases opened', 'absence notices delivered'],
  async run(ctx, tally) {
    await part(tally, `the absence of ${STOPPED_COMING}`, () => story(ctx, tally));
  },
};
