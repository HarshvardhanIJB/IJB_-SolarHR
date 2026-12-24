import { NotFoundError, type ScopedSession } from '@solarhr/core';
import {
  exportRecords,
  type CellValue,
  type ColumnDef,
  type ImportSpec,
} from '@solarhr/core/excel';
import { recruitmentPermissions as p } from '../permissions';
import type { HiringReport, ReportList } from './pure/report';
import { listOf } from './pure/report';
import { hiringReport, type AnalyticsFilter } from './service';

/*
 * A figure's list as a workbook (core's Excel kit, which audits the export). The rows are the ones
 * the screen lists, from the same computation and scope. There is no phone number or e-mail in a
 * report, so there is none to export.
 */

const column = (
  key: string,
  header: string,
  type: ColumnDef['type'],
  example: string | number,
): ColumnDef => ({ key, header, type, example });

const STAGE_NAMES: Record<string, string> = {
  new: 'New',
  screening: 'Screening',
  interview: 'Interview',
  offer: 'Offer',
  hired: 'Hired',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  on_hold: 'On hold',
};

const OUTCOME_NAMES: Record<string, string> = {
  accepted: 'Accepted',
  declined: 'Declined',
  lapsed: 'Lapsed',
  withdrawn: 'Withdrawn by us',
  open: 'Awaiting answer',
};

function sheetOf(
  report: HiringReport,
  list: ReportList,
): { columns: ColumnDef[]; rows: Record<string, CellValue>[] } {
  const requisition = (id: string) => report.requisitions[id]!;
  const application = (id: string) => report.applications[id]!;
  if (list.type === 'requisitions') {
    return {
      columns: [
        column('number', 'Requisition no.', 'text', 'REQ/DEMO/0001'),
        column('title', 'Title', 'text', 'Design Engineer'),
        column('department', 'Department', 'text', 'Engineering'),
        column('approved', 'Approved on', 'date', '2026-10-01'),
        column('ended', 'Accepted or joined on', 'date', '2026-11-01'),
        column('held', 'Days on hold', 'integer', 0),
        column('days', 'Days', 'integer', 31),
        column('application', 'Application no.', 'text', 'APP/26-27/00001'),
      ],
      rows: list.rows.map((r) => ({
        number: requisition(r.requisitionId).number,
        title: requisition(r.requisitionId).title,
        department: requisition(r.requisitionId).department,
        approved: r.approvedOn,
        ended: r.endedOn,
        held: r.heldDays,
        days: r.days,
        application: application(r.applicationId).number,
      })),
    };
  }
  if (list.type === 'costs') {
    return {
      columns: [
        column('number', 'Requisition no.', 'text', 'REQ/DEMO/0001'),
        column('title', 'Title', 'text', 'Design Engineer'),
        column('filled', 'Filled on', 'date', '2026-11-01'),
        column('cost', 'Cost', 'money', 1500),
        column('entries', 'Entries', 'integer', 1),
      ],
      rows: list.rows.map((r) => ({
        number: requisition(r.requisitionId).number,
        title: requisition(r.requisitionId).title,
        filled: r.filledOn,
        cost: BigInt(r.costPaise),
        entries: r.entries,
      })),
    };
  }
  return {
    columns: [
      column('number', 'Application no.', 'text', 'APP/26-27/00001'),
      column('name', 'Name', 'text', 'Demo Person'),
      column('requisition', 'Requisition no.', 'text', 'REQ/DEMO/0001'),
      column('source', 'Source', 'text', 'Career page'),
      column('received', 'Applied on', 'date', '2026-10-01'),
      column('stage', 'Stage now', 'text', 'Interview'),
      column('offer', 'Offer', 'text', 'Accepted'),
      column('joined', 'Joined on', 'date', '2026-11-01'),
      column('days', 'Days in stage', 'integer', 3),
    ],
    rows: list.rows.map(({ applicationId, days }) => {
      const a = application(applicationId);
      return {
        number: a.number,
        name: a.name ?? undefined,
        requisition: requisition(a.requisitionId).number,
        source: a.source,
        received: a.receivedOn,
        stage: STAGE_NAMES[a.stage] ?? a.stage,
        offer: a.offer ? OUTCOME_NAMES[a.offer] : undefined,
        joined: a.joinedOn ?? undefined,
        days: days ?? undefined,
      };
    }),
  };
}

export async function exportHiringList(s: ScopedSession, filter: AnalyticsFilter, pick: string) {
  const report = await hiringReport(s, filter);
  const list = listOf(report, pick);
  if (!list) throw new NotFoundError();
  const { columns, rows } = sheetOf(report, list);
  const spec: ImportSpec = {
    key: 'recruitment.hiring_analytics',
    version: 1,
    title: 'Hiring analytics',
    sheetName: 'Hiring analytics',
    permissions: {
      import: p['recruitment.analytics.read'],
      export: p['recruitment.analytics.read'],
    },
    columns,
    commit: async () => {
      throw new Error('This sheet is export only');
    },
    exportRows: async () => rows,
  };
  return exportRecords(s, spec);
}
