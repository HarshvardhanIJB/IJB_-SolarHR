import { createHash } from 'node:crypto';
import {
  attendanceCheckIns,
  attendanceLocationNotices,
  attendanceLocationSettings,
  attendancePositions,
  attendancePunches,
  locations,
} from '@solarhr/db';
import { and, eq, gte, inArray, like } from '@solarhr/db/orm';
import { businessDate } from '@solarhr/core';
import { LOCATION_NOTICE_VERSION } from '@solarhr/module-attendance';
import { type StoryContext, type Tally } from '../context';
import { PUNCH_KEY } from '../timeline';

/*
 * Where attendance happened, for the story's latest working day: an O&M technician away from their
 * site on field duty, with three check-ins, and a site supervisor whose morning punch fell outside
 * their site's boundary. Raw inserts, as the story's punches are: no service stamps a past time for someone
 * without a login. Every place, note and coordinate is invented.
 */

/* Both stay with the company through the story: someone who leaves is not at work on a later day. */
export const FIELD_DUTY = 'Jignesh Demo-Parmar';
export const OUTSIDE_PUNCH = 'Ramesh Demo-Meena';
export const FIELD_PEOPLE = [FIELD_DUTY, OUTSIDE_PUNCH];

const CHECK_IN_KEY = `${PUNCH_KEY}check-in:`;

/** The polygon of the Rajasthan demo site and the circle of the Gujarat one, as the seed has them. */
const SITES = ['RJ-SITE-01', 'GJ-SITE-01'] as const;

const CHECK_INS = [
  {
    at: '10:40',
    place: 'Grid substation, bay 3',
    note: 'Metering cubicle checked with the utility engineer.',
    lat: 23.8712,
    lng: 71.2486,
  },
  {
    at: '13:15',
    place: 'Cable supplier’s yard',
    note: 'Two drums inspected before dispatch.',
    lat: 23.8391,
    lng: 71.2977,
  },
  {
    at: '15:50',
    place: 'Block land records office',
    note: 'Collected the access road papers.',
    lat: 23.8504,
    lng: 71.3618,
  },
] as const;

/** True once the story has its field day: a later release adds no second one. */
export async function fieldDayTold(ctx: StoryContext): Promise<boolean> {
  const rows = await ctx.db
    .select({ id: attendanceCheckIns.id })
    .from(attendanceCheckIns)
    .where(
      and(
        eq(attendanceCheckIns.orgId, ctx.orgId),
        like(attendanceCheckIns.idempotencyKey, `${CHECK_IN_KEY}%`),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * `person:date` for every day since `from` on which one of them already has a punch. A site released
 * before has ordinary punches up to then, and a punch is never rewritten: the field day waits for a
 * day still empty.
 */
export async function punchedDays(
  ctx: StoryContext,
  personIds: string[],
  from: string,
): Promise<Set<string>> {
  const rows = await ctx.db
    .select({ personId: attendancePunches.personId, at: attendancePunches.punchedAt })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, ctx.orgId),
        inArray(attendancePunches.personId, personIds),
        gte(attendancePunches.punchedAt, ctx.clock.at(from, '00:00')),
      ),
    );
  return new Set(rows.map((r) => `${r.personId}:${businessDate(ctx.clock.timeZone, r.at)}`));
}

