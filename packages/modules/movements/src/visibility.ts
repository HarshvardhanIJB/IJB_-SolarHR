import { grantsFor, hasPermission, type ScopedSession } from '@solarhr/core';
import { loadNodes, positionsResource } from '@solarhr/module-org';
import type { JobSnapshot } from '@solarhr/db';

/*
 * Which seats and people a viewer may be told about. A move names managers and teams; those names
 * go only to someone who may read that part of the organisation.
 */

export interface Visible {
  positions: ReadonlySet<string>;
  people: ReadonlySet<string>;
  /** Names of readable holders, and titles of readable seats (a vacant manager shows as one). */
  names: ReadonlySet<string>;
}

/** `null`: the viewer reads the whole organisation, nothing to hide. */
export async function visibleTo(s: ScopedSession, asOf: string): Promise<Visible | null> {
  if (grantsFor(s.actor, 'org.position.read').some((g) => g.scopeType === 'all')) return null;
  const nodes = hasPermission(s.actor, 'org.position.read')
    ? await loadNodes(
        s.tx,
        s.actor.orgId,
        asOf,
        await s.where(positionsResource, 'org.position.read'),
      )
    : [];
  return {
    positions: new Set(nodes.map((n) => n.positionId)),
    people: new Set(nodes.flatMap((n) => (n.holder ? [n.holder.personId] : []))),
    names: new Set(nodes.flatMap((n) => [n.title, ...(n.holder ? [n.holder.fullName] : [])])),
  };
}

export const redacted = (job: JobSnapshot, visible: Visible | null): JobSnapshot =>
  !visible || !job.manager || visible.names.has(job.manager) ? job : { ...job, manager: null };
