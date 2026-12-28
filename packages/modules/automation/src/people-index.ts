import { grantsFor, type ScopedSession } from '@solarhr/core';
import { indexNodes, loadNodes, managerOfNode } from '@solarhr/module-org';
import { listDirectory, peoplePermissions } from '@solarhr/module-people';
import type { PersonFacts } from './pure';

/*
 * The people a session may see, read once from the directory (the people module's own scope rules)
 * with the reporting seats (org). A rule can only ever be about somebody in this list, which is the
 * list of its author.
 */

export interface PersonInfo extends PersonFacts {
  personId: string;
  userId: string | null;
  name: string;
  title: string | null;
  department: string | null;
  employeeCode: string | null;
  workEmail: string | null;
  employmentId: string | null;
  positionId: string | null;
  status: 'active' | 'joining' | 'exited' | 'no_employment';
  startDate: string | null;
  dateOfJoining: string | null;
  confirmationDate: string | null;
  contractEndDate: string | null;
  exitDate: string | null;
  grade: string | null;
  entity: string | null;
  location: string | null;
}

export interface PeopleIndex {
  all: PersonInfo[];
  byId: ReadonlyMap<string, PersonInfo>;
  byUserId: ReadonlyMap<string, PersonInfo>;
  /** The login of the nearest filled seat above the person's seat that has one. */
  managerUserId(person: Pick<PersonInfo, 'positionId'>): string | null;
  /** The session sees every person of the organisation. */
  wholeCompany: boolean;
}

export async function loadPeople(s: ScopedSession, today: string): Promise<PeopleIndex> {
  const rows = await listDirectory(s, { limit: 100_000 });
  const nodes = await loadNodes(s.tx, s.actor.orgId, today);
  const seats = indexNodes(nodes);
  const logins = new Map<string, string>();
  for (const node of nodes) {
    if (node.holder?.userId) logins.set(node.holder.personId, node.holder.userId);
  }
  const all: PersonInfo[] = rows.map((row) => ({
    personId: row.personId,
    userId: logins.get(row.personId) ?? null,
    name: row.fullName,
    title: row.title,
    department: row.department,
    employeeCode: row.employeeCode,
    workEmail: row.workEmail,
    employmentId: row.employmentId,
    positionId: row.positionId,
    status: row.status,
    startDate: row.startDate,
    dateOfJoining: row.dateOfJoining,
    confirmationDate: row.confirmationDate,
    contractEndDate: row.contractEndDate,
    exitDate: row.exitDate,
    grade: row.grade,
    entity: row.entity,
    location: row.location,
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    locationId: row.locationId,
    gradeId: row.gradeId,
    employmentType: row.employmentType,
  }));
  const byId = new Map(all.map((p) => [p.personId, p]));
  const byUserId = new Map(all.flatMap((p) => (p.userId ? [[p.userId, p] as const] : [])));
  const wholeCompany = [
    peoplePermissions['people.profile.read'],
    peoplePermissions['people.profile.basic.read'],
  ].some((permission) => grantsFor(s.actor, permission).some((g) => g.scopeType === 'all'));

  return {
    all,
    byId,
    byUserId,
    wholeCompany,
    managerUserId(person) {
      // By the seat, so that a joiner who is not in the directory yet has a manager too.
      let positionId = person.positionId;
      const seen = new Set<string>();
      while (positionId && !seen.has(positionId)) {
        seen.add(positionId);
        const { manager } = managerOfNode(seats, positionId);
        if (!manager) return null;
        if (manager.holder?.userId) return manager.holder.userId;
        positionId = manager.positionId;
      }
      return null;
    },
  };
}