export async function tellFieldDay(
  ctx: StoryContext,
  tally: Tally,
  date: string,
  people: { duty: string; outside: string },
): Promise<void> {
  const sites = await ctx.db
    .select({ id: locations.id, code: locations.code, geofence: locations.geofence })
    .from(locations)
    .where(and(eq(locations.orgId, ctx.orgId), inArray(locations.code, [...SITES])));
  const rajasthan = sites.find((s) => s.code === 'RJ-SITE-01');
  const gujarat = sites.find((s) => s.code === 'GJ-SITE-01');
  const [settings] = await ctx.db
    .select({ days: attendanceLocationSettings.retentionDays })
    .from(attendanceLocationSettings)
    .where(eq(attendanceLocationSettings.orgId, ctx.orgId));
  if (!rajasthan?.geofence || !gujarat || !settings) {
    tally.skip('the field day: the demo sites or the retention period are missing');
    return;
  }
  const at = (time: string) => ctx.clock.at(date, time);
  const orgId = ctx.orgId;

  await ctx.db.insert(attendanceLocationNotices).values(
    [people.duty, people.outside].map((personId) => ({
      orgId,
      personId,
      textVersion: LOCATION_NOTICE_VERSION,
      retentionDays: settings.days,
      textSha256: createHash('sha256').update('demo story').digest('hex'),
      acceptedAt: at('08:30'),
    })),
  );

  const punch = (
    personId: string,
    direction: 'in' | 'out',
    time: string,
    kind: 'office' | 'on_duty',
    locationStatus: 'inside' | 'outside' | 'not_checked',
  ) => ({
    orgId,
    personId,
    punchedAt: at(time),
    direction,
    kind,
    source: 'phone',
    idempotencyKey: `${PUNCH_KEY}${date}:${direction}`,
    locationStatus,
    locationAccuracyM: locationStatus === 'not_checked' ? null : 14,
  });
  const punches = await ctx.db
    .insert(attendancePunches)
    .values([
      punch(people.duty, 'in', '09:05', 'on_duty', 'not_checked'),
      punch(people.duty, 'out', '18:20', 'on_duty', 'not_checked'),
      punch(people.outside, 'in', '09:02', 'office', 'outside'),
      punch(people.outside, 'out', '18:10', 'office', 'inside'),
    ])
    .onConflictDoNothing()
    .returning({
      id: attendancePunches.id,
      personId: attendancePunches.personId,
      direction: attendancePunches.direction,
      punchedAt: attendancePunches.punchedAt,
    });
  const checkIns = await ctx.db
    .insert(attendanceCheckIns)
    .values(
      CHECK_INS.map((c, i) => ({
        orgId,
        personId: people.duty,
        workDate: date,
        recordedAt: at(c.at),
        place: c.place,
        note: c.note,
        siteId: gujarat.id,
        idempotencyKey: `${CHECK_IN_KEY}${date}:${i}`,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: attendanceCheckIns.id, recordedAt: attendanceCheckIns.recordedAt });

  // Where each was: the duty day's punches near its first and last stops, the other person's
  // morning punch 650 m north of the site's boundary and the evening one inside it.
  const spot = (personId: string, direction: string) =>
    personId === people.duty
      ? direction === 'in'
        ? { siteId: gujarat.id, latitude: 23.8991, longitude: 71.2018, fence: null }
        : { siteId: gujarat.id, latitude: 23.8507, longitude: 71.3611, fence: null }
      : {
          siteId: rajasthan.id,
          latitude: direction === 'in' ? 27.5559 : 27.5412,
          longitude: 71.9246,
          fence: rajasthan.geofence as never,
        };
  const positions = [
    ...punches.map((row) => ({
      orgId,
      personId: row.personId,
      punchId: row.id,
      workDate: date,
      accuracyM: 14,
      capturedAt: row.punchedAt,
      ...spot(row.personId, row.direction),
    })),
    ...checkIns.map((row) => {
      const c = CHECK_INS.find((x) => at(x.at).getTime() === row.recordedAt.getTime())!;
      return {
        orgId,
        personId: people.duty,
        checkInId: row.id,
        workDate: date,
        siteId: gujarat.id,
        latitude: c.lat,
        longitude: c.lng,
        accuracyM: 22,
        fence: null,
        capturedAt: row.recordedAt,
      };
    }),
  ];
  if (positions.length > 0) await ctx.db.insert(attendancePositions).values(positions);
  tally.add('punches added', punches.length);
  tally.add('check-ins added', checkIns.length);
}
