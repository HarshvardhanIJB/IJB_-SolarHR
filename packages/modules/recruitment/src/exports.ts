import { and, eq, inArray } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  jobOpenings,
  openingStages,
  sourceTypes,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { exportRecords, type CellValue, type ImportSpec } from '@solarhr/core/excel';
import { recruitmentPermissions as p } from './permissions';
import { applicationsResource } from './resources';

/*
 * Applications to Excel through the kit of core (REC-10). Phone and e-mail are sensitive columns:
 * they are masked unless the exporter also holds the contact permission. The export is audited by
 * the kit. A selection (ids or one opening) narrows it; scope always applies.
 */

function exportSpec(selection: {
  applicationIds?: string[] | undefined;
  openingId?: string | undefined;
}): ImportSpec {
  return {
    key: 'recruitment.applications',
    version: 1,
    title: 'Applications',
    sheetName: 'Applications',
    permissions: {
      import: 'recruitment.application.export',
      export: p['recruitment.application.export'],
      reveal: p['recruitment.application.contact.read'],
    },
    columns: [
      { key: 'number', header: 'Application no.', type: 'text', example: 'APP/26-27/00001' },
      {
        key: 'fullName',
        header: 'Name',
        type: 'text',
        example: 'Demo Person',
        allowFormulaChars: false,
      },
      { key: 'phone', header: 'Phone', type: 'text', example: '+919000000000', sensitive: true },
      { key: 'email', header: 'Email', type: 'text', example: 'a@example.com', sensitive: true },
      { key: 'opening', header: 'Opening', type: 'text', example: 'Design Engineer' },
      { key: 'stage', header: 'Stage', type: 'text', example: 'Screening' },
      { key: 'source', header: 'Source', type: 'text', example: 'Career page' },
      { key: 'experience', header: 'Experience (years)', type: 'decimal', example: 4.5 },
      { key: 'location', header: 'Location', type: 'text', example: 'Pune' },
      { key: 'solar', header: 'Solar experience', type: 'boolean', example: true },
      { key: 'notice', header: 'Notice (days)', type: 'integer', example: 30 },
      { key: 'submitted', header: 'Applied on', type: 'date', example: '2026-11-01' },
    ],
    commit: async () => {
      throw new Error('This sheet is export only');
    },
    exportRows: async ({ s }) => {
      const scope = await s.where(applicationsResource, p['recruitment.application.read']);
      const rows = await s.tx
        .select({
          a: applications,
          title: jobOpenings.publicTitle,
          stage: openingStages.name,
          source: sourceTypes.name,
        })
        .from(applications)
        .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
        .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
        .innerJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
        .innerJoin(sourceTypes, eq(sourceTypes.id, applications.sourceTypeId))
        .where(
          and(
            scope,
            selection.openingId ? eq(applications.openingId, selection.openingId) : undefined,
            selection.applicationIds
              ? inArray(applications.id, selection.applicationIds)
              : undefined,
          ),
        )
        .orderBy(applications.number)
        .limit(5000);
      return rows.map(({ a, title, stage, source }): Record<string, CellValue> => ({
        number: a.number,
        fullName: a.fullName,
        phone: a.phone,
        email: a.email ?? undefined,
        opening: title,
        stage,
        source,
        experience: a.totalExperienceYears === null ? undefined : Number(a.totalExperienceYears),
        location: a.currentLocation ?? undefined,
        solar: a.solarExperience ?? undefined,
        notice: a.noticePeriodDays ?? undefined,
        submitted: a.submittedAt.toISOString().slice(0, 10),
      }));
    },
  };
}

export async function exportApplications(
  s: ScopedSession,
  selection: { applicationIds?: string[]; openingId?: string } = {},
) {
  return exportRecords(s, exportSpec(selection));
}
