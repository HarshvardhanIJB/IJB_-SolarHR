import { NotFoundError, type ScopedSession } from '@solarhr/core';
import { writeExport, type CellValue, type ColumnDef, type ImportSpec } from '@solarhr/core/excel';
import type { Writable } from 'node:stream';
import { recruitmentPermissions as p } from '../permissions';
import { listOf, type ListRows } from './pure/report';
import { hiringReport, listRows, type AnalyticsFilter } from './service';

/*
 * A figure's list as a workbook, written row by row with core's Excel kit. The rows are all of the
 * ones the screen lists, from the same computation and scope. No phone number or e-mail address is
 * read for them, so there is none to export. The export is audited as the kit's own exports are.
 */

const KEY = 'recruitment.hiring_analytics';

/** The measure a list belongs to, for the file's name. */
const MEASURE_OF: Record<string, string> = {
  timeToFill: 'time-to-fill',
  timeToJoin: 'time-to-join',
  stage: 'conversion',
  hired: 'conversion',
  source: 'sources',
  acceptance: 'acceptance',
  cost: 'cost',
};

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
  did_not_join: 'Accepted, did not join',
  open: 'Awaiting answer',
};

function sheetOf(list: ListRows): { columns: ColumnDef[]; rows: Record<string, CellValue>[] } {
  if (list.type === 'requisitions') {
    return {
      columns: [
        column('number', 'Requisition no.', 'text', 'REQ/DEMO/0001'),
        column('title', 'Title', 'text', 'Design Engineer'),
        column('approved', 'Approved on', 'date', '2026-10-01'),
        column('ended', 'Accepted or joined on', 'date', '2026-11-01'),
        column('held', 'Days on hold', 'integer', 0),
        column('days', 'Days', 'integer', 31),
      ],
      rows: list.rows.map((r) => ({
        number: r.number,
        title: r.title,
        approved: r.approvedOn,
        ended: r.endedOn,
        held: r.heldDays,
        days: r.days,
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
      ],
      rows: list.rows.map((r) => ({
        number: r.number,
        title: r.title,
        filled: r.filledOn,
        cost: BigInt(r.costPaise),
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
      column('decided', 'Decided on', 'date', '2026-10-20'),
      column('joined', 'Joined on', 'date', '2026-11-01'),
      column('days', 'Days in stage', 'integer', 3),
    ],
    rows: list.rows.map((r) => ({
      number: r.number,
      name: r.name ?? undefined,
      requisition: r.requisition,
      source: r.source,
      received: r.receivedOn,
      stage: STAGE_NAMES[r.stage] ?? r.stage,
      offer: r.offer ? OUTCOME_NAMES[r.offer] : undefined,
      decided: r.decidedOn ?? undefined,
      joined: r.joinedOn ?? undefined,
      days: r.days ?? undefined,
    })),
  };
}

export interface HiringExport {
  fileName: string;
  rows: number;
  /** Writes the workbook. Needs no database: everything was read before. */
  write: (out: Writable) => Promise<void>;
}

/** Reads and audits an export inside the caller's session; the writing happens after it. */
export async function prepareHiringExport(
  s: ScopedSession,
  filter: AnalyticsFilter,
  pick: string,
): Promise<HiringExport> {
  const report = await hiringReport(s, filter);
  const list = listOf(report, pick);
  if (!list) throw new NotFoundError();
  const { columns, rows } = sheetOf(await listRows(s, report, list));
  const spec: ImportSpec = {
    key: KEY,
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
  await s.audit({
    action: 'excel.export',
    entityType: 'excel.import_spec',
    entityId: KEY,
    metadata: { rows: rows.length, pick, sensitiveColumnsRevealed: false },
  });
  const measure = MEASURE_OF[pick.split(':')[0]!] ?? 'list';
  return {
    fileName: `hiring-${measure}-${filter.from}-${filter.to}.xlsx`,
    rows: rows.length,
    write: async (out) => {
      await writeExport(spec, { s, now: new Date() }, out, { reveal: false });
    },
  };
}
