import { businessDate } from '@solarhr/core';
import { candidates, departments, grades, legalEntities, locations, users } from '@solarhr/db';
import { and, desc, eq } from '@solarhr/db/orm';
import { registerDataset, type DataRow } from '@solarhr/module-reports/datasets';
import { applicationsOf, candidatesInScope } from './candidates/service';
import { recruitmentPermissions as p } from './permissions';
import { backfillPlacements } from './pipeline/internal';
import { requisitionsResource } from './resources';

/*
 * Hiring as report builder datasets (WP-61a), under the same scope as the requisition and candidate
 * lists. No pay range, offer amount, phone number or e-mail address is a column here.
 */

const words = (value: string) => {
  const spaced = value.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

registerDataset({
  id: 'requisitions',
  title: 'Requisitions',
  note: 'One row for each requisition to hire. The pay range is not included.',
  group: 'people',
  anyOf: [p['recruitment.requisition.read']],
  fields: [
    { key: 'number', label: 'Number', type: 'text' },
    { key: 'title', label: 'Job title', type: 'text' },
    { key: 'state', label: 'State', type: 'choice' },
    { key: 'reason', label: 'Reason', type: 'choice' },
    { key: 'department', label: 'Department', type: 'choice' },
    { key: 'grade', label: 'Grade', type: 'choice', initial: false },
    { key: 'entity', label: 'Legal entity', type: 'choice', initial: false },
    { key: 'location', label: 'Location', type: 'choice', initial: false },
    { key: 'raised', label: 'Raised on', type: 'date' },
    { key: 'joinBy', label: 'Join by', type: 'date' },
    { key: 'hiringManager', label: 'Hiring manager', type: 'text', initial: false },
    { key: 'recruiter', label: 'Recruiter', type: 'text', initial: false },
  ],
  load: async ({ s, timeZone, limit }) => {
    const found = await s.list(requisitionsResource, {
      orderBy: [desc(requisitionsResource.table.createdAt)],
      limit: limit + 1,
    });
    const orgId = s.actor.orgId;
    const byId = (rows: { id: string; label: string }[]) =>
      new Map(rows.map((r) => [r.id, r.label]));
    const departmentNames = byId(
      await s.tx
        .select({ id: departments.id, label: departments.name })
        .from(departments)
        .where(eq(departments.orgId, orgId)),
    );
    const locationNames = byId(
      await s.tx
        .select({ id: locations.id, label: locations.name })
        .from(locations)
        .where(eq(locations.orgId, orgId)),
    );
    const userNames = byId(
      await s.tx
        .select({ id: users.id, label: users.name })
        .from(users)
        .where(eq(users.orgId, orgId)),
    );
    const gradeCodes = byId(
      await s.tx
        .select({ id: grades.id, label: grades.code })
        .from(grades)
        .where(eq(grades.orgId, orgId)),
    );
    const entityCodes = byId(
      await s.tx
        .select({ id: legalEntities.id, label: legalEntities.code })
        .from(legalEntities)
        .where(eq(legalEntities.orgId, orgId)),
    );
    const of = (map: Map<string, string>, id: string | null) => (id ? (map.get(id) ?? null) : null);
    const rows: DataRow[] = found.slice(0, limit).map((r) => ({
      number: r.number,
      title: r.title,
      state: words(r.state),
      reason: words(r.reason),
      department: of(departmentNames, r.departmentId),
      grade: of(gradeCodes, r.gradeId),
      entity: of(entityCodes, r.legalEntityId),
      location: of(locationNames, r.locationId),
      raised: businessDate(timeZone, r.createdAt),
      joinBy: r.targetJoinDate,
      hiringManager: of(userNames, r.hiringManagerUserId),
      recruiter: of(userNames, r.recruiterUserId),
    }));
    return { rows, truncated: found.length > limit };
  },
});

registerDataset({
  id: 'candidates',
  title: 'Candidates',
  note: 'One row for each application of each candidate you may see. Contact details are not included.',
  group: 'people',
  anyOf: [p['recruitment.application.read']],
  fields: [
    { key: 'name', label: 'Candidate', type: 'text' },
    { key: 'application', label: 'Application', type: 'text', initial: false },
    { key: 'opening', label: 'Opening', type: 'choice' },
    { key: 'stage', label: 'Stage', type: 'choice' },
    { key: 'source', label: 'Source', type: 'choice' },
    { key: 'applied', label: 'Applied on', type: 'date' },
    { key: 'experience', label: 'Years of experience', type: 'decimal', initial: false },
    { key: 'location', label: 'Lives in', type: 'text', initial: false },
    { key: 'solar', label: 'Solar experience', type: 'choice', initial: false },
  ],
  load: async ({ s, timeZone, limit, check }) => {
    const orgId = s.actor.orgId;
    await backfillPlacements(s.tx, orgId);
    const people = await s.tx
      .select({
        id: candidates.id,
        name: candidates.fullName,
        location: candidates.location,
        experience: candidates.totalExperienceYears,
        solar: candidates.solarExperience,
      })
      .from(candidates)
      .where(
        and(
          eq(candidates.orgId, orgId),
          eq(candidates.status, 'active'),
          await candidatesInScope(s, p['recruitment.application.read']),
        ),
      )
      .orderBy(desc(candidates.lastActivityAt))
      .limit(limit + 1);
    check();
    const applications = await applicationsOf(
      s,
      people.slice(0, limit).map((c) => c.id),
    );
    const rows: DataRow[] = people.slice(0, limit).flatMap((person) =>
      (applications.get(person.id) ?? []).map((a) => ({
        name: person.name,
        application: a.number,
        opening: a.openingTitle,
        stage: a.stageName,
        source: a.sourceName,
        applied: businessDate(timeZone, new Date(a.submittedAt)),
        experience: person.experience === null ? null : Number(person.experience),
        location: person.location,
        solar: person.solar === null ? null : person.solar ? 'Yes' : 'No',
      })),
    );
    return { rows: rows.slice(0, limit), truncated: people.length > limit || rows.length > limit };
  },
});
