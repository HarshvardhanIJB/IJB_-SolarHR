import type { Database } from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import { holidaysOfPerson } from '@solarhr/module-leave';
import { listMyAcknowledgements } from '@solarhr/module-joining';
import { headcountAsOf } from '@solarhr/module-org';
import { listDirectory } from '@solarhr/module-people';
import { listPublicOpenings } from '@solarhr/module-recruitment';
import { addDays, orgDay, ownPersonOrNull, settle } from './context';
import { canSearchPeople, visibleEntryIds } from './pure';

/*
 * The organisation space (ESS-03): who has joined and who joins soon, the holidays at the viewer's
 * place, the policies and what is still to acknowledge, the vacancies open to everyone, and
 * headcount for those allowed to see positions. Each part is the module's own read; the directory
 * answers at the access level the viewer holds, so a person sees colleagues only as far as their
 * permissions go. Announcements are a later package: the screen keeps a slot.
 */

export const JOINERS_AHEAD_DAYS = 60;

export interface OrgJoiner {
  personId: string;
  name: string;
  title: string | null;
  department: string | null;
  joiningDate: string;
  joined: boolean;
}

export interface OrgPolicy {
  id: string;
  title: string;
  description: string;
  status: 'requested' | 'ready' | 'signed';
  dueDate: string | null;
  overdue: boolean;
}

export interface OrgVacancy {
  slug: string;
  title: string;
  department: string;
  location: string;
}

export interface OrganisationData {
  today: string;
  /** Joined this calendar month, then those who join within the next 60 days. */
  joiners: OrgJoiner[];
  /** Null when the login has no person record, so there is no place to read holidays for. */
  holidays: { id: string; date: string; label: string; kind: string }[] | null;
  policies: OrgPolicy[] | null;
  vacancies: OrgVacancy[];
  headcount: { approved: number; filled: number; open: number; frozen: number } | null;
  /**
   * What the viewer may do with colleagues, decided on the grants the directory itself reads: search
   * (a grant that reads a person record, at any scope) and open the whole directory (the navigation's
   * rule for it). Without them the page offers neither, so nobody follows a link to a refusal.
   */
  people: { search: boolean; open: boolean };
}

export async function loadOrganisation(
  s: ScopedSession,
  options: { db: Database; now?: Date },
): Promise<OrganisationData> {
  const day = await orgDay(s, options.now);
  const monthStart = `${day.today.slice(0, 7)}-01`;
  const ahead = addDays(day.today, JOINERS_AHEAD_DAYS);
  const person = await ownPersonOrNull(s);
  const roster = await settle(() => listDirectory(s, { limit: 500 }));
  const holidays = person
    ? await settle(async () => {
        const year = Number(day.today.slice(0, 4));
        const a = await holidaysOfPerson(s, { personId: person.personId, year });
        const b = await holidaysOfPerson(s, { personId: person.personId, year: year + 1 });
        return [...a, ...b];
      })
    : null;
  const acks = await settle(() => listMyAcknowledgements(s));
  const openings = await settle(() => listPublicOpenings(options.db, s.actor.orgId));
  const headcount = await settle(() => headcountAsOf(s, { asOf: day.today }));
  const joiners: OrgJoiner[] = (roster ?? [])
    .filter((r) => r.dateOfJoining && r.dateOfJoining >= monthStart && r.dateOfJoining <= ahead)
    .map((r) => ({
      personId: r.personId,
      name: r.fullName,
      title: r.title,
      department: r.department,
      joiningDate: r.dateOfJoining!,
      joined: r.dateOfJoining! <= day.today,
    }))
    .sort((a, b) => a.joiningDate.localeCompare(b.joiningDate) || a.name.localeCompare(b.name));
  return {
    today: day.today,
    joiners,
    holidays: holidays
      ? holidays
          .filter((h) => h.date >= day.today)
          .sort((a, b) => a.date.localeCompare(b.date))
          .slice(0, 8)
          .map((h) => ({ id: h.id, date: h.date, label: h.label, kind: h.kind }))
      : null,
    policies: acks
      ? acks.policies.map((p) => ({
          id: p.id,
          title: p.policyTitle,
          description: p.policyDescription,
          status: p.status,
          dueDate: p.dueDate,
          overdue: p.overdue,
        }))
      : null,
    vacancies: (openings?.openings ?? []).slice(0, 8).map((o) => ({
      slug: o.slug,
      title: o.title,
      department: o.department,
      location: o.location,
    })),
    headcount: headcount ? summariseHeadcount(headcount) : null,
    people: peopleAccess(s),
  };
}

function peopleAccess(s: ScopedSession): OrganisationData['people'] {
  const grants = s.actor.grants.map((g) => ({ permission: g.permission, scopeType: g.scopeType }));
  return {
    search: canSearchPeople({ grants }),
    open: visibleEntryIds({ grants, hasReports: false, hasPerson: true }).includes('directory'),
  };
}

function summariseHeadcount(data: Awaited<ReturnType<typeof headcountAsOf>>) {
  const totals = data.plan.total;
  return {
    approved: totals.approved,
    filled: totals.filled,
    open: totals.open,
    frozen: totals.frozen,
  };
}
