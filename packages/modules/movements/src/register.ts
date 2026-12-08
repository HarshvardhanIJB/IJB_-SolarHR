import { and, asc, eq } from '@solarhr/db/orm';
import { movements } from '@solarhr/db';
import { hasPermission } from '@solarhr/core';
import '@solarhr/module-org';
import { registerTimelineSource } from '@solarhr/module-people';
import { trustedSession } from './context';
import { movementPermissions as p } from './permissions';
import { registerMovementApproval } from './propose';

let done = false;
/** What the module plugs in: its approval entity and the applied moves on the career timeline. */
export function registerMovementsModule(): void {
  if (done) return;
  done = true;
  registerMovementApproval();
  registerTimelineSource({
    key: 'movements',
    label: 'Move',
    // The person always sees their own; others need to hold the read permission.
    canRead: async (s, personId) => {
      if (hasPermission(s.actor, p['movements.move.read'])) return true;
      const own = await s.tx.query.people.findFirst({
        where: (x, { and: all, eq: is }) =>
          all(is(x.id, personId), is(x.userId, s.actor.userId ?? personId)),
      });
      return Boolean(own);
    },
    load: async (s, personId) => {
      const rows = await trustedSession(s)
        .tx.select()
        .from(movements)
        .where(
          and(
            eq(movements.orgId, s.actor.orgId),
            eq(movements.personId, personId),
            eq(movements.status, 'applied'),
          ),
        )
        .orderBy(asc(movements.effectiveOn));
      return rows.map((row) => ({
        date: row.effectiveOn,
        kind: row.kind,
        from: `${row.before.title} · ${row.before.grade}`,
        to: `${row.after.title} · ${row.after.grade}`,
        detail:
          row.before.department === row.after.department
            ? row.after.department
            : `${row.before.department} → ${row.after.department}`,
      }));
    },
  });
}
