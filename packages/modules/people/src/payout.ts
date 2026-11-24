import { and, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import { people, personBankAccounts } from '@solarhr/db';
import {
  getFieldCipher,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { peoplePermissions as p } from './permissions';
import { personCondition } from './scope';

/*
 * Full salary account numbers for a payout file, for a set of people in one audited call. A payout
 * file must hold the real numbers; the one-by-one reveal (with a reason per person) does not fit a
 * payroll of hundreds. The right to do it is its own permission (`people.bank.payout.read`), checked
 * against the people the caller may reach; the whole call is refused if any person is out of reach.
 * One audit entry is written per call, with the number of people and the reason: never a value.
 * (Added for WP-34 with the orchestrator's authorisation; nothing else in this module changed.)
 */

const PURPOSE = 'person_bank_accounts.account';
/** Most people one call may open. */
export const MAX_PAYOUT_PEOPLE = 2000;

export interface PayoutAccount {
  personId: string;
  accountId: string;
  holderName: string;
  bankName: string;
  ifsc: string;
  accountType: string;
  /** The full account number. Never log, audit or store it outside the payout file. */
  accountNumber: string;
}

export async function revealPayoutAccounts(
  s: ScopedSession,
  input: { personIds: readonly string[]; onDate: string; reason: string },
): Promise<{ accounts: PayoutAccount[]; missing: string[] }> {
  const ids = [...new Set(input.personIds)];
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 200) throw new ValidationError('errors.people.reason');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.onDate)) throw new ValidationError('errors.people.invalid');
  if (ids.length === 0 || ids.length > MAX_PAYOUT_PEOPLE)
    throw new ValidationError('errors.people.invalid');
  const condition = await personCondition(s, p['people.bank.payout.read']);
  const reachable = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, inArray(people.id, ids)));
  if (reachable.length !== ids.length) throw new NotFoundError();

  const rows = await s.tx
    .select()
    .from(personBankAccounts)
    .where(
      and(
        eq(personBankAccounts.orgId, s.actor.orgId),
        inArray(personBankAccounts.personId, ids),
        eq(personBankAccounts.status, 'active'),
        lte(personBankAccounts.effectiveFrom, input.onDate),
        or(
          isNull(personBankAccounts.effectiveTo),
          sql`${personBankAccounts.effectiveTo} >= ${input.onDate}`,
        ),
      ),
    );
  // The audit entry first, in the same transaction: a reveal without a record cannot happen.
  await s.audit({
    action: 'reveal_payout_accounts',
    entityType: 'people.bank_payout',
    entityId: s.actor.orgId,
    metadata: { people: ids.length, found: rows.length, reason },
  });
  const cipher = getFieldCipher();
  const accounts: PayoutAccount[] = [];
  for (const row of rows)
    accounts.push({
      personId: row.personId,
      accountId: row.id,
      holderName: row.accountHolderName,
      bankName: row.bankName,
      ifsc: row.ifsc,
      accountType: row.accountType,
      accountNumber: await cipher.decrypt(row.accountEnc, {
        orgId: s.actor.orgId,
        purpose: PURPOSE,
      }),
    });
  const found = new Set(accounts.map((a) => a.personId));
  return { accounts, missing: ids.filter((id) => !found.has(id)) };
}
