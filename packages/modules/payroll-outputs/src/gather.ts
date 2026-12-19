import { ConflictError, type ScopedSession } from '@solarhr/core';
import {
  getPersonSheet,
  getRun,
  listRunPeople,
  runPeopleLocked,
  runSummary,
  type LockedPerson,
  type PersonSheet,
  type RunSummary,
} from '@solarhr/module-payroll-run';
import { positionsAsOf, type PositionView } from '@solarhr/module-org';
import type { Dimensions, RegisterPerson, RunFigures, StoredLine } from './pure';

/*
 * Reads a locked run through the payroll run module's own read functions and turns it into the
 * register's people. Nothing is recomputed: lines, totals and days are what the run stored. Needs
 * `payroll.run.read` and `payroll.result.read`; the generation job reads under the system actor.
 */

export interface GatheredRun {
  summary: RunSummary;
  figures: RunFigures;
  people: RegisterPerson[];
  /** Sheets by person, for the payslip (tax summary words, issues). */
  sheets: Map<string, PersonSheet>;
  locked: Map<string, LockedPerson>;
  /** Positions held by each person on the last day of the period (title and the dimensions). */
  seats: Map<string, PositionView>;
  taxYearStart: string | null;
}

const big = (text: string) => BigInt(text);

export function figuresOf(summary: RunSummary): RunFigures {
  const t = summary.totals as Record<string, string>;
  return {
    gross: big(t['gross']!),
    deductions: big(t['deductions']!),
    net: big(t['net']!),
    employerContributions: big(t['employerContributions']!),
    employerCost: big(t['employerCost']!),
    heldNet: big(t['heldNet']!),
    releasedNet: big(t['releasedNet']!),
    payNet: big(t['payNet']!),
  };
}

/** Who held which seat in a period, by person. */
export async function seatsOf(
  s: ScopedSession,
  period: { periodFrom: string; periodTo: string },
): Promise<Map<string, PositionView>> {
  const out = new Map<string, PositionView>();
  // The seat on the last day of the period; people who left earlier are found on the first day.
  for (const asOf of [period.periodTo, period.periodFrom]) {
    for (const position of await positionsAsOf(s, { asOf }))
      if (position.holder && !out.has(position.holder.personId))
        out.set(position.holder.personId, position);
  }
  return out;
}

const dimsOf = (seat: PositionView | undefined, entityId: string): Dimensions => ({
  departmentId: seat?.departmentId ?? null,
  costCentreId: seat?.costCentreId ?? null,
  gradeId: seat?.gradeId ?? null,
  legalEntityId: seat?.legalEntityId ?? entityId,
  locationId: seat?.locationId ?? null,
});

export async function gatherRun(s: ScopedSession, runId: string): Promise<GatheredRun> {
  const summary = await runSummary(s, { runId });
  // One after the other: both read through the same transaction connection.
  const lockedList = await runPeopleLocked(s, { runId });
  const rows = await listRunPeople(s, { runId });
  const byPerson = new Map(rows.map((r) => [r.personId, r]));
  const seats = await seatsOf(s, summary);
  // WP-39: someone paid after they left holds no seat in the period: their seat on their last day.
  for (const exitDate of new Set(
    lockedList.filter((l) => l.exitDate && !seats.has(l.personId)).map((l) => l.exitDate!),
  ))
    for (const position of await positionsAsOf(s, { asOf: exitDate }))
      if (position.holder && !seats.has(position.holder.personId))
        seats.set(position.holder.personId, position);
  const sheets = new Map<string, PersonSheet>();
  const locked = new Map<string, LockedPerson>();
  const people: RegisterPerson[] = [];
  let taxYearStart: string | null = null;
  for (const l of lockedList) {
    locked.set(l.personId, l);
    const row = byPerson.get(l.personId);
    let lines: StoredLine[] = [];
    let time: RegisterPerson['time'] = null;
    if (l.mode !== 'release') {
      let sheet: PersonSheet;
      try {
        sheet = await getPersonSheet(s, { runId, personId: l.personId });
      } catch (error) {
        if (error instanceof ConflictError) continue; // no result: nothing to show for this person
        throw error;
      }
      sheets.set(l.personId, sheet);
      lines = sheet.sections.flatMap((section) =>
        section.lines.map((line) => ({
          code: line.code,
          section: line.section,
          effect: line.effect,
          label: line.label,
          amount: big(line.amount),
          forPeriod: line.forPeriod,
        })),
      );
      time = sheet.time
        ? {
            employedDays: sheet.time.employedDays,
            basisDays: sheet.time.basisDays,
            payableDays: sheet.time.payableDays,
            lopDays: sheet.time.lopDays,
          }
        : null;
    }
    const sheetJson = l.taxSheet as { taxYearStart?: string } | null;
    if (!taxYearStart && sheetJson?.taxYearStart) taxYearStart = sheetJson.taxYearStart;
    people.push({
      personId: l.personId,
      employmentId: l.employmentId,
      employeeCode: row?.employeeCode ?? null,
      name: row?.personName ?? '',
      state: l.state,
      mode: l.mode,
      dims: dimsOf(seats.get(l.personId), summary.legalEntityId),
      time,
      lines,
      totals: {
        gross: big(l.totals.gross),
        deductions: big(l.totals.deductions),
        net: big(l.totals.net),
        employerContributions: big(l.totals.employerContributions),
        employerCost: big(l.totals.employerCost),
      },
      payNet: big(l.payNet),
      ownNet: big(l.ownNet),
      heldNet: big(l.heldNet),
      releasedNet: big(l.releasedNet),
      releasedFromPeriod: l.releasedFrom?.periodFrom ?? null,
    });
  }
  return { summary, figures: figuresOf(summary), people, sheets, locked, seats, taxYearStart };
}

/** The run's header as the register shows it: who prepared, verified, approved and locked it, and when. */
export const runHeader = (s: ScopedSession, runId: string) => getRun(s, { runId });
