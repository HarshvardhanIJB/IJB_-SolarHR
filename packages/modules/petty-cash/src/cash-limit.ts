import { and, eq, sql } from '@solarhr/db/orm';
import { pettyCashVouchers } from '@solarhr/db';
import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import { PETTY_PACK, PETTY_PACK_FIELD } from './constants';
import { crossesCashLimit, partyKey } from './pure/cash';

/*
 * The cash payment limit of income-tax law for one person on one day is a rule-pack value
 * (`cash_payment_limit`), unverified until the owner's CA confirms it. It only warns.
 */

export interface CashLimit {
  limitPaise: bigint;
  verified: boolean;
}

export async function cashLimitOn(s: ScopedSession, date: string): Promise<CashLimit | null> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  const book = await loadRuleBook(system);
  try {
    const resolution = book.resolve(PETTY_PACK, { date, scope: { country: 'IN' } });
    const version = book.versions().find((v) => v.id === resolution.versionId);
    return {
      limitPaise: resolution.money(PETTY_PACK_FIELD),
      verified: version?.verified ?? false,
    };
  } catch {
    return null;
  }
}

/** What one payee has been paid in cash on a date across the entity's floats (reversals apart). */
export async function paidToPayee(
  s: ScopedSession,
  input: { legalEntityId: string; party: string; date: string },
): Promise<bigint> {
  const rows = await s.tx
    .select({ party: pettyCashVouchers.party, amount: pettyCashVouchers.amountPaise })
    .from(pettyCashVouchers)
    .where(
      and(
        eq(pettyCashVouchers.orgId, s.actor.orgId),
        eq(pettyCashVouchers.legalEntityId, input.legalEntityId),
        eq(pettyCashVouchers.type, 'payment'),
        eq(pettyCashVouchers.source, 'manual'),
        eq(pettyCashVouchers.txnDate, input.date),
        sql`not exists (select 1 from petty_cash_vouchers r where r.reverses_voucher_id = ${pettyCashVouchers.id})`,
      ),
    );
  const key = partyKey(input.party);
  return rows.filter((r) => partyKey(r.party) === key).reduce((sum, r) => sum + r.amount, 0n);
}

/** The warning for one more payment of `amountPaise` to a payee on a date (not yet in the book). */
export async function cashWarning(
  s: ScopedSession,
  input: { legalEntityId: string; party: string; date: string; amountPaise: bigint },
): Promise<CashLimit | null> {
  const limit = await cashLimitOn(s, input.date);
  if (!limit) return null;
  const alreadyPaidPaise = await paidToPayee(s, input);
  return crossesCashLimit({
    alreadyPaidPaise,
    amountPaise: input.amountPaise,
    limitPaise: limit.limitPaise,
  })
    ? limit
    : null;
}
