import { and, eq, inArray } from '@solarhr/db/orm';
import { personDetails } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { dailyRecords } from '@solarhr/module-attendance';
import { ledgerLines, listLeaveTypes } from '@solarhr/module-leave';
import {
  listBankAccounts,
  listIdentifiers,
  revealBankAccount,
  revealIdentifier,
} from '@solarhr/module-people';
import type { FullIdentifier, FullValues, LeaveFigures } from './pure';

/*
 * What a company's layout may print that the run does not hold: attendance days, weekly offs, the
 * month's leave balances and, where an approved layout says so, identifiers in full. Read by the
 * jobs that draw documents, under the system actor; a document keeps what was read when it was made.
 */

export interface PeriodFacts {
  gender: string | null;
  presentMilli: number | null;
  weeklyOffs: number | null;
  leave: LeaveFigures[];
}

const PRESENT: Record<string, number> = {
  present: 1000,
  work_from_home: 1000,
  on_duty: 1000,
  half_day: 500,
};

/** A period's figures for one leave type, from its ledger lines. Cancelled leave is given back. */
export function leaveFigures(
  code: string,
  lines: readonly { kind: string; milliDays: number; effectiveOn: string; released: boolean }[],
  from: string,
  to: string,
): LeaveFigures {
  const out: LeaveFigures = { code, opening: 0, credited: 0, consumed: 0, closing: 0 };
  for (const l of lines) {
    if (l.effectiveOn > to) continue;
    out.closing += l.milliDays;
    // An opening balance brought in during the month was there at its start.
    if (l.effectiveOn < from || l.kind === 'opening') out.opening += l.milliDays;
    else if (l.kind === 'debit' || l.released) out.consumed -= l.milliDays;
    else out.credited += l.milliDays;
  }
  return out;
}

/** The facts of each person for a month. Needs the reads the system actor has. */
export async function periodFacts(
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string },
): Promise<Map<string, PeriodFacts>> {
  const ids = [...new Set(input.personIds)];
  const out = new Map<string, PeriodFacts>();
  if (ids.length === 0) return out;
  const records = await dailyRecords(s, { personIds: ids, from: input.from, to: input.to });
  const genders = new Map(
    (
      await s.tx
        .select({ personId: personDetails.personId, gender: personDetails.gender })
        .from(personDetails)
        .where(and(eq(personDetails.orgId, s.actor.orgId), inArray(personDetails.personId, ids)))
    ).map((r) => [r.personId, r.gender]),
  );
  const types = await listLeaveTypes(s, { asOf: input.to, includeInactive: true });
  const codes = new Map(types.map((t) => [t.id, t.code]));
  for (const personId of ids) {
    const days = records.filter((r) => r.personId === personId);
    const ledger = await ledgerLines(s, personId);
    const byType = new Map<string, Parameters<typeof leaveFigures>[1][number][]>();
    for (const { row, line } of ledger) {
      const code = codes.get(row.leaveTypeId);
      if (!code) continue;
      byType.set(code, [
        ...(byType.get(code) ?? []),
        {
          kind: line.kind,
          milliDays: line.milliDays,
          effectiveOn: line.effectiveOn,
          released: row.sourceType === 'request_release',
        },
      ]);
    }
    out.set(personId, {
      gender: genders.get(personId) ?? null,
      presentMilli: days.length ? days.reduce((sum, d) => sum + (PRESENT[d.status] ?? 0), 0) : null,
      weeklyOffs: days.length ? days.filter((d) => d.dayType === 'weekly_off').length : null,
      leave: types.flatMap((t) => {
        const lines = byType.get(t.code);
        return lines ? [leaveFigures(t.code, lines, input.from, input.to)] : [];
      }),
    });
  }
  return out;
}

/**
 * The identifiers an approved layout prints in full, for one person's own document. Each is a
 * reveal with a reason, audited by the people module; what the person has not got is left out.
 * Never Aadhaar.
 */
export async function fullValuesFor(
  s: ScopedSession,
  personId: string,
  wanted: readonly FullIdentifier[],
  reason: string,
): Promise<FullValues> {
  const out: FullValues = {};
  if (wanted.length === 0) return out;
  const identifiers = wanted.filter((w) => w !== 'bank') as ('pan' | 'uan' | 'esic')[];
  if (identifiers.length) {
    const held = await listIdentifiers(s, personId);
    for (const kind of identifiers) {
      const current = held.kinds[kind].current;
      if (current) out[kind] = await revealIdentifier(s, personId, current.id, reason);
    }
  }
  if (wanted.includes('bank')) {
    const current = (await listBankAccounts(s, personId)).current;
    if (current)
      out.bank = `${current.bankName} ${await revealBankAccount(s, personId, current.id, reason)}`;
  }
  return out;
}
