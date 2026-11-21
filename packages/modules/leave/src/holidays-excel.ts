import { and, asc, eq } from '@solarhr/db/orm';
import {
  leaveHolidayCalendarVersions,
  leaveHolidayCalendars,
  leaveHolidays,
  legalEntities,
  locations,
} from '@solarhr/db';
import {
  defineImportSpec,
  type CellValue,
  type ParsedRow,
  type RowIssue,
} from '@solarhr/core/excel';
import { calendarVersionsResource, calendarsResource } from './resources';
import { leavePermissions as p } from './permissions';
import { trustedSession } from './person';
import { createCalendar, saveHolidays, startCalendarChange } from './holidays';
import type { HOLIDAY_SCOPES } from './constants';
import { isDate } from './pure';

/*
 * Holiday calendars from a workbook (LVE-01), through the Excel kit. Each row is one holiday and
 * names its calendar by year and by where it applies, so one file can carry the whole company's
 * calendars. The import only ever fills drafts: the calendars that result still go through approval
 * before anyone sees them as published.
 */

export interface HolidayImportSummary {
  calendars: number;
  created: number;
  holidays: number;
}

const APPLIES = ['All', 'Legal entity', 'State', 'Location'] as const;
const scopeOf = (value: CellValue): (typeof HOLIDAY_SCOPES)[number] => {
  const text = String(value ?? 'All')
    .trim()
    .toLowerCase();
  return text === 'legal entity'
    ? 'legal_entity'
    : text === 'state'
      ? 'state'
      : text === 'location'
        ? 'location'
        : 'all';
};
const kindOf = (value: CellValue): 'fixed' | 'optional' =>
  String(value ?? '')
    .trim()
    .toLowerCase() === 'optional'
    ? 'optional'
    : 'fixed';
const codeOf = (value: CellValue): string =>
  String(value ?? '')
    .trim()
    .toUpperCase();

