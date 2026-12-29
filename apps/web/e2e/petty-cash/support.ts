import { readFileSync, writeFileSync } from 'node:fs';
import { and, desc, eq } from '@solarhr/db/orm';
import { approvalRequests, locations, people } from '@solarhr/db';
import {
  approveRequest,
  businessDate,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import {
  FLOAT_CHANGE_ENTITY,
  postDraft,
  proposeFloat,
  receiveCash,
  saveDraft,
} from '@solarhr/module-petty-cash';
import { listDimensions } from '@solarhr/module-expenses';
import { IDS_FILE, SUFFIX } from './env';

/*
 * Database access for the petty cash browser tests only (the e2e database, never production).
 * Everything this package makes hangs off floats and people whose names end in the suffix, so
 * removing it never touches another package's rows. The ledger is insert-only for everyone, so
 * removal runs as the owner with triggers off, inside one transaction.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closePettyDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}
const actorOf = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });
const as = async <R>(userId: string, work: (s: ScopedSession) => Promise<R>) =>
  withScope(database().db, await actorOf(userId), work);

export interface Ids {
  custodianUser: string;
  custodianPerson: string;
  accountsUser: string;
  directorUser: string;
  /** The float the screens read. */
  screensFloat: string;
}
export const readIds = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8')) as Ids;
export const writeIds = (ids: Ids) => writeFileSync(IDS_FILE, JSON.stringify(ids));

/** A person record for a signed-in user: a custodian is a person who can sign in. */
export async function addPerson(userId: string, fullName: string): Promise<string> {
  const [row] = await database()
    .db.insert(people)
    .values({ orgId: await orgId(), fullName, userId })
    .returning({ id: people.id });
  return row!.id;
}

/** Proposes a float as accounts and approves it as the director. The cash is not yet received. */
export async function openFloat(
  ids: Omit<Ids, 'screensFloat'>,
  code: string,
): Promise<{ floatId: string; changeId: string }> {
  const org = await orgId();
  const [location] = await database()
    .db.select({ id: locations.id, legalEntityId: locations.legalEntityId })
    .from(locations)
    .where(and(eq(locations.orgId, org), eq(locations.code, 'PUN-HO')));
  const made = await as(ids.accountsUser, (s) =>
    proposeFloat(s, {
      code,
      name: `${code} site office ${SUFFIX}`,
      legalEntityId: location!.legalEntityId,
      locationId: location!.id,
      custodianPersonId: ids.custodianPerson,
      limitPaise: 2_000_000n,
      openingPaise: 1_000_000n,
    }),
  );
  const [request] = await database()
    .db.select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.entityType, FLOAT_CHANGE_ENTITY),
        eq(approvalRequests.entityId, made.changeId),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt));
  await as(ids.directorUser, (s) => approveRequest(s, request!.id, { comment: null }));
  return made;
}

/** Receives the opening cash and posts one payment, for the screens to show. */
export async function fillFloat(
  ids: Omit<Ids, 'screensFloat'>,
  made: { floatId: string; changeId: string },
): Promise<void> {
  await as(ids.custodianUser, (s) => receiveCash(s, made.changeId));
  await as(ids.custodianUser, async (s) => {
    const [category] = (await listDimensions(s, { activeOnly: true })).filter(
      (d) => d.kind === 'category',
    );
    const draft = await saveDraft(s, {
      floatId: made.floatId,
      type: 'payment',
      txnDate: businessDate('Asia/Kolkata'),
      party: 'Demo Stationers',
      purpose: 'Registers for the site office',
      categoryCode: category!.code,
      amountPaise: 85_000n,
    });
    await postDraft(s, draft.id);
  });
}

export async function removePettyData(): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const params = [org, `% ${SUFFIX}`];
    const floats = `select id from petty_cash_floats where org_id = $1 and name like $2`;
    const drafts = `select id from petty_cash_drafts where float_id in (${floats})`;
    const records = `
      select id from petty_cash_changes where float_id in (${floats})
      union select id from petty_cash_day_closes where float_id in (${floats})
      union select id from petty_cash_replenishments where float_id in (${floats})
      union select id from petty_cash_drafts where float_id in (${floats})`;
    const requests = `select id from approval_requests where org_id = $1 and entity_type like 'pettycash.%' and entity_id in (${records})`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(`delete from ${table} where request_id in (${requests})`, params);
    }
    await c.query(`delete from approval_requests where id in (${requests})`, params);
    const documents = `select id from documents where org_id = $1 and owner_entity_type = 'pettycash.draft' and owner_entity_id in (${drafts})`;
    await c.query(`delete from document_versions where document_id in (${documents})`, params);
    await c.query(
      `delete from document_upload_intents where org_id = $1 and owner_entity_type = 'pettycash.draft' and owner_entity_id in (${drafts})`,
      params,
    );
    await c.query(`delete from documents where id in (${documents})`, params);
    await c.query(
      `delete from petty_cash_replenishment_lines where replenishment_id in (select id from petty_cash_replenishments where float_id in (${floats}))`,
      params,
    );
    for (const table of [
      'petty_cash_replenishments',
      'petty_cash_day_closes',
      'petty_cash_vouchers',
      'petty_cash_drafts',
      'petty_cash_changes',
    ]) {
      await c.query(`delete from ${table} where float_id in (${floats})`, params);
    }
    await c.query(`delete from petty_cash_floats where org_id = $1 and name like $2`, params);
    const users = `select id from users where org_id = $1 and name like $2`;
    await c.query(`delete from notification_deliveries where user_id in (${users})`, params);
    await c.query(`delete from notifications where user_id in (${users})`, params);
    await c.query(
      `delete from role_assignments where org_id = $1 and user_id in (${users})`,
      params,
    );
    await c.query(`delete from people where org_id = $1 and full_name like $2`, params);
    await c.query(
      `update users set status = 'disabled' where org_id = $1 and name like $2`,
      params,
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}
