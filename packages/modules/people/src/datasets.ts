import { grantsFor } from '@solarhr/core';
import { sql } from '@solarhr/db/orm';
import {
  HIDDEN,
  registerColleagueRule,
  registerDataset,
  type DataRow,
} from '@solarhr/module-reports/datasets';
import { seatOn, seenOn, services } from '@solarhr/module-reports/pure';
import { peoplePermissions as p } from './permissions';
import { maskedNumbers, namedAsOf, peopleHistory, personCells, seatCoverage } from './reports';
import { personCondition } from './scope';

/*
 * Employees as a report builder dataset (WP-61a): the headcount report's own reading of who the
 * viewer may see and how much of each, over everyone past and present. Numbers are only ever the
 * last four characters; where the viewer may not read one person's, the cell says so.
 */

const EXITS = 'offboarding.case.read';
const identifiers = [p['people.identifier.read']] as const;
const bank = [p['people.bank.read']] as const;
const NUMBERS = ['pan', 'aadhaar', 'uan', 'esic', 'bank'] as const;

/*
 * Whom a person may be offered when sharing a report: the colleagues whose record, full or basic,
 * they may already open.
 */
registerColleagueRule(async (s) => {
  const seen = new Set<string>();
  for (const permission of [p['people.profile.read'], p['people.profile.basic.read']]) {
    if (grantsFor(s.actor, permission).length === 0) continue;
    const found = await s.tx.execute<{ user_id: string }>(
      sql`select people.user_id from people
           where people.user_id is not null and ${await personCondition(s, permission)}`,
    );
    for (const row of found.rows) seen.add(row.user_id);
  }
  return seen;
});

registerDataset({
  id: 'people',
  title: 'Employees',
  note: 'One row for each person you may see, past and present, with their seat today or on their last day. Numbers are always masked.',
  group: 'people',
  anyOf: [p['people.profile.read'], p['people.profile.basic.read']],
  fields: [
    { key: 'code', label: 'Employee code', type: 'text' },
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'title', label: 'Job title', type: 'text' },
    { key: 'department', label: 'Department', type: 'choice' },
    { key: 'grade', label: 'Grade', type: 'choice' },
    { key: 'entity', label: 'Legal entity', type: 'choice', initial: false },
    { key: 'location', label: 'Location', type: 'choice', initial: false },
    { key: 'status', label: 'Status', type: 'choice' },
    { key: 'joined', label: 'Joined on', type: 'date' },
    { key: 'lastDay', label: 'Last day', type: 'date', initial: false },
    { key: 'pan', label: 'PAN', type: 'masked', anyOf: identifiers, initial: false },
    { key: 'aadhaar', label: 'Aadhaar', type: 'masked', anyOf: identifiers, initial: false },
    { key: 'uan', label: 'UAN', type: 'masked', anyOf: identifiers, initial: false },
    { key: 'esic', label: 'ESIC', type: 'masked', anyOf: identifiers, initial: false },
    { key: 'bank', label: 'Bank account', type: 'masked', anyOf: bank, initial: false },
  ],
  load: async ({ s, today, uses, check }) => {
    const history = await peopleHistory(s);
    check();
    const readsExit = await seatCoverage(s, EXITS);
    const all = services(history.stints);
    const ids = all.map((svc) => svc.personId);

    // Whose numbers the viewer may read, permission by permission: an empty cell and a hidden one
    // are not the same thing.
    const readable = async (permission: string): Promise<Set<string>> => {
      if (grantsFor(s.actor, permission).length === 0) return new Set();
      const found = await s.tx.execute<{ id: string }>(
        sql`select people.id as id from people where ${await personCondition(s, permission)}`,
      );
      return new Set(found.rows.map((r) => r.id));
    };
    const wantsNumbers = NUMBERS.some((key) => uses.has(key));
    const ofIdentifiers = wantsNumbers ? await readable(p['people.identifier.read']) : new Set();
    const ofBank = wantsNumbers ? await readable(p['people.bank.read']) : new Set();
    const numbers = wantsNumbers ? await maskedNumbers(s, ids) : new Map();
    check();

    const rows: DataRow[] = [];
    for (const svc of all) {
      // The latest service of each person is the record the directory shows.
      if (all.some((o) => o.personId === svc.personId && o.start > svc.start)) continue;
      const shown = namedAsOf(history, svc, today, today);
      const joins = svc.start > today;
      if (shown === null) continue;
      const listed = history.listed.has(svc.personId);
      const endSeen = svc.end !== null && (listed || seenOn(svc, svc.end) === 'full');
      const lastSeat = endSeen && svc.end! >= today ? seatOn(svc, svc.end!) : null;
      const saysNotice = lastSeat !== null && readsExit(svc.personId, lastSeat);
      const number = (key: (typeof NUMBERS)[number], allowed: ReadonlySet<unknown>) =>
        allowed.has(svc.personId)
          ? ((numbers.get(svc.personId)?.[key] as string | undefined) ?? null)
          : HIDDEN;
      // A past person's last day is shown to a basic reader of one the directory lists: the
      // record page shows it to them too (the basic profile keeps the employment's end date;
      // job-tab.tsx, "exitDate").
      rows.push({
        ...personCells(history, svc, shown),
        status: joins
          ? 'Joining'
          : endSeen && svc.end! < today
            ? 'Exited'
            : saysNotice
              ? 'On notice'
              : 'In service',
        joined: listed || seenOn(svc, svc.start) === 'full' ? svc.start : HIDDEN,
        lastDay: svc.end === null ? null : endSeen ? svc.end : HIDDEN,
        pan: number('pan', ofIdentifiers),
        aadhaar: number('aadhaar', ofIdentifiers),
        uan: number('uan', ofIdentifiers),
        esic: number('esic', ofIdentifiers),
        bank: number('bank', ofBank),
      });
    }
    rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return { rows };
  },
});
