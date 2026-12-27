import type { ScopedSession } from '@solarhr/core';
import { and, asc, eq, sql } from '@solarhr/db/orm';
import { legalEntities, people } from '@solarhr/db';
import { personCondition } from '@solarhr/module-people';
import { activeChecklist } from './checklist';
import { collect } from './collect';
import { checkFile, gapsIn, recordsOf } from './completeness';
import { EXPIRY_WINDOW_DAYS } from './constants';
import { can, orgToday, seatsOf } from './context';
import { listHolds, type HoldView } from './holds';
import { mayOpen } from './sources';

/*
 * The vault at a glance, per legal entity: whose files have gaps, what expires soon, which holds
 * stand. Only people the viewer may see; a document they may not open is counted, never named.
 */

export interface GapPerson {
  personId: string;
  name: string;
  gaps: number;
}

export interface Expiring {
  personId: string;
  name: string;
  typeName: string;
  expiresOn: string;
}

export interface EntityOverview {
  legalEntityId: string | null;
  name: string | null;
  people: number;
  withGaps: GapPerson[];
  expiring: Expiring[];
  /** Expiring documents the viewer may not open. */
  expiringHidden: number;
  holds: HoldView[];
}

export interface VaultOverview {
  today: string;
  until: string;
  entities: EntityOverview[];
  /** Whether the viewer may see holds at all. */
  seesHolds: boolean;
  /** No line is defined for any kind of employee, so nothing can be missing yet. */
  noChecklist: boolean;
}

const BATCH = 100;

const addDays = (date: string, days: number) => {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
};

export async function getVaultOverview(
  s: ScopedSession,
  options: { days?: number; now?: Date } = {},
): Promise<VaultOverview> {
  const scope = await personCondition(s, 'vault.file.read');
  const today = await orgToday(s, options.now);
  const until = addDays(today, options.days ?? EXPIRY_WINDOW_DAYS);
  // Current people and those joining: a leaver's file is read from their own page.
  const current = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        scope,
        eq(people.orgId, s.actor.orgId),
        sql`exists (select 1 from employments e where e.person_id = ${people.id}
                      and (e.end_date is null or e.end_date >= ${today}::date))`,
      ),
    )
    .orderBy(asc(people.fullName), asc(people.id));
  const seats = await seatsOf(
    s,
    today,
    current.map((person) => person.id),
  );
  const rules = await activeChecklist(s);
  const seesHolds = can(s, 'vault.hold.place') || can(s, 'vault.hold.release');
  const holds = seesHolds ? await listHolds(s) : [];
  const names = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId))
    .orderBy(asc(legalEntities.legalName));

  const entities = new Map<string | null, EntityOverview>();
  const entityFor = (id: string | null) => {
    let found = entities.get(id);
    if (!found) {
      found = {
        legalEntityId: id,
        name: names.find((entity) => entity.id === id)?.name ?? null,
        people: 0,
        withGaps: [],
        expiring: [],
        expiringHidden: 0,
        holds: [],
      };
      entities.set(id, found);
    }
    return found;
  };
  for (const entity of names) entityFor(entity.id);

  for (let start = 0; start < current.length; start += BATCH) {
    const batch = current.slice(start, start + BATCH);
    const collected = await collect(
      s,
      batch.map((person) => person.id),
    );
    for (const person of batch) {
      const seat = seats.get(person.id);
      const view = entityFor(seat?.legalEntityId ?? null);
      view.people += 1;
      const records = recordsOf(collected, person.id);
      const own = seat?.employmentType ? (rules.get(seat.employmentType) ?? []) : [];
      // Counted from everything held: what exists is not missing just because it is private.
      const gaps = gapsIn(checkFile(own, records, today, null));
      if (gaps > 0) view.withGaps.push({ personId: person.id, name: person.name, gaps });
      for (const held of records.documents) {
        const on = held.document.expiresOn;
        if (held.document.status !== 'active' || !on || on < today || on > until) continue;
        if (await mayOpen(s, person.id, held)) {
          view.expiring.push({
            personId: person.id,
            name: person.name,
            typeName: held.type.name,
            expiresOn: on,
          });
        } else {
          view.expiringHidden += 1;
        }
      }
    }
  }
  for (const hold of holds) entityFor(hold.legalEntityId).holds.push(hold);
  for (const view of entities.values()) {
    view.expiring.sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
    view.withGaps.sort((a, b) => b.gaps - a.gaps || a.name.localeCompare(b.name));
  }
  return {
    today,
    until,
    entities: [...entities.values()].filter(
      (view) => view.people > 0 || view.holds.length > 0 || view.legalEntityId !== null,
    ),
    seesHolds,
    noChecklist: rules.size === 0,
  };
}
