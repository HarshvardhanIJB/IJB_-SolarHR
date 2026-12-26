import { and, eq, gt, inArray, or } from '@solarhr/db/orm';
import {
  bonusRunPeople,
  bonusRuns,
  employments,
  exitCases,
  settlementRecoveries,
  type SettlementRow,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { assetRecoveriesFor, clearanceView, type AssetRecovery } from '@solarhr/module-assets';
import { holidaysFor } from '@solarhr/module-attendance';
import { balancesFor, lossOfPay } from '@solarhr/module-leave';
import {
  heldPayOf,
  paidMonthsFrom,
  previewPersonPay,
  wageHistory,
  withoutSalary,
  type PaidMonth,
  type PersonPayPreview,
} from '@solarhr/module-payroll-run';
import {
  SEPARATION_REASONS,
  computeEmployee,
  minimumWageMonthly,
  salaryTaxCalculator,
  type BonusMonth,
  type BonusOutcome,
  type EarlierBonus,
  type HeldSalary,
  type SettlementInput,
  type SettlementLeave,
  type SettlementRecovery,
} from '@solarhr/payroll';
import { addDays, daysInMonth, parseDate, type RuleBook } from '@solarhr/rules';
import { BONUS_SOURCE, COUNTRY, SEAL, SETTLEMENT_SOURCE, recoverySeal } from './constants';
import { delegated, keyedHash, trustedSession, unsealJson, unsealText } from './context';
import { gratuityPaidFor, serviceOf } from './service';
import { claimRows, lockDueRows, lockForSettlement, releaseSettlementClaims } from './claims';
import { readSettlementPolicy, type SettlementPolicySettings } from './policy';
import { accountingYearOf, monthStart, workingDaysAfter, type SettlementFingerprint } from './pure';

/*
 * The facts a settlement is computed from, gathered from the modules that own them: the final
 * month's pay input exactly as the payroll run builds it (payroll-run's preview), the leave
 * balances on the last working day (leave), pay held in earlier months (payroll-run), the bonus
 * wages of the accounting year so far (locked runs), the recoveries typed on the settlement and the
 * company policy. Every figure stays inside the sealed input.
 */

export const READ_GRANTS = [
  'payroll.result.read',
  'leave.balance.read',
  'compensation.payroll_input.read',
] as const;

/**
 * True when the employment's exit was made from an absence case (the person stopped coming), so the
 * leaving month may already have paid them for the days they worked.
 */
async function leftWithoutNotice(s: ScopedSession, row: SettlementRow): Promise<boolean> {
  const [found] = await trustedSession(s)
    .tx.select({ id: exitCases.id })
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, s.actor.orgId),
        eq(exitCases.employmentId, row.employmentId),
        eq(exitCases.noticeUnserved, true),
        eq(exitCases.approvedLastDay, row.lastWorkingDay),
        inArray(exitCases.stage, ['approved', 'left']),
      ),
    )
    .limit(1);
  return !!found;
}

/**
 * The leaving month's run input as it would have been with the employment ended on the last working
 * day: the exit date set, and the loss of pay recorded for later days taken out (proration already
 * leaves them out).
 */
async function asEndedOn(
  s: ScopedSession,
  personId: string,
  paid: PaidMonth,
  lastDay: string,
): Promise<PaidMonth['input']> {
  let after = 0;
  if (paid.attendanceTo && paid.attendanceTo > lastDay) {
    const register = await lossOfPay(delegated(s, ['leave.export.read']), {
      from: addDays(lastDay, 1),
      to: paid.attendanceTo,
      personIds: [personId],
    });
    const later = (date: string) => date > lastDay && date <= paid.attendanceTo!;
    for (const d of register.days) if (later(d.workDate)) after += d.milliDays;
    for (const r of register.reversalsOfDays) if (later(r.originalWorkDate)) after -= r.milliDays;
  }
  const { time, employment } = paid.input;
  const less = (days: string) =>
    milliText(Math.max(0, Math.round(Number(days) * 1000) - Math.max(0, after)));
  return {
    ...paid.input,
    employment: { ...employment, exitDate: lastDay },
    time: {
      ...time,
      lopDays: less(time.lopDays),
      ...(time.workingDays
        ? {
            workingDays: {
              inPeriod: time.workingDays.inPeriod,
              employed: less(time.workingDays.employed),
            },
          }
        : {}),
    },
  };
}

