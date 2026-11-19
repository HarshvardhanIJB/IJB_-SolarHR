import type { Executor } from '@solarhr/db';
import type { Actor } from './actor';

/**
 * Resolves the "self" and "team" scopes. A subject id is whatever a table's subject column holds
 * (user id today; person or employment id once WP-12 exists). Return every id that applies — the
 * scope filter compares the subject column with the union, and uuids never collide.
 *
 * WP-12 (people / reporting lines) registers a real resolver at server start:
 *   registerSubjectResolver({ self: …, team: … });
 */
export interface SubjectResolver {
  /** Ids that represent the actor themself. */
  self(input: { db: Executor; actor: Actor }): Promise<readonly string[]>;
  /** Ids of everyone in the actor's team (direct and indirect reports), excluding the actor. */
  team(input: { db: Executor; actor: Actor }): Promise<readonly string[]>;
}

/** Safe default until reporting lines exist: self is the user id; team is empty (team = self only). */
export const defaultSubjectResolver: SubjectResolver = {
  self: async ({ actor }) => (actor.userId ? [actor.userId] : []),
  team: async () => [],
};

let current: SubjectResolver = defaultSubjectResolver;

export function registerSubjectResolver(resolver: SubjectResolver): void {
  current = resolver;
}

export function resetSubjectResolver(): void {
  current = defaultSubjectResolver;
}

export function getSubjectResolver(): SubjectResolver {
  return current;
}
