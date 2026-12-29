import type { ScopedSession } from '@solarhr/core';
import {
  dayDetail,
  dutyRequestFacts,
  listHolidayWorkClaims,
  listRegularisations,
  type DutyRequestFacts,
} from '@solarhr/module-attendance';
import { balancesFor, listAdjustments, listLeaveRequests } from '@solarhr/module-leave';
import { listChangeRequests } from '@solarhr/module-org';
import { overtimeClassFacts, type OvertimeClassFacts } from '@solarhr/module-people';
import { overtimeApprovalFacts, type OvertimePayRule } from '@solarhr/module-period-close';
import { addDays, settle } from './context';

/*
 * What an approver needs to decide a request in the inbox, read from the owning module's own exported
 * read under the approver's session (so a delegate outside the module's scope gets nothing and the
 * screen says so). Only the kinds decided in the inbox have facts; every other kind is opened on its
 * module's screen. Nothing here carries pay or an identifier.
 */

export type RequestFacts =
  | {
      kind: 'leave_request';
      typeName: string;
      paid: boolean;
      from: string;
      to: string;
      startPortion: string;
      endPortion: string;
      milliDays: number;
      reason: string;
      /** What the person has available now, or null when the approver may not read balances. */
      availableMilli: number | null;
    }
  | {
      kind: 'leave_cancellation';
      typeName: string;
      from: string;
      to: string;
      cancelFrom: string;
      reason: string;
    }
  | { kind: 'leave_adjustment'; typeName: string; milliDays: number; reason: string }
  | {
      kind: 'attendance_regularisation';
      date: string;
      correction: string;
      /** Times of day in the organisation's zone (HH:MM). */
      requestedIn: string | null;
      requestedOut: string | null;
      recordedStatus: string | null;
      recordedIn: string | null;
      recordedOut: string | null;
      reason: string;
    }
  | {
      kind: 'attendance_holiday_work';
      date: string;
      dayKind: string;
      holidayLabel: string | null;
      workedMinutes: number;
      outcome: string;
    }
  | ({ kind: 'attendance_duty_request' } & DutyRequestFacts)
  | { kind: 'period_close_overtime'; countedMinutes: number; payRule: OvertimePayRule }
  | ({ kind: 'people_overtime_class' } & OvertimeClassFacts)
  | {
      kind: 'org_position_change';
      changeKind: string;
      label: string;
      effectiveFrom: string;
      reason: string | null;
    };

/** `ok`: the facts; `unavailable`: the module's read refused this approver; `none`: no read for this kind. */
export type FactsAnswer =
  { state: 'ok'; facts: RequestFacts } | { state: 'unavailable' } | { state: 'none' };

const timeOfDay = (at: Date | string | null | undefined, timeZone: string): string | null => {
  if (!at) return null;
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone }).format(
    new Date(at),
  );
};

/** Entity types that have facts: the same kinds the inbox decides itself. */
export const FACT_TYPES: readonly string[] = [
  'leave.request',
  'leave.cancellation',
  'leave.adjustment',
  'attendance.regularisation',
  'attendance.holiday_work',
  'attendance.duty_request',
  'people.overtime_class',
  'org.position_change',
];

export async function requestFacts(
  s: ScopedSession,
  request: { entityType: string; entityId: string },
  options: { today: string; timeZone: string },
): Promise<FactsAnswer> {
  if (!FACT_TYPES.includes(request.entityType)) return { state: 'none' };
  const found = await settle(() => factsOf(s, request, options));
  return found ? { state: 'ok', facts: found } : { state: 'unavailable' };
}