export interface Gathered {
  preview: PersonPayPreview;
  input: SettlementInput | null;
  problems: string[];
  fingerprint: SettlementFingerprint;
  policy: SettlementPolicySettings;
  /** Earlier held months, with the payroll rows they came from. */
  held: (HeldSalary & { rowId: string; runId: string })[];
  /** Bonus-run rows (approved, not paid to the person) this settlement pays. */
  bonusRows: string[];
  /** Facts that did not stop the calculation but a reader must know (e.g. MINIMUM_WAGE_UNKNOWN). */
  warnings: string[];
  /** Recoveries taken from the asset register's approved exit clearance (no amount here). */
  assetRecoveries: AssetRecoveryRef[];
}

/**
 * A recovery the asset register decided (WP-54): it carries its clearance line, is never typed or
 * removed on the settlement, and its amount travels only inside the sealed input.
 */
export interface AssetRecoveryRef {
  code: string;
  label: string;
  clearanceId: string;
  lineId: string;
}

/** First day of this employment, a mover's earlier seat periods counted (WP-55). */
async function employmentStart(s: ScopedSession, employmentId: string): Promise<string | null> {
  const rows = await trustedSession(s)
    .tx.select({ start: employments.startDate })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        or(eq(employments.id, employmentId), eq(employments.continuedByEmploymentId, employmentId)),
      ),
    );
  return rows.map((r) => r.start).sort()[0] ?? null;
}

/**
 * The first day of the person's next employment after this one ended (a rehire), if there is one.
 * A second job running beside this one starts before its last day and does not count.
 */
async function laterEmploymentStart(
  s: ScopedSession,
  settlement: { personId: string; lastWorkingDay: string },
): Promise<string | null> {
  const [row] = await trustedSession(s)
    .tx.select({ start: employments.startDate })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.personId, settlement.personId),
        gt(employments.startDate, settlement.lastWorkingDay),
      ),
    )
    .orderBy(employments.startDate)
    .limit(1);
  return row?.start ?? null;
}

/**
 * Whether a clearance of that date belongs to the settlement's employment. The register has no
 * employment of its own, so a clearance belongs to the employment it is dated in: from its first
 * day (one of an earlier employment, settled then, is never taken again) until a later one starts
 * (a clearance dated after the last working day is still this one's).
 */
async function clearanceFilter(
  s: ScopedSession,
  settlement: { personId: string; employmentId: string; lastWorkingDay: string },
): Promise<(clearanceDate: string) => boolean> {
  const from = await employmentStart(s, settlement.employmentId);
  const before = await laterEmploymentStart(s, settlement);
  return (date) => (from === null || date >= from) && (before === null || date < before);
}

/**
 * The asset register's approved recoveries that belong to this employment, in line-id order. One
 * rule for the figures, the late lines, their recording and payroll's count.
 */
export async function employmentRecoveries(
  s: ScopedSession,
  settlement: { personId: string; employmentId: string; lastWorkingDay: string },
): Promise<AssetRecovery[]> {
  const belongs = await clearanceFilter(s, settlement);
  const lines = await assetRecoveriesFor(delegated(s, ['assets.recovery.read']), {
    personId: settlement.personId,
  });
  return lines
    .filter((l) => belongs(l.clearanceDate))
    .sort((a, b) => a.lineId.localeCompare(b.lineId));
}

/**
 * Whether this employment has an asset clearance (open or approved): from then on the register is
 * the only source of asset recoveries, and a typed one is refused (`addRecovery`) or, typed before
 * the clearance, blocks the settlement (`ASSET_RECOVERY_TWICE`) until one of the two is gone.
 */
