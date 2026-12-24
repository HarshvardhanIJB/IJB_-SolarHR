import { eq } from '@solarhr/db/orm';
import { users } from '@solarhr/db';
import { approveRequest, loadActor, withScope } from '@solarhr/core';
import { getImportSpec, runImport } from '@solarhr/core/excel';
import { REVIEWER_EMAIL } from '@solarhr/module-compensation/testing';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import {
  decideItems,
  getBatch as getOrgBatch,
  setMapping,
  submitBatch as submitOrgBatch,
  uploadHierarchy,
  type ImportMapping,
} from '@solarhr/module-org';
import {
  buildInventedHierarchy,
  filledTemplate,
  inventedSeats,
  START_DATE,
  type InventedSeat,
} from './testing';

/*
 * The first three steps of the checklist done for the invented company (organisation, people,
 * identifiers), the way the checklist test does them, for the tests that start at the leave step.
 * Test support only: nothing in the product imports it.
 */

export async function bringInCompany(
  t: SeededTestDatabase,
  seats: InventedSeat[] = inventedSeats(),
): Promise<{ filled: InventedSeat[] }> {
  const db = t.client.db;
  const filled = seats.filter((s) => s.name);
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, await t.actor(key), work);
  // 1 organisation: the hierarchy import, approved by a second HR reviewer.
  const bytes = await buildInventedHierarchy(seats);
  const uploaded = await as('hradmin', (s) =>
    uploadHierarchy(s, { fileName: 'hierarchy.xlsx', bytes }),
  );
  const id = uploaded.batchId;
  const state = await as('hradmin', (s) => getOrgBatch(s, id));
  const mapping: ImportMapping = {
    ...state.mapping,
    entities: { alpha: t.id('entity:DHE'), beta: t.id('entity:DHP') },
    effectiveFrom: START_DATE,
  };
  await as('hradmin', (s) => setMapping(s, id, mapping));
  const after = await as('hradmin', (s) => getOrgBatch(s, id));
  const keys = after.plan.items
    .filter((i) => i.requiresDecision && i.status === 'open')
    .map((i) => i.key);
  await as('hradmin', (s) => decideItems(s, id, keys, 'accepted'));
  const { approvalRequestId } = await as('hradmin', (s) => submitOrgBatch(s, id));
  const [reviewer] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, REVIEWER_EMAIL));
  const reviewerActor = await loadActor(db, { orgId: t.orgId, userId: reviewer!.id });
  await withScope(db, reviewerActor, (s) => approveRequest(s, approvalRequestId));
  // 2 people and 3 identifiers: the existing kit pages.
  const kitImport = async (specKey: string, rows: Record<string, string | number>[]) => {
    const hr = await t.actor('hradmin');
    const file = await as('hradmin', (s) => filledTemplate(s, specKey, rows));
    return runImport(db, hr, getImportSpec(specKey), { fileName: `${specKey}.xlsx`, bytes: file });
  };
  const people = await kitImport(
    'people.employees',
    filled.map((s, i) => ({
      'Work email': s.email!,
      'Date of birth': `19${70 + (i % 30)}-0${1 + (i % 9)}-1${i % 9}`,
      Gender: 'undisclosed',
    })),
  );
  if (people.status !== 'committed') throw new Error(`people import: ${people.status}`);
  const identifiers = await kitImport(
    'people.statutory',
    filled.map((s, i) => ({
      'Work email': s.email!,
      PAN: `ZZZP${String.fromCharCode(65 + (i % 26))}${String(2000 + i)}K`,
    })),
  );
  if (identifiers.status !== 'committed')
    throw new Error(`identifier import: ${identifiers.status}`);
  return { filled };
}
