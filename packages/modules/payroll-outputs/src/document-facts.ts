import { dailyRecords } from '@solarhr/module-attendance';
import type { ScopedSession } from '@solarhr/core';
import {
  listBankAccounts,
  listIdentifiers,
  revealBankAccount,
  revealIdentifier,
} from '@solarhr/module-people';
import { leaveForPeriod } from './leave-source';
import { titlesFor } from './title-source';
import type { FullIdentifier, FullValues, LeaveFigures } from './pure';

/*
 * What a company's layout may print that the pay run does not hold. It is read once, when a locked
 * run's outputs are made, and kept with the slip and the register row: a later correction changes
 * no paper already issued. Days present, weekly offs and holidays are counted over the attendance
 * period the run was computed on, whose records are closed to correction.
 */

export interface PeriodFacts {
  /** The person's title, when one is held. */
  title: string | null;
  presentMilli: number | null;
  weeklyOffs: number | null;
  holidays: number | null;
  leave: LeaveFigures[];
}

export interface FactsRequest {
  personId: string;
  /** The attendance period the run used for this person; null when it used none. */
  attendance: { from: string; to: string } | null;
}

const PRESENT: Record<string, number> = {
  present: 1000,
  work_from_home: 1000,
  on_duty: 1000,
  half_day: 500,
};

/**
 * The facts of each person for a run's month. Leave is the month's own (`from` to `to`). Needs the
 * reads the system actor has.
 */
export async function periodFacts(
  s: ScopedSession,
  input: { people: readonly FactsRequest[]; from: string; to: string },
): Promise<Map<string, PeriodFacts>> {
  const personIds = [...new Set(input.people.map((p) => p.personId))];
  const out = new Map<string, PeriodFacts>();
  if (personIds.length === 0) return out;
  const windows = input.people.flatMap((p) => (p.attendance ? [p.attendance] : []));
  // One read covering everyone's window; each person is counted inside their own.
  const records = windows.length
    ? await dailyRecords(s, {
        personIds,
        from: windows.map((w) => w.from).sort()[0]!,
        to: windows
          .map((w) => w.to)
          .sort()
          .at(-1)!,
      })
    : [];
  const leave = await leaveForPeriod(s, { personIds, from: input.from, to: input.to });
  const titles = await titlesFor(s, personIds);
  for (const person of input.people) {
    const window = person.attendance;
    const days = window
      ? records.filter(
          (r) =>
            r.personId === person.personId && r.workDate >= window.from && r.workDate <= window.to,
        )
      : [];
    out.set(person.personId, {
      title: titles.get(person.personId) ?? null,
      presentMilli: days.length ? days.reduce((sum, d) => sum + (PRESENT[d.status] ?? 0), 0) : null,
      weeklyOffs: days.length ? days.filter((d) => d.dayType === 'weekly_off').length : null,
      holidays: days.length ? days.filter((d) => d.dayType === 'holiday').length : null,
      leave: leave.get(person.personId) ?? [],
    });
  }
  return out;
}

/** The masked identifiers a paper was made with: the full value printed is the same record's. */
export type MaskedValues = Partial<Record<FullIdentifier, string | null | undefined>>;

/**
 * The identifiers a layout prints in full, for one person's paper being drawn now. Each is a reveal
 * by the session given, so it needs that session's own permission and is audited by the people
 * module. The record revealed is the one the paper shows masked. Never Aadhaar.
 */
export async function fullValuesFor(
  s: ScopedSession,
  personId: string,
  wanted: readonly FullIdentifier[],
  masked: MaskedValues,
  reason: string,
): Promise<FullValues> {
  const out: FullValues = {};
  if (wanted.length === 0) return out;
  const identifiers = wanted.filter((w) => w !== 'bank') as ('pan' | 'uan' | 'esic')[];
  if (identifiers.length) {
    const held = await listIdentifiers(s, personId);
    for (const kind of identifiers) {
      const { current, history } = held.kinds[kind];
      const record = [current, ...history].find((r) => r && r.masked === masked[kind]);
      if (record) out[kind] = await revealIdentifier(s, personId, record.id, reason);
    }
  }
  if (wanted.includes('bank')) {
    const { current, history } = await listBankAccounts(s, personId);
    const account = [current, ...history].find(
      (a) => a && `${a.bankName} ${a.masked}` === masked.bank,
    );
    if (account)
      out.bank = `${account.bankName} ${await revealBankAccount(s, personId, account.id, reason)}`;
  }
  return out;
}
