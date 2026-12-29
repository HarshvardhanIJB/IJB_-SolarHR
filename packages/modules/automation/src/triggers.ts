import { z } from 'zod';
import { searchRequests, ValidationError, type ScopedSession } from '@solarhr/core';
import { listDocuments, listDocumentTypes } from '@solarhr/core/documents';
import { openOrdinaryCases } from '@solarhr/module-helpdesk';
import { listJoiners, probationTracker } from '@solarhr/module-joining';
import { celebrations } from '@solarhr/module-people';
import { defineAutomationTrigger, type FindContext, type Occurrence } from './catalogue';
import type { PersonInfo } from './people-index';
import {
  addDays,
  CONDITION_FIELDS,
  DATE_FIELDS,
  daysFrom,
  latestSlot,
  LIMITS,
  localStamp,
  type VariableName,
} from './pure';

/*
 * The first triggers. Each finds what has happened through the owning module's own read, under the
 * rule author's session, and keeps only people the author's directory holds. Nothing is pushed by
 * other modules: the sweep looks every five minutes, and the run log stops a second firing.
 */

const DAY_MS = 86_400_000;
/** More than this from one read and the rule reports that it cannot see everything. */
const READ_LIMIT = 50_000;
const PAGE = 1000;

/** Every approval request of a kind and status, a page at a time: never a silently cut list. */
async function allRequests(
  s: ScopedSession,
  filter: { entityType: string; status: 'pending' | 'approved' },
) {
  const rows: Awaited<ReturnType<typeof searchRequests>> = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await searchRequests(s, { ...filter, limit: PAGE, offset });
    rows.push(...page);
    if (page.length < PAGE) return rows;
    if (rows.length >= READ_LIMIT) throw new ValidationError('errors.automation.tooMany');
  }
}

/** A joining or a dated firing missed longer ago than this (a worker that was down) stays missed. */
const CATCH_UP_DAYS = 7;

const days = z.number().int().min(0).max(LIMITS.days);
const byDays = z.strictObject({ days });
const byFewDays = z.strictObject({ days: z.number().int().min(0).max(14) });
const none = z.strictObject({});

const ALL_CONDITIONS = CONDITION_FIELDS;
const PERSON_VARS: VariableName[] = ['personName', 'jobTitle', 'department'];
const PROFILE_AUDIENCE = ['people.profile.read', 'people.profile.basic.read'];
// The basic profile is name, title, department, grade and work contact: it holds no dates.
const DATED_AUDIENCE = ['people.profile.read'];

const personVars = (p: PersonInfo): Partial<Record<VariableName, string>> => ({
  personName: p.name,
  jobTitle: p.title ?? '',
  department: p.department ?? '',
});

const later = (a: string, b: string) => (a > b ? a : b);

defineAutomationTrigger({
  key: 'person.joined',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: [...PERSON_VARS, 'date'],
  audience: ['people.celebrations.read', ...PROFILE_AUDIENCE],
  variableAudience: { date: ['people.celebrations.read', ...DATED_AUDIENCE] },
  keepsForDays: () => 30,
  reads: [],
  params: none,
  async find(_s, _params, context) {
    const from = later(context.since, addDays(context.today, -30));
    return context.people.all.flatMap((person): Occurrence[] => {
      const joined = person.dateOfJoining ?? person.startDate;
      if (person.status !== 'active' || !joined || joined < from || joined > context.today) {
        return [];
      }
      return [
        {
          key: `joined:${person.personId}:${joined}`,
          lastDay: addDays(joined, 30),
          person,
          record: null,
          vars: { ...personVars(person), date: joined },
        },
      ];
    });
  },
});

defineAutomationTrigger({
  key: 'person.probation_ending',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: [...PERSON_VARS, 'date', 'days'],
  audience: ['joining.probation.read'],
  keepsForDays: (params) => params.days,
  reads: [],
  params: byDays,
  async find(s, params, context) {
    const { items } = await probationTracker(s, { states: ['on_track', 'ending_soon', 'due'] });
    return items.flatMap((item): Occurrence[] => {
      const person = context.people.byId.get(item.personId);
      if (!person || item.daysLeft < 0 || item.daysLeft > params.days) return [];
      return [
        {
          key: `probation:${item.employmentId}:${item.endDate}`,
          lastDay: item.endDate,
          person,
          record: null,
          vars: { ...personVars(person), date: item.endDate, days: String(item.daysLeft) },
        },
      ];
    });
  },
});