export async function hasAssetClearance(
  s: ScopedSession,
  settlement: { personId: string; employmentId: string; lastWorkingDay: string },
): Promise<boolean> {
  const view = await clearanceView(delegated(s, ['assets.recovery.read']), settlement.personId);
  const belongs = await clearanceFilter(s, settlement);
  return view.clearance !== null && belongs(view.clearance.clearanceDate);
}

/** The recovery code of the n-th register line (lowercase letters, digits and `_`). */
export const assetRecoveryCode = (index: number): string => `asset_${index + 1}`;

const milliText = (milli: number): string => {
  const neg = milli < 0;
  const a = Math.abs(milli);
  const whole = (a - (a % 1000)) / 1000;
  const frac = String(a % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
};

/** The monthly minimum wage for the bonus ceiling; a missing order is a warning, never a silent zero. */
export function minimumWageOf(
  book: RuleBook,
  month: {
    periodFrom: string;
    state: string | null;
    minimumWage: { zone: string; skill: string } | null;
    /** A month paid before this product whose minimum wage cannot be said. */
    minimumWageUnknown?: boolean;
  },
  warnings: string[],
): bigint {
  if (month.minimumWageUnknown) {
    if (!warnings.includes('MINIMUM_WAGE_UNKNOWN')) warnings.push('MINIMUM_WAGE_UNKNOWN');
    return 0n;
  }
  const mw = minimumWageMonthly(book, {
    country: COUNTRY,
    date: month.periodFrom,
    state: month.state,
    zone: month.minimumWage?.zone ?? null,
    skill: month.minimumWage?.skill ?? null,
  });
  if (mw.kind === 'applies') return mw.amount;
  if (mw.kind === 'missing' && !warnings.includes('MINIMUM_WAGE_UNKNOWN'))
    warnings.push('MINIMUM_WAGE_UNKNOWN');
  return 0n;
}

export async function gatherFacts(
  s: ScopedSession,
  row: SettlementRow,
  book: RuleBook,
  /** `claim`: computing (takes and releases bonus claims); otherwise a read that writes nothing. */
  options: { claim?: boolean } = {},
): Promise<Gathered> {
  const d = delegated(s, READ_GRANTS);
  const lwd = row.lastWorkingDay;
  const policy = readSettlementPolicy(book, lwd);
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!row.payGroupId) problems.push('NO_PAY_GROUP');
  // Pay a person who stopped coming already got for the leaving month and any later one.
  const unserved = await leftWithoutNotice(s, row);
  const paid = unserved
    ? await paidMonthsFrom(d, { personId: row.personId, from: monthStart(lwd) })
    : [];
  const leavingPaid = paid.find((m) => m.periodFrom === monthStart(lwd));
  const preview: PersonPayPreview = row.payGroupId
    ? await previewPersonPay(d, {
        payGroupId: row.payGroupId,
        month: lwd.slice(0, 7),
        personId: row.personId,
        skipSources: [SETTLEMENT_SOURCE, BONUS_SOURCE],
        // Already paid: a supplementary run pays the settlement's items and no salary again.
        ...(leavingPaid ? { mode: 'one_off' as const } : {}),
      })
    : {
        input: null,
        problems: [],
        member: null,
        period: { from: monthStart(lwd), to: lwd, payDate: lwd },
        attendance: { periodId: null, closed: false, inSnapshot: false },
        sources: [],
        signature: '',
        policyVersionIds: [],
      };
  problems.push(...preview.problems);
  // Tax worked without the person's declaration is not a figure a settlement may carry.
  if (preview.declarationWithheld) problems.push('DECLARATION_WITHHELD');
  // Said, never blocking: payroll types a recovery for what the earlier payroll tool did not take.
  if (preview.leftOut) warnings.push('MONTHLY_DEDUCTIONS_LEFT_OUT');
  if (preview.member && preview.member.exitDate !== lwd) problems.push('EMPLOYMENT_NOT_ENDED');
  // The leaving month already computed in full by a locked run: the settlement cannot ride on it,
  // unless the person stopped coming and was paid for the days worked, when the settlement takes
  // that pay into account. Pay held there and not released has not reached them: release it first.
  const lockedFinal = unserved
    ? []
    : await wageHistory(d, {
        personIds: [row.personId],
        from: monthStart(lwd),
        to: monthStart(lwd),
      });
  // A month brought in from before this product has no run: its salary is left out of the figures
  // here (the preview does that) and everything else the settlement owes still goes ahead.
  if (lockedFinal.some((m) => m.runIds.length > 0) || paid.some((m) => m.unreleasedHold))
    problems.push('FINAL_MONTH_LOCKED');
  // Only what this settlement's own company paid stands for its leaving month: someone who moved
  // in that month may have had the other company's part brought in, and is paid here for this one.
  const ownFinal = await wageHistory(d, {
    legalEntityId: row.legalEntityId,
    personIds: [row.personId],
    from: monthStart(lwd),
    to: monthStart(lwd),
  });
  const finalBroughtIn = ownFinal.some((m) => m.runIds.length === 0 && m.openingVersionIds);
  // Of the leaving month, everything paid counts: the month is worked again as it should have been.
  // Of a later month only the salary does: a claim or an award paid there is the person's to keep.
  // A leaving month brought in was paid no salary by any run here, so it is not worked again.
  const reworked = finalBroughtIn ? undefined : leavingPaid;
  let paidSince = 0n;
  for (const m of paid) {
    if (m === reworked) paidSince += m.net;
    else {
      const rest = computeEmployee(book, withoutSalary(m.input), {
        taxCalculator: salaryTaxCalculator,
      });
      paidSince += m.net - rest.totals.net;
    }
  }
  const paidByRuns =
    paid.length > 0
      ? {
          net: paidSince,
          ...(reworked ? { asEnded: await asEndedOn(s, row.personId, reworked, lwd) } : {}),
        }
      : undefined;

  // Leave balances on the last working day.
  const balances = await balancesFor(d, { personId: row.personId, asOf: lwd });
  const leave: SettlementLeave[] = balances
    .filter((b) => b.tracked)
    .map((b) => ({
      code: b.code,
      label: b.name,
      balanceDays: milliText(b.balanceMilli > 0 ? b.balanceMilli : 0),
      encashable: policy.encashable.has(b.code.toUpperCase()),
      capDays: policy.capDays,
    }));

  // Pay held in earlier months and not released yet.
  const heldRows = await heldPayOf(d, { personId: row.personId });
  const held = heldRows
    .filter((h) => !h.releasedInRunId && h.periodFrom < monthStart(lwd))
    .map((h) => ({ periodFrom: h.periodFrom, net: h.net, rowId: h.rowId, runId: h.runId }));

  // Bonus wages of the accounting year so far (the final month is added by the calculation).
  let bonusMonths: BonusMonth[] | null = null;
  if (policy.settlementBonus) {
    const year = accountingYearOf(lwd, policy.bonusYearStartMonth);
    const paidRun = await s.tx
      .select({ id: bonusRunPeople.id })
      .from(bonusRunPeople)
      .innerJoin(bonusRuns, eq(bonusRuns.id, bonusRunPeople.runId))
      .where(
        and(
          eq(bonusRunPeople.orgId, s.actor.orgId),
          eq(bonusRunPeople.personId, row.personId),
          eq(bonusRuns.yearFrom, year.from),
          inArray(bonusRuns.status, ['approved', 'paid']),
        ),
      );
    if (paidRun.length === 0) {
      const months = await wageHistory(d, {
        personIds: [row.personId],
        from: year.from,
        // The calculation adds the final month from its own salary; one brought in pays none
        // here, so its wages come from the figures.
        to: finalBroughtIn ? lwd : addDays(monthStart(lwd), -1),
      });
      bonusMonths = months.map((m) => ({
        periodFrom: m.periodFrom,
        bonusWage: m.bonusWage,
        daysWorked: m.payableDays,
        minimumWageMonthly: minimumWageOf(book, m, warnings),
      }));
    }
  }

  // Bonus of an earlier year approved in a bonus run that has not reached the person: paid here
  // when this settlement holds (or, computing, takes) the row's claim (review 3: claims.ts). A row
  // another run or settlement has claimed (a held pay-month line, a locked run) is never carried.
  // A settlement that cannot go on (a problem blocks it, such as its final month already paid by a
  // locked run) takes no claim and gives up those it held: it could never pay them.
  const t = trustedSession(s);
  // Computing: every row this compute may take or give up, locked at once in id order.
  if (options.claim) await lockForSettlement(t, { settlementId: row.id, personId: row.personId });
  const blocked = problems.length > 0;
  const due = blocked
    ? []
    : await lockDueRows(t, { personIds: [row.personId], lock: !!options.claim });
  const carriedRows = await claimRows(
    t,
    due.map((d) => d.row),
    { kind: 'settlement', settlementId: row.id },
    options.claim ? { take: true, audit: { by: s, why: 'settlement_computed' } } : { take: false },
  );
  if (options.claim)
    await releaseSettlementClaims(
      t,
      row.id,
      carriedRows.map((r) => r.id),
      { by: s, why: 'settlement_not_carrying' },
    );
  const earlierBonus: EarlierBonus[] = [];
  const bonusRows: string[] = [];
  for (const person of carriedRows) {
    const run = due.find((d) => d.row.id === person.id)!;
    if (!person.resultEnc) continue;
    const o = await unsealJson<BonusOutcome & { exGratiaCategory: string }>(
      t,
      SEAL.bonusPerson,
      person.resultEnc,
    );
    earlierBonus.push({
      year: `${run.yearFrom.slice(0, 4)}-${run.yearTo.slice(2, 4)}`,
      bonus: o.bonus,
      exGratia: o.exGratia,
      rate: o.rateApplied,
      exGratiaCategory: o.exGratiaCategory || policy.policy.categories.exGratia,
    });
    bonusRows.push(person.id);
  }

  const recoveries = await s.tx
    .select()
    .from(settlementRecoveries)
    .where(
      and(
        eq(settlementRecoveries.orgId, s.actor.orgId),
        eq(settlementRecoveries.settlementId, row.id),
      ),
    );
  const recoveryList: SettlementRecovery[] = [];
  for (const r of recoveries)
    recoveryList.push({
      code: r.code,
      label: r.label,
      amount: BigInt(await unsealText(s, recoverySeal(r.id), r.amountEnc)),
      type: r.recoveryType,
    });

  // Approved recoveries of the asset register's exit clearance: read through a grant of their own,
  // never typed here (WP-54). A clearance approved after this compute makes the settlement stale.
  // Numbered in line-id order: the register's own order can tie, and the codes must not move.
  const assetLines = await employmentRecoveries(s, row);
  const assetRecoveries: AssetRecoveryRef[] = assetLines.map((a, index) => ({
    code: assetRecoveryCode(index),
    label: a.description,
    clearanceId: a.clearanceId,
    lineId: a.lineId,
  }));
  assetLines.forEach((a, index) =>
    recoveryList.push({
      code: assetRecoveryCode(index),
      label: a.description.slice(0, 80),
      amount: a.amountPaise,
      type: 'asset',
    }),
  );

  // One source of asset recoveries per person: never a typed one beside the register's clearance.
  const typedAsset = recoveries.some((r) => r.recoveryType === 'asset');
  const clearance = typedAsset ? await hasAssetClearance(s, row) : false;
  const twice = typedAsset && clearance;
  if (twice) problems.push('ASSET_RECOVERY_TWICE');

  const reason = (SEPARATION_REASONS as readonly string[]).includes(row.reason)
    ? (row.reason as SettlementInput['reason'])
    : 'resignation';
  const ruleVersions = ['gratuity', 'bonus', 'separation_tax', 'wages_definition'].flatMap(
    (key) => {
      try {
        return book.resolve(key, { date: lwd, scope: { country: COUNTRY } }).versionIds;
      } catch {
        return [];
      }
    },
  );
  const orgId = s.actor.orgId;
  const service = await serviceOf(
    s,
    { personId: row.personId, employmentId: row.employmentId },
    lwd,
  );
  const serviceFrom = service?.start;
  const gratuityPaid = service
    ? await gratuityPaidFor(s, { settlementId: row.id, chain: service.chain })
    : false;
  const fingerprint: SettlementFingerprint = {
    v: 1,
    pay: keyedHash(orgId, {
      preview: preview.signature,
      // The register conflict is the `assets` part's to report, not a change of pay.
      problems: problems.filter((p) => p !== 'ASSET_RECOVERY_TWICE'),
      serviceFrom,
      gratuityPaid,
      ...(paid.length > 0 ? { paid: paid.map((m) => [m.rowId, m.net]) } : {}),
    }),
    leave: keyedHash(orgId, leave),
    policy: keyedHash(orgId, { policy: policy.versionIds, rules: ruleVersions }),
    held: keyedHash(orgId, held),
    bonus: keyedHash(orgId, { bonusMonths, earlierBonus }),
    assets:
      assetLines.length > 0 || twice
        ? keyedHash(orgId, {
            lines: assetLines.map((a) => [a.clearanceId, a.lineId, a.amountPaise]),
            twice,
          })
        : undefined,
  };
  // The leaving month brought in with pay: the calculation pays none of it, so the bonus takes its
  // wage and days from the figures. A register may count more days than the month has (thirty for
  // February): held to the month.
  let finalMonthPaid: SettlementInput['finalMonthPaid'];
  if (ownFinal.some((m) => m.runIds.length === 0 && m.openingVersionIds && m.gross > 0n)) {
    const paid = bonusMonths?.find((m) => m.periodFrom === monthStart(lwd));
    if (paid) {
      const { year, month } = parseDate(lwd);
      const days = daysInMonth(year, month);
      finalMonthPaid = {
        bonusWage: paid.bonusWage,
        daysWorked: Number(paid.daysWorked) > days ? String(days) : paid.daysWorked,
      };
    }
  }

  const input: SettlementInput | null = preview.input
    ? {
        base: preview.input,
        serviceFrom,
        reason,
        lastWorkingDay: lwd,
        isFixedTerm: row.fixedTerm,
        notice: { requiredDays: row.noticeRequiredDays, servedDays: row.noticeServedDays },
        leave,
        bonusMonths,
        ...(finalMonthPaid ? { finalMonthPaid } : {}),
        heldSalary: held.map((h) => ({ periodFrom: h.periodFrom, net: h.net })),
        recoveries: recoveryList,
        policy: policy.policy,
        gratuityPaid,
        earlierBonus,
        ...(paidByRuns ? { paidByRuns } : {}),
      }
    : null;
  return {
    preview,
    input,
    problems,
    fingerprint,
    policy,
    held,
    bonusRows,
    warnings,
    assetRecoveries,
  };
}

