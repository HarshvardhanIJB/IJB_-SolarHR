import { and, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDailyRecords,
  attendanceDeviceImports,
  locations,
} from '@solarhr/db';
import {
  DEVICE_IMPORT_APPROVAL,
  DEVICE_LOG_FORMATS,
  mapDeviceUser,
  runDeviceImport,
  saveDevice,
} from '@solarhr/module-attendance';
import type { StoryContext, Tally } from '../context';
import { timeline } from '../timeline';
import { HR, HR_CHECKER, personByName, type Chapter, type PersonRef } from './shared';

/*
 * A biometric gate at the Gujarat demo site. The time chapter leaves these people's latest working
 * days without punches until the gate's log is in; this chapter registers the device, matches its
 * user ids and imports an invented log through the ordinary import, with one id that matches nobody
 * so the screen has something to sort out. The days it fills were worked out as absent, so the
 * second HR administrator confirms it, as at any company. Told once: a later release adds nothing.
 */

export const DEVICE_PEOPLE = [
  'Kavya Demo-Patel',
  'Bharat Demo-Vaghela',
  'Deepak Demo-Rathod',
] as const;

/** How many of the latest working days the gate's log covers. */
export const DEVICE_DAYS = 5;

const SITE = 'GJ-SITE-01';
const UNMATCHED_ID = '117';

/** True once the gate's log has been imported. */
export async function devicesTold(ctx: StoryContext): Promise<boolean> {
  const rows = await ctx.db
    .select({ id: attendanceDeviceImports.id })
    .from(attendanceDeviceImports)
    .where(eq(attendanceDeviceImports.orgId, ctx.orgId))
    .limit(1);
  return rows.length > 0;
}

async function emptyDays(ctx: StoryContext, personIds: string[], from: string): Promise<string[]> {
  const rows = await ctx.db
    .select({
      personId: attendanceDailyRecords.personId,
      date: attendanceDailyRecords.workDate,
      status: attendanceDailyRecords.status,
      firstIn: attendanceDailyRecords.firstInAt,
    })
    .from(attendanceDailyRecords)
    .where(
      and(
        eq(attendanceDailyRecords.orgId, ctx.orgId),
        inArray(attendanceDailyRecords.personId, personIds),
        gte(attendanceDailyRecords.workDate, from),
        lte(attendanceDailyRecords.workDate, ctx.clock.yesterday),
      ),
    );
  const byDate = new Map<string, number>();
  for (const row of rows)
    if (row.status === 'absent' && !row.firstIn)
      byDate.set(row.date, (byDate.get(row.date) ?? 0) + 1);
  return [...byDate]
    .filter(([, n]) => n === personIds.length)
    .map(([date]) => date)
    .sort()
    .slice(-DEVICE_DAYS);
}

/** An invented attendance log: tab separated, padded ids, state 0 in and 1 out. */
function logOf(dates: readonly string[], ids: readonly string[]): string {
  const lines: string[] = [];
  const line = (id: string, date: string, time: string, state: '0' | '1') =>
    lines.push(`${id.padStart(5)}\t${date} ${time}\t1\t${state}\t1\t0`);
  dates.forEach((date, day) => {
    ids.forEach((id, i) => {
      line(id, date, `08:5${(day + i) % 10}:1${i}`, '0');
      line(id, date, `18:0${(day + 2 * i) % 10}:4${i}`, '1');
    });
  });
  line(UNMATCHED_ID, dates.at(-1)!, '09:02:00', '0');
  return `${lines.join('\r\n')}\r\n`;
}

export const devicesChapter: Chapter = {
  key: 'devices',
  dependsOn: ['time'],
  // A guess (one device, some thirty reads over five days), to be set from GitHub's printed count.
  statementBudget: 800,
  order: ['punches from the gate'],
  async run(ctx: StoryContext, tally: Tally) {
    if (await devicesTold(ctx)) return;
    const found = await Promise.all(DEVICE_PEOPLE.map((name) => personByName(ctx, name)));
    const people = found.filter((p): p is PersonRef => p !== null);
    const [site] = await ctx.db
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.orgId, ctx.orgId), eq(locations.code, SITE)));
    if (people.length !== DEVICE_PEOPLE.length || !site) {
      tally.skip('the gate device: its site or its people are missing');
      return;
    }
    const line = await timeline(ctx);
    const dates = await emptyDays(
      ctx,
      people.map((p) => p.personId),
      line.period(line.current).from,
    );
    if (dates.length === 0) {
      tally.note('the gate’s log waits for a working day with no punches yet');
      return;
    }
    const format = DEVICE_LOG_FORMATS.find((f) => f.key === 'attlog')!;
    const ids = people.map((_, i) => String(101 + i));
    const importId = await ctx.as(HR, async (s) => {
      const device = await saveDevice(s, {
        name: 'Gujarat site gate',
        locationId: site.id,
        timeZone: ctx.clock.timeZone,
        format: format.key,
        definition: format.definition,
        directionRule: 'alternate',
        repeatSeconds: 60,
        active: true,
      });
      for (const [i, person] of people.entries())
        await mapDeviceUser(s, {
          deviceId: device.id,
          deviceUserId: ids[i]!,
          personId: person.personId,
        });
      const done = await runDeviceImport(
        s,
        {
          deviceId: device.id,
          file: { name: 'gujarat-gate_attlog.dat', bytes: Buffer.from(logOf(dates, ids)) },
        },
        { now: ctx.clock.now },
      );
      tally.add('punches from the gate', done.toImport + done.toConfirm);
      return done.importId;
    });
    const [request] = await ctx.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, ctx.orgId),
          eq(approvalRequests.entityType, DEVICE_IMPORT_APPROVAL),
          eq(approvalRequests.entityId, importId),
          eq(approvalRequests.status, 'pending'),
        ),
      );
    if (request) await ctx.approve(request.id, HR_CHECKER, ctx.clock.now);
  },
};
