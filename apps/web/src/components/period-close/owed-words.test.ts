import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import payrollRun from '../../../messages/en/payrollRun.json';
import periodClose from '../../../messages/en/periodClose.json';
import settlements from '../../../messages/en/settlements.json';

/*
 * Each code the screens are sent about extra work owed after exit has words of its own: without them
 * a screen shows the key, or only that something needs a look.
 */

const has = (words: object, ...keys: string[]) => {
  const map = words as Record<string, unknown>;
  for (const key of keys) expect(map[key], key).toBeTruthy();
};

describe('the words for extra work owed after exit', () => {
  it('are there on the month close, the run and the settlement', () => {
    has(periodClose.close.check, 'overtime_uncomputed', 'leaver_extra_owed');
    has(periodClose.close.check, 'earlier_period_open');
    has(periodClose.close.itemKind, 'overtime_uncomputed', 'leaver_extra_owed');
    has(periodClose.close.itemKind, 'leaver_owed_difference', 'leaver_rehired_owed');
    has(payrollRun.checks.item, 'after_exit_overtime_waiting', 'after_exit_money_due');
    has(settlements.warning, 'OVERTIME_OWED_AFTER_EXIT', 'OVERTIME_OWED_AFTER_DEATH');
    has(settlements.warning, 'OVERTIME_UNDECIDED', 'OVERTIME_ASKED_SINCE');
    has(settlements.errors, 'owedNotRehired', 'owedMonthOpen');
    has(settlements.byHand, 'rehired', 'difference', 'monthOpen', 'close', 'amount', 'noAmount');
    has(periodClose.overtimeRegister, 'owedByAdjustment', 'settledByAdjustment');
    has(periodClose.comparison, 'byAdjustment');
    has(payrollRun.people.former, 'blocked', 'noPayRun');
    has(payrollRun.errors, 'formerNoPayRun');
    has(payrollRun.errors.noPayRunWhy, 'group_inactive', 'no_settings', 'no_pay_group');
    has(settlements.warning, 'OVERTIME_SETTLED_BY_ADJUSTMENT', 'OVERTIME_OWED_BY_ADJUSTMENT');
    has(settlements.errors, 'adjustmentRefRequired', 'closerActedBefore');
    has(settlements.byHand, 'reference', 'referenceHelp', 'use');
    has(settlements.trail, 'overtime_settled_by_adjustment');
    has(settlements.figures, 'handClosed', 'handClosedText', 'handClosedNoAmount');
  });

  it('never read as no hours on no days', () => {
    const t = createTranslator({ locale: 'en', messages: settlements, namespace: 'warning' });
    for (const key of ['OVERTIME_OWED_AFTER_EXIT', 'OVERTIME_OWED_AFTER_DEATH'] as const) {
      const words = t(key, { days: 0, hours: 0, from: '1 October', to: '31 October' });
      expect(words).not.toContain('0 hours');
      expect(words).toContain('Extra hours that may fall');
    }
  });
});