defineAutomationTrigger({
  key: 'person.contract_ending',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: [...PERSON_VARS, 'date', 'days'],
  audience: DATED_AUDIENCE,
  keepsForDays: (params) => params.days,
  reads: [],
  params: byDays,
  async find(_s, params, context) {
    return context.people.all.flatMap((person): Occurrence[] => {
      const end = person.contractEndDate;
      if (person.status !== 'active' || !end) return [];
      const left = daysFrom(context.today, end);
      if (left < 0 || left > params.days) return [];
      return [
        {
          key: `contract:${person.employmentId}:${end}`,
          lastDay: end,
          person,
          record: null,
          vars: { ...personVars(person), date: end, days: String(left) },
        },
      ];
    });
  },
});

defineAutomationTrigger({
  key: 'person.document_expiring',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: [...PERSON_VARS, 'documentType', 'date', 'days'],
  audience: ['documents.document.read'],
  keepsForDays: (params) => params.days,
  reads: [],
  params: byDays,
  async find(s, params, context) {
    const types = new Map((await listDocumentTypes(s)).map((t) => [t.key, t]));
    // By expiry, in the read: the documents about to run out are usually the oldest ones.
    const rows = await listDocuments(s, {
      expiresFrom: context.today,
      expiresTo: addDays(context.today, params.days),
      limit: READ_LIMIT,
      complete: true,
    });
    return rows.flatMap(({ document, typeKey, typeName }): Occurrence[] => {
      if (!document.expiresOn) return [];
      const left = daysFrom(context.today, document.expiresOn);
      if (left < 0 || left > params.days) return [];
      const person =
        document.ownerEntityType === 'people.person'
          ? context.people.byId.get(document.ownerEntityId)
          : document.subjectUserId
            ? context.people.byUserId.get(document.subjectUserId)
            : undefined;
      if (!person || person.status === 'exited') return [];
      const type = types.get(typeKey);
      return [
        {
          key: `document:${document.id}:${document.expiresOn}`,
          lastDay: document.expiresOn,
          person,
          record: { type: 'document', id: document.id },
          vars: {
            ...personVars(person),
            documentType: typeName,
            date: document.expiresOn,
            days: String(left),
          },
          alsoNeeds: [
            ...(type?.sensitive ? ['documents.sensitive.read'] : []),
            ...(type?.readPermission ? [type.readPermission] : []),
          ],
        },
      ];
    });
  },
});

/** "12 January": a birthday is told as a day and a month, never with a year. */
const dayAndMonth = (month: number, day: number) =>
  `${day} ${new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2000, month - 1, 1)),
  )}`;

defineAutomationTrigger({
  key: 'person.birthday',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: ['personName', 'department', 'date', 'days'],
  audience: ['people.celebrations.read'],
  keepsForDays: (params) => params.days,
  reads: [],
  params: byFewDays,
  // The people module leaves out anyone who keeps their birthday off the list.
  async find(s, params, context) {
    const { birthdays } = await celebrations(s, { asOf: context.today });
    return birthdays.flatMap((row): Occurrence[] => {
      const person = context.people.byId.get(row.personId);
      if (!person || row.inDays > params.days) return [];
      const year = addDays(context.today, row.inDays).slice(0, 4);
      return [
        {
          key: `birthday:${row.personId}:${year}`,
          lastDay: addDays(context.today, row.inDays),
          person,
          record: null,
          vars: {
            personName: person.name,
            department: person.department ?? '',
            date: dayAndMonth(row.month, row.day),
            days: String(row.inDays),
          },
        },
      ];
    });
  },
});

