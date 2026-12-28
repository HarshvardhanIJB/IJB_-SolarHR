import { HIDDEN, registerDataset, type DataRow } from '@solarhr/module-reports/datasets';
import { orgPermissions as p } from './permissions';
import { unitNames } from './reports';
import { positionsResource } from './resources';
import { loadNodes } from './structure';

/*
 * Positions as a report builder dataset (WP-61a): every seat in force today under the viewer's
 * position scope. Who holds one is named only where the org chart would name them.
 */

const SEAT_STATUS: Record<string, string> = {
  active: 'Active',
  frozen: 'Frozen',
  planned: 'Planned',
  closed: 'Closed',
};

registerDataset({
  id: 'positions',
  title: 'Positions',
  note: 'One row for each seat in force today, filled or empty. Closed seats are listed too, which the org chart leaves out: filter Seat status to leave them out.',
  group: 'people',
  anyOf: [p['org.position.read']],
  fields: [
    { key: 'seat', label: 'Seat', type: 'text' },
    { key: 'title', label: 'Job title', type: 'text' },
    { key: 'department', label: 'Department', type: 'choice' },
    { key: 'grade', label: 'Grade', type: 'choice' },
    { key: 'entity', label: 'Legal entity', type: 'choice', initial: false },
    { key: 'location', label: 'Location', type: 'choice', initial: false },
    { key: 'status', label: 'Seat status', type: 'choice' },
    { key: 'filled', label: 'Occupancy', type: 'choice' },
    { key: 'holder', label: 'Held by', type: 'text', anyOf: [p['org.person.read']] },
  ],
  load: async ({ s, today }) => {
    const names = await unitNames(s);
    const named = (id: string | null | undefined) => (id ? (names.get(id) ?? null) : null);
    const scope = await s.where(positionsResource, p['org.position.read']);
    const seats = await loadNodes(s.tx, s.actor.orgId, today, scope);
    const rows: DataRow[] = [];
    for (const seat of seats) {
      const mayName = await s.allows(positionsResource, p['org.person.read'], {
        orgId: s.actor.orgId,
        departmentId: seat.departmentId,
        legalEntityId: seat.legalEntityId,
      });
      rows.push({
        seat: seat.code,
        title: seat.title,
        department: named(seat.departmentId),
        grade: named(seat.gradeId),
        entity: named(seat.legalEntityId),
        location: named(seat.locationId),
        status: SEAT_STATUS[seat.status] ?? seat.status,
        // A closed seat is not one waiting to be filled.
        filled: seat.status === 'closed' && !seat.holder ? null : seat.holder ? 'Filled' : 'Empty',
        holder: mayName ? (seat.holder?.fullName ?? null) : HIDDEN,
      });
    }
    return { rows };
  },
});
