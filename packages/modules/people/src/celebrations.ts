import { and, eq, sql } from '@solarhr/db/orm';
import { people, personCelebrationPreferences } from '@solarhr/db';
import { AccessDeniedError, NotFoundError, type ScopedSession } from '@solarhr/core';
import { anniversaryWithin, birthdayWithin, daysBetween } from './celebrations-logic';
import { PERSON_AUDIT, peoplePermissions as p } from './permissions';
import { personCondition, today } from './scope';

/*
 * Birthdays, work anniversaries and new joiners (PPL-10), among the people the viewer's grant of
 * `people.celebrations.read` reaches. A birthday is a day and a month: no year and no age leave
 * this file. A person may keep their birthday off the list.
 */

/** How far ahead birthdays and anniversaries are listed, and how long someone is "new". */
export const UPCOMING_DAYS = 14;
export const NEW_JOINER_DAYS = 30;

interface Who {
  personId: string;
  name: string;
  title: string;
  department: string;
}

export interface Celebrations {
  today: string;
  birthdays: (Who & { month: number; day: number; inDays: number })[];
  anniversaries: (Who & { on: string; years: number; inDays: number })[];
  joiners: (Who & { joinedOn: string })[];
}

export async function celebrations(
  s: ScopedSession,
  options: { asOf?: string } = {},
): Promise<Celebrations> {
  const condition = await personCondition(s, p['people.celebrations.read']);
  const asOf = options.asOf ?? (await today(s.tx, s.actor.orgId));
  const rows = await s.tx.execute<{
    id: string;
    full_name: string;
    title: string;
    department: string;
    joined_on: string;
    date_of_birth: string | null;
    hide_birthday: boolean;
  }>(sql`
    select people.id, people.full_name, v.title, d.name as department,
           coalesce(ed.date_of_joining,
             (select min(h.start_date) from employments h where h.continued_by_employment_id = e.id),
             e.start_date)::text as joined_on,
           pd.date_of_birth::text as date_of_birth,
           coalesce(pref.hide_birthday, false) as hide_birthday
      from people
      join employments e on e.person_id = people.id and e.org_id = people.org_id
       and e.start_date <= ${asOf}::date and (e.end_date is null or e.end_date >= ${asOf}::date)
      join position_versions v on v.position_id = e.position_id and v.org_id = e.org_id
       and v.effective_from <= ${asOf}::date and (v.effective_to is null or v.effective_to >= ${asOf}::date)
      join departments d on d.id = v.department_id
      left join employment_details ed on ed.employment_id = e.id
      left join person_details pd on pd.person_id = people.id
      left join person_celebration_preferences pref on pref.person_id = people.id
     where ${condition} and people.active
     order by people.full_name`);
  const out: Celebrations = { today: asOf, birthdays: [], anniversaries: [], joiners: [] };
  for (const row of rows.rows) {
    const who: Who = {
      personId: row.id,
      name: row.full_name,
      title: row.title,
      department: row.department,
    };
    if (row.date_of_birth && !row.hide_birthday) {
      const birthday = birthdayWithin(row.date_of_birth, asOf, UPCOMING_DAYS);
      if (birthday) out.birthdays.push({ ...who, ...birthday });
    }
    const anniversary = anniversaryWithin(row.joined_on, asOf, UPCOMING_DAYS);
    if (anniversary) out.anniversaries.push({ ...who, ...anniversary });
    const since = daysBetween(row.joined_on, asOf);
    if (since >= 0 && since <= NEW_JOINER_DAYS)
      out.joiners.push({ ...who, joinedOn: row.joined_on });
  }
  out.birthdays.sort((a, b) => a.inDays - b.inDays);
  out.anniversaries.sort((a, b) => a.inDays - b.inDays);
  out.joiners.sort((a, b) => b.joinedOn.localeCompare(a.joinedOn));
  return out;
}

async function myPersonRow(s: ScopedSession) {
  if (!s.actor.userId || s.actor.userType !== 'staff') throw new AccessDeniedError();
  const [person] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  return person ?? null;
}

/** Whether the signed-in person keeps their birthday off the list; null without a person record. */
export async function myBirthdayPreference(s: ScopedSession): Promise<boolean | null> {
  const person = await myPersonRow(s);
  if (!person) return null;
  const [row] = await s.tx
    .select()
    .from(personCelebrationPreferences)
    .where(eq(personCelebrationPreferences.personId, person.id));
  return row?.hideBirthday ?? false;
}

export async function setMyBirthdayPreference(
  s: ScopedSession,
  hideBirthday: boolean,
): Promise<void> {
  const person = await myPersonRow(s);
  if (!person) throw new NotFoundError();
  await s.tx
    .insert(personCelebrationPreferences)
    .values({
      orgId: s.actor.orgId,
      personId: person.id,
      hideBirthday,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoUpdate({
      target: personCelebrationPreferences.personId,
      set: { hideBirthday, updatedBy: s.actor.userId, updatedAt: new Date() },
    });
  await s.audit({
    action: 'people.celebration_preference.set',
    entityType: PERSON_AUDIT,
    entityId: person.id,
    after: { hideBirthday },
  });
}
