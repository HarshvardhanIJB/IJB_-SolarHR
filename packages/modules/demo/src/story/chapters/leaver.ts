import { and, eq, ne } from '@solarhr/db/orm';
import { settlements } from '@solarhr/db';
import { openSettlement } from '@solarhr/module-settlements';
import { addMonths, addDays, weekday } from '../clock';
import { CAST, LEAVER_KEY } from '../cast';
import { HR, personByName, type Chapter } from './shared';

/*
 * The leaver: a site supervisor resigned and left in the month before today, serving half the notice
 * the grade asks for. HR opens the final settlement the way offboarding will (`openSettlement`), which
 * records the end of the employment on the last working day; the pay chapter takes the settlement
 * through verification and approval before the leaving month's run, which pays it.
 */

export const leaverChapter: Chapter = {
  key: 'leaver',
  dependsOn: ['people'],
  order: ['settlements opened', 'settlements kept'],
  async run(ctx, tally) {
    const member = CAST.find((m) => m.key === LEAVER_KEY)!;
    const person = await personByName(ctx, member.name);
    if (!person) {
      tally.skip(`${member.name} is not in the organisation`);
      return;
    }
    const [open] = await ctx.db
      .select({ id: settlements.id })
      .from(settlements)
      .where(
        and(
          eq(settlements.orgId, ctx.orgId),
          eq(settlements.personId, person.personId),
          ne(settlements.status, 'cancelled'),
        ),
      );
    if (open) {
      ctx.shared.set('settlement', open.id);
      tally.add('settlements kept');
      return;
    }
    let last = `${addMonths(ctx.clock.month, -1)}-12`;
    while (weekday(last) === 0 || weekday(last) === 6) last = addDays(last, 1);
    const at = ctx.clock.at(addDays(last, 1), '11:00');
    ctx.clock.pin(at);
    const row = await ctx.as(HR, (s) =>
      openSettlement(
        s,
        {
          personId: person.personId,
          employmentId: person.employmentId,
          lastWorkingDay: last,
          reason: 'resignation',
          noticeServedDays: 15,
          noticeRequiredDays: 30,
        },
        { now: at },
      ),
    );
    ctx.shared.set('settlement', row.id);
    tally.add('settlements opened');
  },
};
