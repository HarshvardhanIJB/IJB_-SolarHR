import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import { monthEnd, monthStart } from '@solarhr/module-leave/pure';
import type { EncashmentValuer } from '@solarhr/module-leave';
import { fullMonthInput, payGroupsOfPeople, previewPersonPay } from '@solarhr/module-payroll-run';
import { loadRuleBook } from '@solarhr/module-rules';
import { computeEmployee, salaryTaxCalculator } from '@solarhr/payroll';
import { compileFormula, evaluateFormula } from '@solarhr/rules';
import { LEAVE_SOURCE_KEY } from './source';

/*
 * The amount for days of leave: the formula of the settlement policy pack, the same one a leaver's
 * balance is valued by, applied to a full month's pay of the month the decision is made in.
 */

const SETTLEMENT_PACK = 'settlement_policy';
const COUNTRY = 'IN';

export const valueByPay: EncashmentValuer = async (t, { personId, milliDays, date }) => {
  const s = new ScopedSession(t.tx, systemActor(t.actor.orgId), getFieldCipher());
  const seat = (await loadDirectory(s, [personId], date, date)).seatOf(personId, date);
  if (!seat?.legalEntityId) return { problem: 'noPayOnRecord' };
  const groups = await payGroupsOfPeople(s, {
    legalEntityId: seat.legalEntityId,
    periodFrom: monthStart(date),
    periodTo: monthEnd(date),
    personIds: [personId],
  });
  const payGroupId = groups.get(personId)?.[0];
  if (!payGroupId) return { problem: 'noPayOnRecord' };
  const preview = await previewPersonPay(s, {
    payGroupId,
    month: date.slice(0, 7),
    personId,
    skipSources: [LEAVE_SOURCE_KEY],
  });
  if (!preview.input) return { problem: 'noPayOnRecord' };
  const book = await loadRuleBook(s);
  const result = computeEmployee(book, fullMonthInput(preview.input), {
    taxCalculator: salaryTaxCalculator,
  });
  const basicDa = result.facts.wageBases?.['basic_da'];
  if (result.status !== 'ok' || basicDa === undefined) return { problem: 'noPayOnRecord' };
  const scope = { country: COUNTRY };
  let source: string;
  let wageCategory: string;
  let versionId: string;
  try {
    const resolution = book.resolve(SETTLEMENT_PACK, { date, scope });
    source = resolution.formula('encashment').source;
    wageCategory = resolution.text('encashment_category');
    versionId = resolution.versionId;
  } catch {
    return { problem: 'noEncashmentFormula' };
  }
  const env = book.formulaEnv([
    { name: 'days', type: 'number' },
    { name: 'basic_da', type: 'money' },
    { name: 'gross', type: 'money' },
    { name: 'month_days', type: 'number' },
  ]);
  const value = evaluateFormula(compileFormula(source, env, { result: 'money' }), {
    date,
    variables: {
      days: String(milliDays / 1000),
      basic_da: basicDa,
      gross: result.totals.gross,
      month_days: Number(monthEnd(date).slice(8)),
    },
    rules: book.session().rules({ date, scope }),
  }).value;
  if (value.t !== 'money' || value.v <= 0n) return { problem: 'noEncashmentFormula' };
  return { amount: value.v, wageCategory, versionIds: [versionId] };
};