async function factsOf(
  s: ScopedSession,
  { entityType, entityId }: { entityType: string; entityId: string },
  { today, timeZone }: { today: string; timeZone: string },
): Promise<RequestFacts | null> {
  switch (entityType) {
    case 'leave.request': {
      const row = (await listLeaveRequests(s)).find((r) => r.id === entityId);
      if (!row) return null;
      const balances = await settle(() => balancesFor(s, { personId: row.personId, asOf: today }));
      return {
        kind: 'leave_request',
        typeName: row.typeName,
        paid: row.paid,
        from: row.fromDate,
        to: row.effectiveTo ?? row.toDate,
        startPortion: row.startPortion,
        endPortion: row.endPortion,
        milliDays: row.milliDays,
        reason: row.reason,
        availableMilli: balances?.find((b) => b.code === row.typeCode)?.availableMilli ?? null,
      };
    }
    case 'leave.cancellation': {
      const row = (await listLeaveRequests(s)).find((r) => r.pendingCancellation?.id === entityId);
      if (!row?.pendingCancellation) return null;
      return {
        kind: 'leave_cancellation',
        typeName: row.typeName,
        from: row.fromDate,
        to: row.effectiveTo ?? row.toDate,
        cancelFrom: row.pendingCancellation.cancelFrom,
        reason: row.reason,
      };
    }
    case 'leave.adjustment': {
      const row = (await listAdjustments(s)).find((r) => r.id === entityId);
      if (!row) return null;
      return {
        kind: 'leave_adjustment',
        typeName: row.typeName,
        milliDays: row.milliDays,
        reason: row.reason,
      };
    }
    case 'attendance.regularisation': {
      const row = (await listRegularisations(s)).find((r) => r.id === entityId);
      if (!row) return null;
      const day = await settle(() => dayDetail(s, { personId: row.personId, date: row.workDate }));
      return {
        kind: 'attendance_regularisation',
        date: row.workDate,
        correction: row.kind,
        requestedIn: timeOfDay(row.requestedIn, timeZone),
        requestedOut: timeOfDay(row.requestedOut, timeZone),
        recordedStatus: day?.record?.status ?? null,
        recordedIn: timeOfDay(day?.record?.firstInAt, timeZone),
        recordedOut: timeOfDay(day?.record?.lastOutAt, timeZone),
        reason: row.reason,
      };
    }
    case 'attendance.holiday_work': {
      const claims = await listHolidayWorkClaims(s, {
        from: addDays(today, -365),
        to: addDays(today, 30),
      });
      const row = claims.find((r) => r.id === entityId);
      if (!row) return null;
      return {
        kind: 'attendance_holiday_work',
        date: row.workDate,
        dayKind: row.dayKind,
        holidayLabel: row.holidayLabel,
        workedMinutes: row.workedMinutes,
        outcome: row.outcome,
      };
    }
    case 'attendance.duty_request': {
      const found = await dutyRequestFacts(s, entityId);
      return found ? { kind: 'attendance_duty_request', ...found } : null;
    }
    case 'period_close.overtime': {
      const found = await overtimeApprovalFacts(s, entityId);
      return found ? { kind: 'period_close_overtime', ...found } : null;
    }
    case 'people.overtime_class': {
      const found = await overtimeClassFacts(s, entityId);
      return found ? { kind: 'people_overtime_class', ...found } : null;
    }
    case 'org.position_change': {
      const row = (await listChangeRequests(s)).find((r) => r.id === entityId);
      if (!row) return null;
      return {
        kind: 'org_position_change',
        changeKind: row.kind,
        label: row.label,
        effectiveFrom: row.effectiveFrom,
        reason: row.reason,
      };
    }
    default:
      return null;
  }
}

/** One short line of fact for a row of the inbox (the kinds that can be approved together). */
export interface RowSummary {
  kind: 'leave_request' | 'leave_cancellation' | 'attendance_regularisation';
  typeName?: string;
  milliDays?: number;
  correction?: string;
  cancelFrom?: string;
  reason: string;
}

/** Summaries for the bulk-safe rows, two reads in all (never one per row). */
export async function rowSummaries(
  s: ScopedSession,
  rows: readonly { requestId: string; entityType: string; entityId: string }[],
): Promise<Map<string, RowSummary>> {
  const out = new Map<string, RowSummary>();
  const leave = rows.filter(
    (r) => r.entityType === 'leave.request' || r.entityType === 'leave.cancellation',
  );
  const regs = rows.filter((r) => r.entityType === 'attendance.regularisation');
  const leaveRows = leave.length ? await settle(() => listLeaveRequests(s)) : null;
  const regRows = regs.length ? await settle(() => listRegularisations(s)) : null;
  for (const r of leave) {
    if (r.entityType === 'leave.request') {
      const hit = leaveRows?.find((x) => x.id === r.entityId);
      if (hit) {
        out.set(r.requestId, {
          kind: 'leave_request',
          typeName: hit.typeName,
          milliDays: hit.milliDays,
          reason: hit.reason,
        });
      }
    } else {
      const hit = leaveRows?.find((x) => x.pendingCancellation?.id === r.entityId);
      if (hit?.pendingCancellation) {
        out.set(r.requestId, {
          kind: 'leave_cancellation',
          typeName: hit.typeName,
          cancelFrom: hit.pendingCancellation.cancelFrom,
          reason: hit.reason,
        });
      }
    }
  }
  for (const r of regs) {
    const hit = regRows?.find((x) => x.id === r.entityId);
    if (hit) {
      out.set(r.requestId, {
        kind: 'attendance_regularisation',
        correction: hit.kind,
        reason: hit.reason,
      });
    }
  }
  return out;
}
