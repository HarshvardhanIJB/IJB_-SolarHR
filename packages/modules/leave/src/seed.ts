import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  leaveHolidayCalendarVersions,
  leaveHolidayCalendars,
  leaveHolidays,
  leaveTypeVersions,
  leaveTypes,
  type Database,
} from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { DEMO_EFFECTIVE_FROM, DEMO_LEAVE_TYPES } from './demo-policy';
import { applyLeaveReference } from './reference';
import { registerLeaveModule } from './register';
import { ensureLeavePacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-22): leave's reference data (./reference.ts, with
 * the demo's ids), then invented leave types, the leave policy pack's invented demo version and one
 * published holiday calendar. Idempotent. Nothing here is a real company's policy.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:leave:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

/** Invented demo holidays of the demo calendar (2026): two fixed national dates, one invented company day, two optional. */
export const DEMO_HOLIDAYS = [
  { date: '2026-01-26', label: 'Republic Day', kind: 'fixed' },
  { date: '2026-08-15', label: 'Independence Day', kind: 'fixed' },
  { date: '2026-10-02', label: 'Gandhi Jayanti', kind: 'fixed' },
  { date: '2026-11-11', label: 'Demo Foundation Day', kind: 'fixed' },
  { date: '2026-12-25', label: 'Christmas Day', kind: 'fixed' },
  { date: '2026-11-20', label: 'Demo Regional Festival', kind: 'optional' },
  { date: '2026-12-04', label: 'Demo Harvest Day', kind: 'optional' },
] as const;

export async function seedLeave(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; types: number }> {
  registerLeaveModule();
  const { ctx } = await createReferenceContext(db, orgId, 'leave', { mode: 'demo' });
  const permissions = await applyLeaveReference(ctx);

  let types = 0;
  if (options.demoData !== false) {
    for (const demo of DEMO_LEAVE_TYPES) {
      const typeId = demoId(`type:${demo.code}`);
      const inserted = await db
        .insert(leaveTypes)
        .values({
          id: typeId,
          orgId,
          code: demo.code,
          name: demo.name,
          category: demo.category,
          sortOrder: demo.sortOrder,
        })
        .onConflictDoNothing()
        .returning({ id: leaveTypes.id });
      types += inserted.length;
      const [type] = await db
        .select({ id: leaveTypes.id })
        .from(leaveTypes)
        .where(and(eq(leaveTypes.orgId, orgId), eq(leaveTypes.code, demo.code)));
      const [haveVersion] = await db
        .select({ id: leaveTypeVersions.id })
        .from(leaveTypeVersions)
        .where(eq(leaveTypeVersions.leaveTypeId, type!.id));
      if (!haveVersion) {
        await db.insert(leaveTypeVersions).values({
          id: demoId(`type-version:${demo.code}:1`),
          orgId,
          leaveTypeId: type!.id,
          effectiveFrom: DEMO_EFFECTIVE_FROM,
          paid: demo.paid,
          halfDaysAllowed: demo.halfDaysAllowed,
          documentAfterDays: demo.documentAfterDays,
          accrues: demo.accrues,
          eligibleGender: demo.eligibleGender,
          eligibleEmploymentTypes: demo.eligibleEmploymentTypes,
        });
      }
    }
  }
  await ensureLeavePacks(db, orgId, { withDemoValues: options.demoData !== false });
  if (options.demoData === false) return { permissions, types };

  const calendarId = demoId('calendar:all:2026');
  await db
    .insert(leaveHolidayCalendars)
    .values({
      id: calendarId,
      orgId,
      year: 2026,
      name: 'Demo company holidays 2026',
      scopeType: 'all',
      scopeRef: null,
    })
    .onConflictDoNothing();
  const [calendar] = await db
    .select({ id: leaveHolidayCalendars.id })
    .from(leaveHolidayCalendars)
    .where(
      and(
        eq(leaveHolidayCalendars.orgId, orgId),
        eq(leaveHolidayCalendars.year, 2026),
        eq(leaveHolidayCalendars.scopeType, 'all'),
      ),
    );
  const versionId = demoId('calendar:all:2026:v1');
  const [haveVersion] = await db
    .select({ id: leaveHolidayCalendarVersions.id })
    .from(leaveHolidayCalendarVersions)
    .where(eq(leaveHolidayCalendarVersions.calendarId, calendar!.id));
  if (!haveVersion) {
    await db.insert(leaveHolidayCalendarVersions).values({
      id: versionId,
      orgId,
      calendarId: calendar!.id,
      versionNo: 1,
      status: 'draft',
    });
    await db.insert(leaveHolidays).values(
      DEMO_HOLIDAYS.map((h) => ({
        orgId,
        versionId,
        date: h.date,
        label: h.label,
        kind: h.kind,
      })),
    );
    // The demo calendar is published as seeded data: it did not go through an approval.
    await db
      .update(leaveHolidayCalendarVersions)
      .set({ status: 'pending' })
      .where(eq(leaveHolidayCalendarVersions.id, versionId));
    await db
      .update(leaveHolidayCalendarVersions)
      .set({ status: 'published', publishedAt: new Date('2026-01-01T00:00:00+05:30') })
      .where(eq(leaveHolidayCalendarVersions.id, versionId));
  }
  return { permissions, types };
}
