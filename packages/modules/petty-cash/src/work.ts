import { and, eq, inArray, isNull, lt, sql } from '@solarhr/db/orm';
import {
  pettyCashChanges,
  pettyCashDrafts,
  pettyCashFloats,
  pettyCashReplenishments,
  pettyCashVouchers,
} from '@solarhr/db';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import { orgToday, ownPersonId } from './access';
import { pettyCashPermissions as p } from './permissions';
import { handoversToSign } from './views';

/*
 * What waits on a custodian, for the home screen. Approvals reach their approvers through the
 * inbox; this is the cash work only the person holding the float can do. It is loaded by a request
 * of its own (not part of the home's), with a fixed number of queries however many rows there are.
 */

export interface PettyWorkItem {
  count: number;
  href: string;
  /** The earliest day still open, for the close row. */
  oldest?: string | null;
}

export interface PettyCashWork {
  close: PettyWorkItem | null;
  receive: PettyWorkItem | null;
  post: PettyWorkItem | null;
  sign: PettyWorkItem | null;
}

const ROOT = '/staff/petty-cash';

export async function pettyCashWork(s: ScopedSession): Promise<PettyCashWork> {
  const none: PettyCashWork = { close: null, receive: null, post: null, sign: null };
  if (!hasPermission(s.actor, p['pettycash.voucher.record'])) return none;
  const me = await ownPersonId(s);
  if (!me) return none;

  const handovers = await handoversToSign(s);
  const sign: PettyWorkItem | null = handovers.length
    ? {
        count: handovers.length,
        href: handovers.length === 1 ? `${ROOT}/changes/${handovers[0]!.changeId}` : ROOT,
      }
    : null;

  const floats = await s.tx
    .select({ id: pettyCashFloats.id })
    .from(pettyCashFloats)
    .where(
      and(
        eq(pettyCashFloats.orgId, s.actor.orgId),
        eq(pettyCashFloats.custodianPersonId, me),
        eq(pettyCashFloats.status, 'active'),
      ),
    );
  if (floats.length === 0) return { ...none, sign };
  const ids = floats.map((f) => f.id);
  const hrefFor = (floatIds: string[]) =>
    new Set(floatIds).size === 1 ? `${ROOT}/${floatIds[0]}` : ROOT;

  // One query for every float's open days: days with vouchers before today and after the last close.
  const today = await orgToday(s);
  const open = await s.tx
    .selectDistinct({ floatId: pettyCashVouchers.floatId, day: pettyCashVouchers.postingDate })
    .from(pettyCashVouchers)
    .where(
      and(
        eq(pettyCashVouchers.orgId, s.actor.orgId),
        inArray(pettyCashVouchers.floatId, ids),
        lt(pettyCashVouchers.postingDate, today),
        sql`not exists (select 1 from petty_cash_day_closes c where c.float_id = ${pettyCashVouchers.floatId} and c.day >= ${pettyCashVouchers.postingDate})`,
      ),
    );

  const cash = await s.tx
    .select({ floatId: pettyCashChanges.floatId })
    .from(pettyCashChanges)
    .where(
      and(
        eq(pettyCashChanges.orgId, s.actor.orgId),
        inArray(pettyCashChanges.floatId, ids),
        inArray(pettyCashChanges.kind, ['open', 'topup']),
        eq(pettyCashChanges.status, 'approved'),
        isNull(pettyCashChanges.receivedAt),
      ),
    );
  const replenished = await s.tx
    .select({ floatId: pettyCashReplenishments.floatId })
    .from(pettyCashReplenishments)
    .where(
      and(
        eq(pettyCashReplenishments.orgId, s.actor.orgId),
        inArray(pettyCashReplenishments.floatId, ids),
        eq(pettyCashReplenishments.status, 'approved'),
      ),
    );
  const receiveFrom = [...cash.map((c) => c.floatId!), ...replenished.map((r) => r.floatId)];

  const approved = await s.tx
    .select({ floatId: pettyCashDrafts.floatId })
    .from(pettyCashDrafts)
    .where(
      and(
        eq(pettyCashDrafts.orgId, s.actor.orgId),
        inArray(pettyCashDrafts.floatId, ids),
        eq(pettyCashDrafts.status, 'approved'),
      ),
    );

  return {
    close: open.length
      ? {
          count: open.length,
          href: hrefFor(open.map((o) => o.floatId)),
          oldest: open.map((o) => o.day).sort()[0]!,
        }
      : null,
    receive: receiveFrom.length ? { count: receiveFrom.length, href: hrefFor(receiveFrom) } : null,
    post: approved.length
      ? { count: approved.length, href: hrefFor(approved.map((a) => a.floatId)) }
      : null,
    sign,
  };
}
