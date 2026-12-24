import { and, asc, eq } from '@solarhr/db/orm';
import { departments, grades, legalEntities, locations, people } from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import {
  peopleInScope,
  orgToday,
  ownPersonOrNull,
  requirePermission,
  requireOrgWide,
} from './context';
import { assignmentsOf, type AssignmentView } from './assignments';
import { myPlans, type MyPlan } from './courses';
import { seatOptions, type SeatOption } from './catalogue';
import { personRecord, type CertificationRecord, type SkillRecord } from './records';
import { listSessions, type SessionSummary } from './sessions';
import { learningPermissions as p } from './permissions';
import { addDays, addMonths } from './pure';

export interface MyLearning {
  personId: string | null;
  today: string;
  /** Open training first by due date, then what was finished. */
  assignments: AssignmentView[];
  skills: SkillRecord[];
  certifications: CertificationRecord[];
  /** Sessions in the next three months, and recent ones the person was booked on. */
  sessions: SessionSummary[];
  plans: MyPlan[];
}

export async function myLearning(s: ScopedSession): Promise<MyLearning> {
  requirePermission(s, p['learning.self.use']);
  const today = await orgToday(s);
  const own = await ownPersonOrNull(s);
  const sessions = (
    await listSessions(s, { from: addMonths(today, -2), to: addMonths(today, 3) })
  ).filter(
    (x) =>
      x.myBooking !== null ||
      x.iAmTrainer ||
      (x.status === 'scheduled' && x.date >= today && x.date <= addDays(today, 92)),
  );
  if (!own) {
    return {
      personId: null,
      today,
      assignments: [],
      skills: [],
      certifications: [],
      sessions,
      plans: [],
    };
  }
  const record = await personRecord(s, own.personId);
  const all = await assignmentsOf(s, [own.personId]);
  return {
    personId: own.personId,
    today,
    assignments: [
      ...all.filter((a) => a.state !== 'done'),
      ...all.filter((a) => a.state === 'done'),
    ],
    skills: record.skills,
    certifications: record.certifications,
    sessions,
    plans: await myPlans(s),
  };
}

export interface NamedOption {
  id: string;
  name: string;
}

const byName = (a: NamedOption, b: NamedOption) => a.name.localeCompare(b.name);

/** The people the viewer may give training to. */
export async function assignablePeople(s: ScopedSession): Promise<NamedOption[]> {
  requirePermission(s, p['learning.assignment.manage']);
  const reach = await peopleInScope(s, p['learning.assignment.manage']);
  const own = await ownPersonOrNull(s);
  return [...reach]
    .filter(([id]) => id !== own?.personId)
    .map(([id, name]) => ({ id, name }))
    .sort(byName);
}

/** Colleagues who can be named as a trainer. */
export async function trainerOptions(s: ScopedSession): Promise<NamedOption[]> {
  requireOrgWide(s, p['learning.session.manage']);
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.active, true)))
    .orderBy(asc(people.fullName));
  return rows;
}

export interface SetupOptions {
  grades: NamedOption[];
  departments: NamedOption[];
  locations: NamedOption[];
  legalEntities: NamedOption[];
  seats: SeatOption[];
}

/** What a rule, a plan or a requirement can name. */
export async function setupOptions(s: ScopedSession): Promise<SetupOptions> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const org = s.actor.orgId;
  const g = await s.tx
    .select({ id: grades.id, code: grades.code, label: grades.label, rank: grades.rank })
    .from(grades)
    .where(eq(grades.orgId, org))
    .orderBy(asc(grades.rank));
  const d = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, org));
  const l = await s.tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(eq(locations.orgId, org));
  const e = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, org));
  return {
    grades: g.map((x) => ({
      id: x.id,
      name: x.label === x.code ? x.code : `${x.code} ${x.label}`,
    })),
    departments: d.sort(byName),
    locations: l.sort(byName),
    legalEntities: e.sort(byName),
    seats: await seatOptions(s),
  };
}
