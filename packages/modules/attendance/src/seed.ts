import { eq } from '@solarhr/db/orm';
import { attendanceShifts, attendanceWeekPatterns, type Database } from '@solarhr/db';
import { createReferenceContext, systemActor, withScope } from '@solarhr/core';
import { DEMO_EFFECTIVE_FROM } from './demo-policy';
import { applyAttendanceReference } from './reference';
import { registerAttendanceApprovals } from './register';
import { assignRoster, saveShift, savePattern } from './roster';
import { ensureAttendancePacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-20): attendance's reference data (./reference.ts,
 * with the demo's ids), then the attendance policy pack's invented demo version, a general day
 * shift, a night shift, weekly-off patterns and a default roster. Idempotent. Nothing here is a
 * real company's policy.
 */

/** Demo shifts are made without recomputing days: the seed leaves no attendance records behind. */
const quiet = { recompute: false } as const;

/** The wording a person agrees to before their first selfie punch. Shown and stored as the same text. */
export const SELFIE_CONSENT_TEXT =
  'I agree that a photo of my face is taken at the moment I punch, kept for the period set in the attendance policy, and viewed only by people who check attendance.';

export async function seedAttendance(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; shifts: number }> {
  registerAttendanceApprovals();
  const { ctx } = await createReferenceContext(db, orgId, 'attendance', { mode: 'demo' });
  const permissions = await applyAttendanceReference(ctx);

  // The pack is reference data above; this adds its invented demo version.
  await ensureAttendancePacks(db, orgId, { withDemoValues: options.demoData !== false });
  if (options.demoData === false) return { permissions, shifts: 0 };

  let shifts = 0;
  await withScope(db, systemActor(orgId), async (s) => {
    const have = new Set(
      (
        await s.tx
          .select({ code: attendanceShifts.code })
          .from(attendanceShifts)
          .where(eq(attendanceShifts.orgId, orgId))
      ).map((r) => r.code),
    );
    if (have.has('GEN')) return;
    const day = await saveShift(
      s,
      {
        code: 'GEN',
        name: 'General shift',
        effectiveFrom: DEMO_EFFECTIVE_FROM,
        startTime: '09:00',
        endTime: '18:00',
        breaks: [{ start: '13:00', end: '14:00', paid: false }],
      },
      quiet,
    );
    await saveShift(
      s,
      {
        code: 'NGT',
        name: 'Night shift',
        effectiveFrom: DEMO_EFFECTIVE_FROM,
        startTime: '22:00',
        endTime: '06:00',
        breaks: [],
      },
      quiet,
    );
    shifts = 2;
    const havePatterns = new Set(
      (
        await s.tx
          .select({ code: attendanceWeekPatterns.code })
          .from(attendanceWeekPatterns)
          .where(eq(attendanceWeekPatterns.orgId, orgId))
      ).map((r) => r.code),
    );
    let weekend: { id: string } | undefined;
    if (!havePatterns.has('SUN')) {
      await savePattern(
        s,
        {
          code: 'SUN',
          name: 'Sunday off',
          effectiveFrom: DEMO_EFFECTIVE_FROM,
          offDays: [{ weekday: 0, weeks: null }],
        },
        quiet,
      );
      weekend = await savePattern(
        s,
        {
          code: 'SAT24',
          name: 'Sunday and 2nd and 4th Saturday off',
          effectiveFrom: DEMO_EFFECTIVE_FROM,
          offDays: [
            { weekday: 0, weeks: null },
            { weekday: 6, weeks: [2, 4] },
          ],
        },
        quiet,
      );
    }
    if (weekend) {
      await assignRoster(
        s,
        {
          targetType: 'default',
          targetId: null,
          shiftId: day.id,
          weekPatternId: weekend.id,
          effectiveFrom: DEMO_EFFECTIVE_FROM,
        },
        quiet,
      );
    }
  });
  return { permissions, shifts };
}
