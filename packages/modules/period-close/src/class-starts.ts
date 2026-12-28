import { and, eq, gt, inArray, max } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  attendancePunches,
  periodCloseOvertime,
  periodClosePeriods,
  periodCloseSettings,
  periodCloseSnapshotPeople,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import type { ClassStarts } from '@solarhr/module-people';
import { now as clockNow } from './clock';
import { today as orgDate, trustedSession } from './context';
import { generatedSpans } from './periods';
import { addDays } from './pure';

/*
 * The dates a person's overtime class may change from: first days of attendance periods of their
 * company. Never one closed with them in it; one that has begun only while nothing is worked or
 * worked out for them in it.
 */
export const classStarts: ClassStarts = async (s: ScopedSession, personId: string) => {
  const t = trustedSession(s);
  const orgId = t.actor.orgId;
  const today = await orgDate(s, clockNow());
  const entity = (await loadDirectory(t, [personId], today, today)).seatOf(
    personId,
    today,
  )?.legalEntityId;
  const cycles = await t.tx
    .selectDistinct({ id: periodCloseSettings.legalEntityId })
    .from(periodCloseSettings)
    .where(
      and(
        eq(periodCloseSettings.orgId, orgId),
        ...(entity ? [eq(periodCloseSettings.legalEntityId, entity)] : []),
      ),
    );
  const dates = new Set<string>();
  for (const { id } of cycles.sort((a, b) => a.id.localeCompare(b.id)))
    for (const span of await generatedSpans(t, id, {
      from: addDays(today, -366),
      to: addDays(today, 200),
    }))
      dates.add(span.from);

  const [closed] = await t.tx
    .select({ from: max(periodClosePeriods.fromDate) })
    .from(periodCloseSnapshotPeople)
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseSnapshotPeople.periodId))
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, orgId),
        eq(periodCloseSnapshotPeople.personId, personId),
      ),
    );
  const [computed] = await t.tx
    .select({ from: max(periodClosePeriods.fromDate) })
    .from(periodCloseOvertime)
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseOvertime.periodId))
    .where(
      and(
        eq(periodCloseOvertime.orgId, orgId),
        eq(periodCloseOvertime.personId, personId),
        inArray(periodCloseOvertime.status, ['pending', 'approved']),
      ),
    );
  const [day] = await t.tx
    .select({ on: max(attendanceDailyRecords.workDate) })
    .from(attendanceDailyRecords)
    .where(
      and(
        eq(attendanceDailyRecords.orgId, orgId),
        eq(attendanceDailyRecords.personId, personId),
        gt(attendanceDailyRecords.workedMinutes, 0),
      ),
    );
  const [punch] = await t.tx
    .select({ at: max(attendancePunches.punchedAt) })
    .from(attendancePunches)
    .where(and(eq(attendancePunches.orgId, orgId), eq(attendancePunches.personId, personId)));
  const punched = punch?.at ? await orgDate(s, punch.at) : null;
  const worked = [day?.on ?? null, punched].reduce<string | null>(
    (a, b) => (b && (!a || b > a) ? b : a),
    null,
  );
  const after = (date: string, limit: string | null | undefined) => !limit || date > limit;
  const options = [...dates]
    .sort()
    .filter(
      (d) =>
        after(d, closed?.from) && (d > today || (after(d, worked) && after(d, computed?.from))),
    );
  return { options, next: options.find((d) => d > today) ?? null };
};
