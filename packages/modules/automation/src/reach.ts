import { and, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import { roleAssignments, rolePermissions, roles, users, type Executor } from '@solarhr/db';
import {
  approvalRequestsResource,
  getFieldCipher,
  getSubjectResolver,
  loadActor,
  permissionMatches,
  ScopedSession,
  type Actor,
} from '@solarhr/core';
import type { TriggerDef } from './catalogue';
import type { PeopleIndex, PersonInfo } from './people-index';
import { placeholdersIn, type VariableName } from './pure';
import { APPROVER_RESOLVER } from './permissions';

/*
 * Who may be told what. A rule reaches no further than its author (the people index it is given) and
 * tells a recipient nothing they could not see for themselves: they must hold one of the trigger's
 * permissions over the person it is about, checked with the same scope rules as any screen.
 */

export interface Audience {
  audience: readonly string[];
  alsoNeeds?: readonly string[] | undefined;
  /** One group for each variable used that asks more: the recipient holds one of each. */
  variableNeeds?: readonly (readonly string[])[] | undefined;
  excludeSubject?: boolean | undefined;
  /** The recipient is the person's line manager and the trigger lets them be told as such. */
  asLineManager?: boolean | undefined;
}

export type Told = 'yes' | 'recipient_inactive' | 'recipient_may_not_see' | 'subject_is_recipient';

export function createReach(s: ScopedSession) {
  const actors = new Map<string, Promise<Actor>>();
  const actorOf = (userId: string) => {
    let actor = actors.get(userId);
    if (!actor) {
      actor = loadActor(s.tx, { orgId: s.actor.orgId, userId });
      actors.set(userId, actor);
    }
    return actor;
  };

  // One session for each recipient, so that their team is looked up once.
  const sessions = new Map<string, ScopedSession>();
  const sessionOf = (userId: string, actor: Actor) => {
    let session = sessions.get(userId);
    if (!session) {
      session = new ScopedSession(s.tx, actor, getFieldCipher());
      sessions.set(userId, session);
    }
    return session;
  };

  return {
    actorOf,
    async told(userId: string, person: PersonInfo | null, rules: Audience): Promise<Told> {
      const actor = await actorOf(userId);
      if (!actor.active || actor.userType !== 'staff') return 'recipient_inactive';
      if (!person) return 'yes';
      if (rules.excludeSubject) {
        const self = await getSubjectResolver().self({ db: s.tx, actor });
        if (self.includes(person.personId)) return 'subject_is_recipient';
      }
      if (rules.asLineManager) return 'yes';
      const theirs = sessionOf(userId, actor);
      // The approval request's scope columns are exactly entity, department and person.
      const facts = {
        orgId: s.actor.orgId,
        legalEntityId: person.legalEntityId,
        departmentId: person.departmentId,
        subjectId: person.personId,
      };
      const holds = (permission: string) =>
        theirs.allows(approvalRequestsResource, permission, facts);
      const holdsOne = async (permissions: readonly string[]) => {
        for (const permission of permissions) if (await holds(permission)) return true;
        return false;
      };
      for (const group of [rules.audience, ...(rules.variableNeeds ?? [])]) {
        if (!(await holdsOne(group))) return 'recipient_may_not_see';
      }
      for (const permission of rules.alsoNeeds ?? []) {
        if (!(await holds(permission))) return 'recipient_may_not_see';
      }
      return 'yes';
    },
  };
}
export type Reach = ReturnType<typeof createReach>;

const inForce = (on: string) =>
  and(
    lte(roleAssignments.effectiveFrom, on),
    or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, on)),
  );

/** Active staff logins holding the role on `on`. */
export async function usersOfRole(
  ex: Executor,
  orgId: string,
  roleKey: string,
  on: string,
): Promise<string[]> {
  const rows = await ex
    .selectDistinct({ id: users.id })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roles.key, roleKey),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
        inForce(on),
      ),
    );
  return rows.map((r) => r.id);
}

const APPROVE_GRANTS = [
  '*',
  'automation.*',
  'automation.rule.*',
  'automation.rule.approve',
] as const;

/**
 * Everybody who may approve a rule: an active staff login holding the permission for the whole
 * company (a rule can reach the whole company, so a narrower grant is not enough).
 */
export async function ruleApprovers(ex: Executor, orgId: string, on: string): Promise<string[]> {
  const rows = await ex
    .selectDistinct({ id: users.id })
    .from(roleAssignments)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roleAssignments.scopeType, 'all'),
        isNull(rolePermissions.scopeLimit),
        inArray(rolePermissions.permission, [...APPROVE_GRANTS]),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
        inForce(on),
      ),
    );
  return rows.map((r) => r.id);
}

/*
 * Asked when a rule is saved: a recipient who could never be told is refused then, in words,
 * instead of being skipped at every run.
 */

/** Some role grants one of the permissions for a manager's own team: line managers can see it. */
export async function managersCanSee(
  ex: Executor,
  orgId: string,
  audience: readonly string[],
): Promise<boolean> {
  const rows = await ex
    .select({ permission: rolePermissions.permission })
    .from(rolePermissions)
    .where(and(eq(rolePermissions.orgId, orgId), eq(rolePermissions.scopeLimit, 'team')));
  return rows.some((row) => audience.some((p) => permissionMatches(row.permission, p)));
}

/** The role reaches somebody other than its holder with one of the permissions. */
export async function roleCanSee(
  ex: Executor,
  orgId: string,
  roleKey: string,
  audience: readonly string[],
): Promise<boolean> {
  const rows = await ex
    .select({ permission: rolePermissions.permission, limit: rolePermissions.scopeLimit })
    .from(rolePermissions)
    .innerJoin(roles, eq(roles.id, rolePermissions.roleId))
    .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
  return rows.some(
    (row) => row.limit !== 'self' && audience.some((p) => permissionMatches(row.permission, p)),
  );
}

export { APPROVER_RESOLVER };

/** What the words of one action ask of a recipient, beyond the trigger's audience. */
export function variableNeeds(
  trigger: Pick<TriggerDef<unknown>, 'variableAudience'>,
  texts: readonly string[],
): (readonly string[])[] {
  const used = new Set(texts.flatMap(placeholdersIn));
  return [...used].flatMap((name) => {
    const needs = trigger.variableAudience?.[name as VariableName];
    return needs ? [needs] : [];
  });
}

/**
 * Whether a viewer may be shown who a firing was about: the same test as telling them, so that a
 * reader of rules learns no more from the history than a notification would have told them.
 */
export async function mayName(
  reach: Reach,
  viewerId: string,
  trigger: TriggerDef<unknown>,
  about: {
    person: PersonInfo;
    people: PeopleIndex;
    /** What this firing asks beyond the trigger (a sensitive document). */
    alsoNeeds?: readonly string[] | undefined;
  },
): Promise<boolean> {
  const told = await reach.told(viewerId, about.person, {
    audience: trigger.audience,
    alsoNeeds: about.alsoNeeds,
    excludeSubject: trigger.excludeSubject,
    asLineManager:
      trigger.lineManagerMayBeTold && about.people.managerUserId(about.person) === viewerId,
  });
  return told === 'yes';
}