export const holidayImportSpec = defineImportSpec<HolidayImportSummary>({
  key: 'leave.holidays',
  version: 1,
  title: 'Holiday calendars',
  permissions: { import: p['leave.holiday.manage'], export: p['leave.holiday.read'] },
  columns: [
    {
      key: 'year',
      header: 'Year',
      type: 'integer',
      required: true,
      note: 'Calendar year the holiday belongs to.',
      example: 2027,
    },
    {
      key: 'appliesTo',
      header: 'Applies to',
      type: 'choice',
      allowed: APPLIES,
      note: 'Everyone (All), a legal entity, a state or a location. Empty means All.',
      example: 'All',
    },
    {
      key: 'code',
      header: 'Code',
      type: 'text',
      note: 'The entity code, the two-letter state code or the location code. Leave empty for All.',
      example: '',
      maxLength: 20,
    },
    {
      key: 'date',
      header: 'Date',
      type: 'date',
      required: true,
      note: 'The day of the holiday.',
      example: '2027-01-26',
      validate: (value, row) =>
        typeof value === 'string' && isDate(value) && Number(value.slice(0, 4)) !== Number(row.year)
          ? 'The date is not in the year of this row.'
          : undefined,
    },
    {
      key: 'name',
      header: 'Holiday',
      type: 'text',
      required: true,
      note: 'Name shown on calendars.',
      example: 'Example holiday',
      maxLength: 80,
    },
    {
      key: 'type',
      header: 'Type',
      type: 'choice',
      allowed: ['Fixed', 'Optional'],
      note: 'Fixed holidays are days off for everyone; optional ones are chosen by each person, up to the policy quota. Empty means Fixed.',
      example: 'Fixed',
    },
  ],

  async fileRules(rows, { s }): Promise<RowIssue[]> {
    const issues: RowIssue[] = [];
    const t = trustedSession(s);
    const error = (row: ParsedRow, column: string, message: string) =>
      issues.push({
        severity: 'error',
        row: row.rowNumber,
        column,
        code: 'excel.row.custom',
        message,
      });
    const [entities, places, existing, versions] = await Promise.all([
      t.tx
        .select({ id: legalEntities.id, code: legalEntities.code })
        .from(legalEntities)
        .where(eq(legalEntities.orgId, s.actor.orgId)),
      t.tx
        .select({ id: locations.id, code: locations.code })
        .from(locations)
        .where(eq(locations.orgId, s.actor.orgId)),
      t.tx
        .select()
        .from(leaveHolidayCalendars)
        .where(eq(leaveHolidayCalendars.orgId, s.actor.orgId)),
      t.tx
        .select()
        .from(leaveHolidayCalendarVersions)
        .where(eq(leaveHolidayCalendarVersions.orgId, s.actor.orgId)),
    ]);
    const entityCodes = new Set(entities.map((e) => e.code.toUpperCase()));
    const locationCodes = new Set(places.map((l) => l.code.toUpperCase()));
    const seen = new Map<string, number>();
    for (const row of rows) {
      const scope = scopeOf(row.values.appliesTo);
      const code = codeOf(row.values.code);
      if (scope === 'all' && code) error(row, 'code', 'Leave the code empty for All.');
      if (scope !== 'all' && !code) error(row, 'code', 'A code is needed here.');
      if (scope === 'legal_entity' && code && !entityCodes.has(code))
        error(row, 'code', `No legal entity has the code ${code}.`);
      if (scope === 'location' && code && !locationCodes.has(code))
        error(row, 'code', `No location has the code ${code}.`);
      if (scope === 'state' && code && !/^[A-Z]{2}$/.test(code))
        error(row, 'code', 'Use the two-letter state code.');
      const dateKey = `${row.values.year}|${scope}|${code}|${row.values.date}`;
      const first = seen.get(dateKey);
      if (first !== undefined) error(row, 'date', `This date is already used in row ${first}.`);
      else seen.set(dateKey, row.rowNumber);
      // A calendar whose version waits for approval cannot be replaced.
      const ref =
        scope === 'all'
          ? null
          : scope === 'state'
            ? code
            : ((scope === 'legal_entity' ? entities : places).find(
                (x) => x.code.toUpperCase() === code,
              )?.id ?? null);
      const calendar = existing.find(
        (c) =>
          c.year === Number(row.values.year) &&
          c.scopeType === scope &&
          (c.scopeRef ?? null) === ref,
      );
      if (calendar) {
        const pending = versions.find(
          (v) => v.calendarId === calendar.id && v.status === 'pending',
        );
        if (pending)
          error(row, 'year', 'This calendar already has a version waiting for approval.');
      }
    }
    return issues;
  },

  async commit({ s }, rows): Promise<HolidayImportSummary> {
    const t = trustedSession(s);
    const [entities, places] = await Promise.all([
      t.tx
        .select({ id: legalEntities.id, code: legalEntities.code })
        .from(legalEntities)
        .where(eq(legalEntities.orgId, s.actor.orgId)),
      t.tx
        .select({ id: locations.id, code: locations.code })
        .from(locations)
        .where(eq(locations.orgId, s.actor.orgId)),
    ]);
    const groups = new Map<
      string,
      {
        year: number;
        scope: (typeof HOLIDAY_SCOPES)[number];
        ref: string | null;
        rows: ParsedRow[];
      }
    >();
    for (const row of rows) {
      const scope = scopeOf(row.values.appliesTo);
      const code = codeOf(row.values.code);
      const ref =
        scope === 'all'
          ? null
          : scope === 'state'
            ? code
            : ((scope === 'legal_entity' ? entities : places).find(
                (x) => x.code.toUpperCase() === code,
              )?.id ?? null);
      const year = Number(row.values.year);
      const key = `${year}|${scope}|${ref ?? ''}`;
      const group = groups.get(key) ?? { year, scope, ref, rows: [] };
      group.rows.push(row);
      groups.set(key, group);
    }
    const summary: HolidayImportSummary = { calendars: 0, created: 0, holidays: 0 };
    for (const group of groups.values()) {
      let [calendar] = await s.list(calendarsResource, {
        where: and(
          eq(leaveHolidayCalendars.year, group.year),
          eq(leaveHolidayCalendars.scopeType, group.scope),
          group.ref === null ? undefined : eq(leaveHolidayCalendars.scopeRef, group.ref),
        ),
      });
      if (!calendar) {
        const made = await createCalendar(s, {
          year: group.year,
          name: group.scope === 'all' ? `Company holidays ${group.year}` : `Holidays ${group.year}`,
          scopeType: group.scope,
          scopeRef: group.ref,
        });
        calendar = made;
        summary.created += 1;
      }
      let [version] = await s.list(calendarVersionsResource, {
        where: and(
          eq(leaveHolidayCalendarVersions.calendarId, calendar.id),
          eq(leaveHolidayCalendarVersions.status, 'draft'),
        ),
      });
      if (!version) {
        version = await startCalendarChange(s, calendar.id);
      }
      await saveHolidays(s, {
        versionId: version.id,
        holidays: group.rows.map((row) => ({
          date: String(row.values.date),
          label: String(row.values.name).trim(),
          kind: kindOf(row.values.type),
        })),
      });
      summary.calendars += 1;
      summary.holidays += group.rows.length;
    }
    return summary;
  },

  async exportRows({ s }) {
    const t = trustedSession(s);
    const [entities, places] = await Promise.all([
      t.tx
        .select({ id: legalEntities.id, code: legalEntities.code })
        .from(legalEntities)
        .where(eq(legalEntities.orgId, s.actor.orgId)),
      t.tx
        .select({ id: locations.id, code: locations.code })
        .from(locations)
        .where(eq(locations.orgId, s.actor.orgId)),
    ]);
    const rows = await t.tx
      .select({
        year: leaveHolidayCalendars.year,
        scopeType: leaveHolidayCalendars.scopeType,
        scopeRef: leaveHolidayCalendars.scopeRef,
        date: leaveHolidays.date,
        label: leaveHolidays.label,
        kind: leaveHolidays.kind,
      })
      .from(leaveHolidays)
      .innerJoin(
        leaveHolidayCalendarVersions,
        eq(leaveHolidayCalendarVersions.id, leaveHolidays.versionId),
      )
      .innerJoin(
        leaveHolidayCalendars,
        eq(leaveHolidayCalendars.id, leaveHolidayCalendarVersions.calendarId),
      )
      .where(
        and(
          eq(leaveHolidays.orgId, s.actor.orgId),
          eq(leaveHolidayCalendarVersions.status, 'published'),
        ),
      )
      .orderBy(asc(leaveHolidayCalendars.year), asc(leaveHolidays.date));
    const codeOfRef = (scope: string, ref: string | null) =>
      scope === 'state'
        ? (ref ?? '')
        : ((scope === 'legal_entity' ? entities : places).find((x) => x.id === ref)?.code ?? '');
    return rows.map((r) => ({
      year: r.year,
      appliesTo:
        r.scopeType === 'all'
          ? 'All'
          : r.scopeType === 'legal_entity'
            ? 'Legal entity'
            : r.scopeType === 'state'
              ? 'State'
              : 'Location',
      code: codeOfRef(r.scopeType, r.scopeRef),
      date: r.date,
      name: r.label,
      type: r.kind === 'optional' ? 'Optional' : 'Fixed',
    }));
  },
});
