import { ConflictError, getFieldCipher, ScopedSession, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import {
  evaluateLookup,
  type Rational,
  type Resolution,
  type RoundingMode,
  type RuleBook,
} from '@solarhr/rules';
import { COUNTRY, POLICY_PACK } from './constants';
import type { DepreciationMethod, RecoveryBasis } from './pure/constants';
import type { RecoveryPolicy } from './pure/recovery';

/* Reading the asset policy: every number comes from the rule version in force on the date asked for. */

export function policyBook(s: ScopedSession): Promise<RuleBook> {
  return loadRuleBook(new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher()));
}

function resolve(book: RuleBook, date: string): Resolution {
  try {
    return book.resolve(POLICY_PACK, { date, scope: { country: COUNTRY } });
  } catch {
    throw new ConflictError('errors.assets.noPolicy');
  }
}

const whole = (r: Rational): number => Number(r.n / r.d);

export interface TypePolicy extends RecoveryPolicy {
  /** The value of one unit where there is no purchase record. */
  replacementValuePaise: bigint;
  versionId: string;
}

export function typePolicy(book: RuleBook, typeCode: string, date: string): TypePolicy {
  const resolution = resolve(book, date);
  const read = (field: string) => evaluateLookup(resolution.lookup(field), [typeCode]);
  const text = (field: string) => {
    const v = read(field);
    if (v.t !== 'text') throw new ConflictError('errors.assets.noPolicy');
    return v.v;
  };
  const number = (field: string): Rational => {
    const v = read(field);
    if (v.t !== 'number') throw new ConflictError('errors.assets.noPolicy');
    return v.v;
  };
  const replacement = read('replacement_value');
  return {
    basis: text('recovery_basis') as RecoveryBasis,
    method: text('depreciation_method') as DepreciationMethod,
    usefulLifeMonths: BigInt(whole(number('useful_life_months'))),
    yearlyRate: number('yearly_rate'),
    salvageShare: number('salvage_share'),
    damagedShare: number('damaged_share'),
    notReturnedShare: number('not_returned_share'),
    roundingStepPaise: resolution.money('rounding_step'),
    roundingMode: resolution.text('rounding_mode') as RoundingMode,
    replacementValuePaise: replacement.t === 'money' ? replacement.v : 0n,
    versionId: resolution.versionId,
  };
}

export function reminderDays(book: RuleBook, date: string) {
  const resolution = resolve(book, date);
  // A version written before this parameter existed: reminding goes on without a stop.
  let stopAfter: number | null;
  try {
    stopAfter = whole(resolution.count('replacement_reminder_stop_days'));
  } catch {
    stopAfter = null;
  }
  return {
    warranty: whole(resolution.count('warranty_reminder_days')),
    replacement: whole(resolution.count('replacement_reminder_days')),
    stopAfter,
    versionId: resolution.versionId,
  };
}

export function signingWindowDays(book: RuleBook, date: string): number {
  return whole(resolve(book, date).count('acknowledgement_window_days'));
}