defineAutomationTrigger({
  key: 'person.anniversary',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: ['personName', 'department', 'years', 'date', 'days'],
  audience: ['people.celebrations.read'],
  keepsForDays: (params) => params.days,
  reads: [],
  params: byFewDays,
  async find(s, params, context) {
    const { anniversaries } = await celebrations(s, { asOf: context.today });
    return anniversaries.flatMap((row): Occurrence[] => {
      const person = context.people.byId.get(row.personId);
      if (!person || row.inDays > params.days || row.years < 1) return [];
      return [
        {
          key: `anniversary:${row.personId}:${row.on}`,
          lastDay: addDays(context.today, row.inDays),
          person,
          record: null,
          vars: {
            personName: person.name,
            department: person.department ?? '',
            years: String(row.years),
            date: row.on,
            days: String(row.inDays),
          },
        },
      ];
    });
  },
});

defineAutomationTrigger({
  key: 'joiner.due',
  subject: 'person',
  // A joiner has a seat but no employment yet, so no employment type to filter by.
  conditionFields: ['legalEntityId', 'departmentId', 'locationId', 'gradeId'],
  variables: [...PERSON_VARS, 'date', 'days'],
  audience: ['joining.record.read'],
  // The joining module itself tells the manager of the seat: they are given joining tasks.
  lineManagerMayBeTold: true,
  keepsForDays: (params) => params.days,
  record: 'joining.record',
  reads: [],
  params: byDays,
  async find(s, params) {
    const { joiners } = await listJoiners(s, { status: ['preparing'] });
    // The joining module lists 500 at most, soonest first; a full list may have left some out.
    if (joiners.length >= 500) throw new ValidationError('errors.automation.tooMany');
    return joiners.flatMap((j): Occurrence[] => {
      if (j.daysToJoining < 0 || j.daysToJoining > params.days) return [];
      // Not in the directory until employed: the joining record is what the author may see.
      const person: PersonInfo = {
        personId: j.personId,
        userId: null,
        name: j.name,
        title: j.positionTitle,
        department: j.departmentName,
        employeeCode: null,
        workEmail: null,
        employmentId: null,
        positionId: j.positionId,
        status: 'joining',
        startDate: j.joiningDate,
        dateOfJoining: null,
        confirmationDate: null,
        contractEndDate: null,
        exitDate: null,
        grade: null,
        entity: null,
        location: j.locationName,
        legalEntityId: j.legalEntityId,
        departmentId: j.departmentId,
        locationId: j.locationId,
        gradeId: j.gradeId,
        employmentType: null,
      };
      return [
        {
          key: `joiner:${j.id}:${j.joiningDate}`,
          lastDay: j.joiningDate,
          person,
          record: { type: 'joining.record', id: j.id },
          vars: { ...personVars(person), date: j.joiningDate, days: String(j.daysToJoining) },
        },
      ];
    });
  },
});

/** Approval requests of these kinds that have waited longer than the days asked. */
async function waitingRequests(
  s: ScopedSession,
  entityTypes: readonly string[],
  prefix: string,
  limitDays: number,
  context: FindContext,
): Promise<Occurrence[]> {
  const out: Occurrence[] = [];
  for (const entityType of entityTypes) {
    const rows = await allRequests(s, { entityType, status: 'pending' });
    for (const row of rows) {
      const waited = context.now.getTime() - row.submittedAt.getTime();
      const person = row.subjectId ? context.people.byId.get(row.subjectId) : undefined;
      if (!person || waited <= limitDays * DAY_MS) continue;
      out.push({
        key: `${prefix}:${row.id}:${row.round}`,
        lastDay: null,
        person,
        record: { type: 'approval.request', id: row.id },
        vars: {
          personName: person.name,
          department: person.department ?? '',
          days: String(Math.floor(waited / DAY_MS)),
        },
      });
    }
  }
  return out;
}

defineAutomationTrigger({
  key: 'leave.waiting',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: ['personName', 'department', 'days'],
  audience: ['leave.request.read'],
  keepsForDays: () => null,
  reads: [],
  params: byDays,
  find: (s, params, context) =>
    waitingRequests(s, ['leave.request'], 'leave', params.days, context),
});

defineAutomationTrigger({
  key: 'claim.waiting',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: ['personName', 'department', 'days'],
  audience: ['expenses.claim.read'],
  keepsForDays: () => null,
  reads: [],
  params: byDays,
  find: (s, params, context) =>
    waitingRequests(
      s,
      ['expenses.claim', 'expenses.emergency_claim'],
      'claim',
      params.days,
      context,
    ),
});