/**
 * The pay-by date of a settlement: the `wage_payment` pack's working days after the last working
 * day (holidays of the legal entity and the policy's weekly off skipped); when the statute's
 * deadline does not cover the reason (resignation under the old Act), the policy's calendar days.
 */
export async function deadlineOf(
  s: ScopedSession,
  book: RuleBook,
  input: { lastWorkingDay: string; reason: string; legalEntityId: string },
): Promise<{ dueOn: string; rule: string }> {
  const lwd = input.lastWorkingDay;
  const policy = readSettlementPolicy(book, lwd);
  const r = book.resolve('wage_payment', { date: lwd, scope: { country: COUNTRY } });
  const days = Number(
    r.count('final_settlement_working_days').n / r.count('final_settlement_working_days').d,
  );
  const covered = input.reason !== 'resignation' || r.boolean('final_settlement_on_resignation');
  if (!covered) return { dueOn: addDays(lwd, policy.resignationDays), rule: 'policy_days' };
  const holidays = await holidaysFor(s, {
    from: lwd,
    to: addDays(lwd, 60),
    legalEntityId: input.legalEntityId,
    locationId: null,
    stateCode: null,
  });
  return {
    dueOn: workingDaysAfter(lwd, days, policy.weeklyOff, new Set(holidays.map((h) => h.date))),
    rule: 'wage_payment',
  };
}
