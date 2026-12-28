import { sql } from '@solarhr/db/orm';
import { type ScopedSession } from '@solarhr/core';
import { registerReport, type Row } from '@solarhr/module-reports/registry';
import { orgPermissions as p } from './permissions';
import { positionsResource } from './resources';
import { loadNodes } from './structure';

/*
 * The organisation module's report (WP-60): vacancies, the approved seats nobody holds, under the
 * viewer's position scope. It counts them as the headcount plan does: frozen and closed seats are
 * not vacancies.
 */

const UNITS = ['department', 'entity', 'location', 'grade'] as const;
type Unit = (typeof UNITS)[number];

export async function unitNames(s: ScopedSession): Promise<Map<string, string>> {
  const orgId = s.actor.orgId;
  const { rows } = await s.tx.execute<{ id: string; label: string }>(sql`
    select id, name as label from departments where org_id = ${orgId}::uuid
    union all select id, code from grades where org_id = ${orgId}::uuid
    union all select id, code from legal_entities where org_id = ${orgId}::uuid
    union all select id, name from locations where org_id = ${orgId}::uuid`);
  return new Map(rows.map((r) => [r.id, r.label]));
}

async function seatsOf(s: ScopedSession, asOf: string) {
  const scope = await s.where(positionsResource, p['org.position.read']);
  return loadNodes(s.tx, s.actor.orgId, asOf, scope);
}

const openSeats = async (s: ScopedSession, asOf: string) =>
  (await seatsOf(s, asOf)).filter(
    (seat) => seat.status !== 'closed' && seat.status !== 'frozen' && seat.holder === null,
  );

const unitId = (seat: Awaited<ReturnType<typeof openSeats>>[number], unit: Unit) =>
  unit === 'department'
    ? seat.departmentId
    : unit === 'entity'
      ? seat.legalEntityId
      : unit === 'location'
        ? seat.locationId
        : seat.gradeId;

const LABELS: Record<Unit, string> = {
  department: 'Department',
  entity: 'Legal entity',
  location: 'Location',
  grade: 'Grade',
};

registerReport({
  id: 'org.vacancies',
  title: 'Vacancies',
  note: 'Approved seats with nobody in them on the date. Frozen and closed seats are not counted.',
  group: 'people',
  anyOf: [p['org.position.read']],
  wide: true,
  filters: [
    { key: 'asOf', label: 'As on', type: 'date', initial: (today) => today },
    ...UNITS.map((unit) => ({
      key: unit,
      label: LABELS[unit],
      type: 'select' as const,
      options: async ({ s, today }: { s: ScopedSession; today: string }) => {
        const names = await unitNames(s);
        // Every unit with a seat, so a choice stays valid for a past date and once it is filled.
        const used = new Set((await seatsOf(s, today)).map((seat) => unitId(seat, unit)));
        return [...used]
          .flatMap((id) => (id && names.has(id) ? [{ value: id, label: names.get(id)! }] : []))
          .sort((a, b) => a.label.localeCompare(b.label));
      },
    })),
  ],
  columns: [
    { key: 'seat', header: 'Seat', type: 'text' },
    { key: 'title', header: 'Job title', type: 'text' },
    { key: 'department', header: 'Department', type: 'text' },
    { key: 'grade', header: 'Grade', type: 'text' },
    { key: 'entity', header: 'Legal entity', type: 'text' },
    { key: 'location', header: 'Location', type: 'text' },
    { key: 'status', header: 'Seat status', type: 'text' },
  ],
  rows: async ({ s, filters }) => {
    const names = await unitNames(s);
    const named = (id: string | null | undefined) => (id ? (names.get(id) ?? null) : null);
    return (await openSeats(s, filters.asOf!))
      .filter((seat) => UNITS.every((u) => !filters[u] || unitId(seat, u) === filters[u]))
      .map((seat): Row => ({
        seat: seat.code,
        title: seat.title,
        department: named(seat.departmentId),
        grade: named(seat.gradeId),
        entity: named(seat.legalEntityId),
        location: named(seat.locationId),
        status: seat.status === 'planned' ? 'Planned' : 'Open',
      }))
      .sort((a, b) => String(a.seat).localeCompare(String(b.seat)));
  },
});