defineAutomationTrigger({
  key: 'help.waiting',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: ['personName', 'department', 'days', 'reference'],
  audience: ['helpdesk.case.work'],
  record: 'helpdesk.case',
  keepsForDays: () => null,
  reads: [],
  params: byDays,
  async find(s, params, context) {
    const cases = await openOrdinaryCases(s);
    return cases.flatMap((row): Occurrence[] => {
      const waited = context.now.getTime() - row.openedAt.getTime();
      const person = context.people.byUserId.get(row.requesterUserId);
      if (!person || waited <= params.days * DAY_MS) return [];
      return [
        {
          key: `help:${row.id}`,
          lastDay: null,
          person,
          record: { type: 'helpdesk.case', id: row.id },
          vars: {
            personName: person.name,
            department: person.department ?? '',
            days: String(Math.floor(waited / DAY_MS)),
            reference: row.reference,
          },
        },
      ];
    });
  },
});

defineAutomationTrigger({
  key: 'exit.approved',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: [...PERSON_VARS, 'date'],
  audience: [
    'offboarding.case.read',
    'offboarding.resignation.review',
    'offboarding.clearance.it',
    'offboarding.clearance.admin',
    'offboarding.clearance.finance',
    'offboarding.clearance.hr',
  ],
  // The leaver is never told by a rule, and the kind of exit is never part of what is said.
  excludeSubject: true,
  keepsForDays: () => null,
  reads: [],
  params: none,
  async find(s, _params, context) {
    const out: Occurrence[] = [];
    for (const entityType of [
      'offboarding.resignation',
      'offboarding.termination',
      'offboarding.separation',
    ]) {
      const rows = await allRequests(s, { entityType, status: 'approved' });
      for (const row of rows) {
        const person = row.subjectId ? context.people.byId.get(row.subjectId) : undefined;
        if (!person || !row.decidedAt || row.decidedAt < context.sinceAt) continue;
        out.push({
          key: `exit:${row.id}`,
          lastDay: null,
          person,
          record: { type: 'approval.request', id: row.id },
          vars: { ...personVars(person), date: person.exitDate ?? '' },
        });
      }
    }
    return out;
  },
});

defineAutomationTrigger({
  key: 'person.date',
  subject: 'person',
  conditionFields: ALL_CONDITIONS,
  variables: [...PERSON_VARS, 'date'],
  audience: DATED_AUDIENCE,
  keepsForDays: () => CATCH_UP_DAYS,
  reads: [],
  params: z.strictObject({
    field: z.enum(DATE_FIELDS),
    /** Negative is before the date, positive after. */
    offsetDays: z.number().int().min(-LIMITS.days).max(LIMITS.days),
  }),
  async find(_s, params, context) {
    const from = later(context.since, addDays(context.today, -CATCH_UP_DAYS));
    return context.people.all.flatMap((person): Occurrence[] => {
      const value = person[params.field];
      if (person.status !== 'active' || !value) return [];
      const due = addDays(value, params.offsetDays);
      if (due < from || due > context.today) return [];
      return [
        {
          key: `date:${params.field}:${params.offsetDays}:${person.employmentId}:${value}`,
          lastDay: addDays(due, CATCH_UP_DAYS),
          person,
          record: null,
          vars: { ...personVars(person), date: value },
        },
      ];
    });
  },
});

defineAutomationTrigger({
  key: 'schedule',
  subject: 'none',
  conditionFields: [],
  variables: ['date'],
  audience: [],
  keepsForDays: () => null,
  reads: [],
  params: z.strictObject({
    every: z.enum(['day', 'week', 'month']),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    /** 1 is Monday. Used by `week`. */
    weekday: z.number().int().min(1).max(7).optional(),
    /** Used by `month`; 28 at most so every month has it. */
    dayOfMonth: z.number().int().min(1).max(28).optional(),
  }),
  async find(_s, params, context) {
    const slot = latestSlot(params, localStamp(context.now, context.timeZone));
    if (slot <= localStamp(context.sinceAt, context.timeZone)) return [];
    return [
      {
        key: `slot:${slot}`,
        lastDay: null,
        person: null,
        record: null,
        vars: { date: slot.slice(0, 10) },
      },
    ];
  },
});
