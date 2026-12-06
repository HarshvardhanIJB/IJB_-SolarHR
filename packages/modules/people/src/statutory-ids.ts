import { and, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import { people, personIdentifiers } from '@solarhr/db';
import { getFieldCipher, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { peoplePermissions as p } from './permissions';
import { personCondition } from './scope';

/*
 * Full UAN and ESI numbers for a statutory return file, for a set of people in one audited call. The
 * provident fund and ESI files must hold the real numbers; the one-by-one reveal (a reason per
 * person) does not fit a payroll of hundreds. The right is its own permission
 * (`people.statutory_id.read`), checked against the people the caller may reach; the whole call is
 * refused if any person is out of reach. One audit entry is written per call, with the counts and
 * the reason: never a value. (Added for WP-36 with the orchestrator's authorisation; modelled on
 * `revealPayoutAccounts`.)
 */

const PURPOSE = 'person_identifiers.value';
/** Most people one call may open. */
export const MAX_STATUTORY_PEOPLE = 2000;

export interface StatutoryIds {
  personId: string;
  /** The full number, or null when none is in force on the date. Never log, audit or store it outside the return file. */
  uan: string | null;
  esic: string | null;
}

export async function revealStatutoryIds(
  s: ScopedSession,
  input: { personIds: readonly string[]; onDate: string; reason: string },
): Promise<{ ids: StatutoryIds[] }> {
  const ids = [...new Set(input.personIds)];
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 200) throw new ValidationError('errors.people.reason');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.onDate)) throw new ValidationError('errors.people.invalid');
  if (ids.length === 0 || ids.length > MAX_STATUTORY_PEOPLE)
    throw new ValidationError('errors.people.invalid');
  const condition = await personCondition(s, p['people.statutory_id.read']);
  const reachable = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, inArray(people.id, ids)));
  if (reachable.length !== ids.length) throw new NotFoundError();

  const rows = await s.tx
    .select()
    .from(personIdentifiers)
    .where(
      and(
        eq(personIdentifiers.orgId, s.actor.orgId),
        inArray(personIdentifiers.personId, ids),
        inArray(personIdentifiers.kind, ['uan', 'esic']),
        eq(personIdentifiers.status, 'active'),
        lte(personIdentifiers.effectiveFrom, input.onDate),
        or(
          isNull(personIdentifiers.effectiveTo),
          sql`${personIdentifiers.effectiveTo} >= ${input.onDate}`,
        ),
      ),
    );
  // The audit entry first, in the same transaction: a reveal without a record cannot happen.
  await s.audit({
    action: 'reveal_statutory_ids',
    entityType: 'people.statutory_ids',
    entityId: s.actor.orgId,
    metadata: {
      people: ids.length,
      uan: rows.filter((r) => r.kind === 'uan').length,
      esic: rows.filter((r) => r.kind === 'esic').length,
      reason,
    },
  });
  const cipher = getFieldCipher();
  const byPerson = new Map<string, StatutoryIds>(
    ids.map((personId) => [personId, { personId, uan: null, esic: null }]),
  );
  for (const row of rows) {
    const value = await cipher.decrypt(row.valueEnc, { orgId: s.actor.orgId, purpose: PURPOSE });
    const entry = byPerson.get(row.personId)!;
    if (row.kind === 'uan') entry.uan = value;
    else entry.esic = value;
  }
  return { ids: [...byPerson.values()] };
}
