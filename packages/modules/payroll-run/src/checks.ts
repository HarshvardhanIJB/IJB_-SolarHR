import { and, eq, gte, inArray, isNull, notExists, or } from '@solarhr/db/orm';
import {
  employments,
  orgs,
  payrollAdjustments,
  payrollHolds,
  payrollRunPeople,
  payrollRuns,
  people,
  personDetails,
  rulePacks,
  users,
} from '@solarhr/db';
import { getFieldCipher, type ScopedSession } from '@solarhr/core';
import { absenceFindings, owedDays, type AbsenceCheckKey } from './absence-checks';
import { joiningDeclarationYears } from '@solarhr/module-onboarding';
import { computeCompleteness } from '@solarhr/module-people';
import { fromJson, type EmployeeResult } from '@solarhr/payroll';
import { COUNTRY, SEAL } from './constants';
import { afterExitBasis, currentFingerprint, paidElsewhere } from './compute';
import { delegated, namesOf, require_, today } from './context';
import {
  attendancePeriodOf,
  compensationOf,
  declaredForYear,
  loadMembers,
  loadRun,
} from './gather';
import { taxDeclarationSource } from './declarations';
import { openingStandings } from './opening-facts';
import { policyBook } from './policy';
import { payrollRunPermissions as p } from './permissions';
import { paysRelease } from './release-check';
import { runsResource } from './resources';
import { listPayrollInputSources, type HeldElsewhere } from './sources';
import { leftOutOnPurpose, monthPaidBy, withAbsenceReasons } from './supplementary';
import { monthOf, staleFindings, type Fingerprint } from './pure';

/*
 * Pre-run checks, listed in plain words with the people concerned and where each is fixed. A
 * blocking check stops the run leaving draft, unless the person it names is left out of the run or
 * held with a reason. Warnings are shown and never hidden. Nothing here carries an amount.
 */

export type CheckKey =
  | 'attendance_open'
  | 'attendance_reopened'
  | 'not_computed'
  | 'compute_failed'
  | 'stale'
  | 'incomplete_people'
  | 'no_pay'
  | 'engine_blocked'
  | 'pending_adjustments'
  | 'pending_holds'
  | 'unverified_rules'
  | 'joiners'
  | 'leavers'
  | 'old_tax_declaration'
  // Pay and tax of months paid before this product paid them.
  | 'opening_pay_missing'
  | 'opening_pay_gap'
  | 'opening_pay_month_paid'
  | 'opening_pay_confirm'
  | 'not_in_attendance'
  // WP-39: people paid after they left.
  | 'after_exit'
  | 'after_exit_no_pan'
  | 'after_exit_no_sign_in'
  // Held pay released here to someone its payslip would not reach.
  | 'release_reaches_no_one'
  // Tax first year: months the person's pay group locked without them, counted as months of no pay.
  | 'tax_nil_months'
  // Absent without notice: how this month is paid, as approved.
  | AbsenceCheckKey
  // Another locked run of the month has already paid them.
  | 'month_already_paid'
  // After an absence: months of it nothing has paid yet.
  | 'absence_owed'
  // Everyone is left out: there is nothing to send, lock or pay.
  | 'nobody'
  // A supplementary run leaves out someone the month still owes.
  | 'left_unpaid'
  // A supplementary run pays someone who had been left out on purpose.
  | 'left_out_paid'
  // A claim or a recovery of someone here is held by another unfinished run.
  | 'held_by_other_run';

export type CheckLink =
  | { kind: 'attendance_period'; periodId: string }
  | { kind: 'person'; section: 'record' | 'pay' }
  | { kind: 'adjustments' }
  | { kind: 'holds' }
  | { kind: 'opening_pay' }
  | { kind: 'compute' }
  /** The other run that holds something of each person, by person id. */
  | { kind: 'run'; runs: Record<string, string> }
  /** Each person's absence case, by person id. */
  | { kind: 'absence'; cases: Record<string, string> };

export interface CheckItem {
  personId: string | null;
  personName: string;
  /** A stable key the screen turns into words: a completeness item, a problem or an engine issue code. */
  detail: string | null;
}

export interface Check {
  key: CheckKey;
  severity: 'blocking' | 'warning' | 'info';
  items: CheckItem[];
  /** How many people (or things) the check concerns when it does not list them. */
  count: number;
  /** The rules a check is about, by their names (only the unverified-rules check names any). */
  rules: string[];
  link: CheckLink;
}

export interface RunChecks {
  checks: Check[];
  blocking: number;
  warnings: number;
  canSend: boolean;
}

const item = (
  personId: string | null,
  names: Map<string, string>,
  detail: string | null = null,
): CheckItem => ({
  personId,
  personName: personId ? (names.get(personId) ?? '') : '',
  detail,
});

/** The names of the rules the computed run used that are not yet verified, read from the sealed totals (names only). */
async function unverifiedRuleNames(s: ScopedSession, totalsEnc: string | null): Promise<string[]> {
  if (!totalsEnc) return [];
  const cipher = getFieldCipher();
  const stored = fromJson<{ unverifiedPacks?: string[] }>(
    await cipher.decrypt(totalsEnc, { orgId: s.actor.orgId, purpose: SEAL.totals }),
  );
  const keys = stored.unverifiedPacks ?? [];
  if (keys.length === 0) return [];
  const packs = await s.tx
    .select({ key: rulePacks.key, label: rulePacks.label })
    .from(rulePacks)
    .where(and(eq(rulePacks.orgId, s.actor.orgId), inArray(rulePacks.key, keys)));
  const labels = new Map(packs.map((x) => [x.key, x.label]));
  return keys
    .map((k) => labels.get(k) ?? '')
    .filter((x) => x !== '')
    .sort();
}

/** The income-tax pack's tax year in force on a date (the run's pay date); null when none is. */
async function taxYearOn(s: ScopedSession, date: string) {
  try {
    const r = (await policyBook(s)).resolve('income_tax', { date, scope: { country: COUNTRY } });
    return {
      start: r.date('tax_year_start'),
      end: r.date('tax_year_end'),
      label: r.text('tax_year'),
    };
  } catch {
    return null;
  }
}

/** What the input sources say other unfinished runs hold for these people, with each run named. */
async function heldByOtherRuns(
  s: ScopedSession,
  run: typeof payrollRuns.$inferSelect,
  personIds: string[],
): Promise<(HeldElsewhere & { holder: string })[]> {
  if (personIds.length === 0) return [];
  const asked = {
    id: run.id,
    kind: run.kind as 'regular' | 'supplementary' | 'off_cycle',
    legalEntityId: run.legalEntityId,
    periodFrom: run.periodFrom,
    periodTo: run.periodTo,
    payDate: run.payDate,
  };
  const found: HeldElsewhere[] = [];
  for (const source of listPayrollInputSources())
    found.push(...((await source.heldElsewhere?.(s, { run: asked, personIds })) ?? []));
  if (found.length === 0) return [];
  const others = await s.tx
    .select()
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        inArray(
          payrollRuns.id,
          found.map((h) => h.runId),
        ),
      ),
    );
  const month = new Intl.DateTimeFormat('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const words = new Map(
    others.map((o) => [
      o.id,
      `the ${o.kind === 'regular' ? 'regular' : 'supplementary'} run of ${month.format(
        new Date(`${o.periodFrom}T00:00:00Z`),
      )}${o.label ? ` (${o.label})` : ''}`,
    ]),
  );
  return found.map((h) => ({ ...h, holder: words.get(h.runId) ?? 'another run' }));
}

/** The checks of a run. Needs `payroll.run.read`; no figure is returned. */
export async function runChecks(s: ScopedSession, input: { runId: string }): Promise<RunChecks> {
  require_(s, p['payroll.run.read']);
  const run = await s.get(runsResource, input.runId);
  const rows = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)));
  const names = await namesOf(
    s,
    rows.map((r) => r.personId),
  );
  const checks: Check[] = [];
  const draft = run.status === 'draft';
  const out = (c: Omit<Check, 'rules'> & { rules?: string[] }) => {
    if (c.count > 0 || c.items.length > 0) checks.push({ ...c, rules: c.rules ?? [] });
  };
  const live = rows.filter((r) => r.state === 'included' && r.mode !== 'release');
  const counted = rows.filter((r) => r.state !== 'excluded' && r.mode !== 'release');

  if (run.status !== 'locked' && run.status !== 'paid') {
    const twice = await paidElsewhere(s, run, rows);
    out({
      key: 'month_already_paid',
      severity: 'blocking',
      items: twice.map((id) => item(id, names)),
      count: 0,
      link: { kind: 'person', section: 'pay' },
    });
  }

  // A regular run may be locked with nobody in it: it is what lets a supplementary run follow.
  if (run.kind === 'supplementary' && rows.every((r) => r.state === 'excluded'))
    out({
      key: 'nobody',
      severity: draft ? 'blocking' : 'info',
      items: [],
      count: 1,
      link: { kind: 'compute' },
    });

  // Nobody is paid by being listed: whoever verifies or approves is told who the month still owes.
  if (run.kind === 'supplementary') {
    const listed = rows.filter((r) => r.state === 'excluded' && r.mode === 'full');
    const paid = await monthPaidBy(
      s,
      run,
      listed.map((r) => r.personId),
    );
    out({
      key: 'left_unpaid',
      severity: 'warning',
      items: listed.filter((r) => !paid.has(r.personId)).map((r) => item(r.personId, names)),
      count: 0,
      link: { kind: 'person', section: 'pay' },
    });
    // In the run with nobody having decided to include them: a draft from before they were listed.
    const why = await leftOutOnPurpose(
      s,
      run,
      live.filter((r) => r.mode === 'full').map((r) => r.personId),
    );
    out({
      key: 'left_out_paid',
      severity: 'warning',
      items: [...(await withAbsenceReasons(s, run.periodFrom, why))].map(([personId, words]) =>
        item(personId, names, words),
      ),
      count: 0,
      link: { kind: 'person', section: 'pay' },
    });
  }

  // A claim or a recovery another unfinished run holds is left out of this one without a word.
  if (run.kind !== 'off_cycle' && run.status !== 'locked' && run.status !== 'paid') {
    const held = await heldByOtherRuns(
      s,
      run,
      live.filter((r) => r.mode === 'full' && !r.afterExit).map((r) => r.personId),
    );
    out({
      key: 'held_by_other_run',
      severity: 'warning',
      items: held.map((h) => item(h.personId, names, `${h.what}: held by ${h.holder}`)),
      count: 0,
      link: { kind: 'run', runs: Object.fromEntries(held.map((h) => [h.personId, h.runId])) },
    });
  }

  if (run.kind !== 'off_cycle') {
    const absent = await absenceFindings(s, run, rows);
    for (const key of [
      'absence_pay_choice',
      'absence_pay_waiting',
      'absence_days_undecided',
      'absence_leave_out',
      'absence_held',
    ] as const) {
      const mine = absent.filter((a) => a.key === key);
      out({
        key,
        severity: draft ? 'blocking' : 'info',
        items: mine.map((a) =>
          item(a.personId, names, a.days ? `No attendance record: ${a.days.join(', ')}` : null),
        ),
        count: 0,
        link: {
          kind: 'absence',
          cases: Object.fromEntries(mine.map((a) => [a.personId, a.caseId])),
        },
      });
    }
    const owed = await owedDays(s, run, rows);
    // A leaver warned of here is in none of the run's rows.
    for (const [id, name] of await namesOf(
      s,
      owed.map((o) => o.personId).filter((id) => !names.has(id)),
    ))
      names.set(id, name);
    const monthWords = new Intl.DateTimeFormat('en-IN', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    const dayWords = new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
    const day = (date: string) => dayWords.format(new Date(`${date}T00:00:00Z`));
    out({
      key: 'absence_owed',
      severity: 'warning',
      items: owed.map((o) =>
        item(
          o.personId,
          names,
          `${monthWords.format(new Date(`${o.month}T00:00:00Z`))}: ${
            o.state === 'not_run'
              ? 'its pay run has still to be locked'
              : o.state === 'owed'
                ? `${o.days} paid days from ${day(o.from)} to ${day(o.to)}, not paid: left out of the locked run`
                : o.noRun
                  ? 'not known (no pay run can be named for them)'
                  : o.unknown > 0
                    ? `not known (${o.unknown} days with no attendance record)`
                    : 'not known (no close record for the person)'
          }`,
        ),
      ),
      count: 0,
      link: {
        kind: 'absence',
        cases: Object.fromEntries(owed.map((o) => [o.personId, o.caseId])),
      },
    });
  }

  // Attendance: closed, and not reopened since the last compute.
  if (run.kind !== 'off_cycle') {
    const period = await attendancePeriodOf(s, run);
    if (period) {
      const computedBefore = run.snapshotVersion !== null;
      const closed = period.status === 'closed';
      if (!closed || (computedBefore && period.currentVersion !== run.snapshotVersion)) {
        out({
          key: computedBefore ? 'attendance_reopened' : 'attendance_open',
          severity: draft ? 'blocking' : 'info',
          items: [],
          count: 1,
          link: { kind: 'attendance_period', periodId: period.id },
        });
      }
    }
  }

  // Held pay released to someone who has left and whose sign-in is closed: it is opened again for
  // them when the run is paid, and they are told at their own address. With no sign-in at all, or no
  // personal email on record, the payslip reaches no one by itself. Someone who still works here is
  // not meant: their payslips go the usual way.
  const released = rows.filter(paysRelease).map((r) => r.personId);
  const asOf = released.length ? await today(s) : null;
  const reach = asOf
    ? await s.tx
        .select({ personId: people.id, status: users.status, email: personDetails.personalEmail })
        .from(people)
        .leftJoin(users, eq(users.id, people.userId))
        .leftJoin(personDetails, eq(personDetails.personId, people.id))
        .where(
          and(
            eq(people.orgId, s.actor.orgId),
            inArray(people.id, released),
            notExists(
              s.tx
                .select({ id: employments.id })
                .from(employments)
                .where(
                  and(
                    eq(employments.personId, people.id),
                    or(isNull(employments.endDate), gte(employments.endDate, asOf)),
                  ),
                ),
            ),
          ),
        )
    : [];
  out({
    key: 'release_reaches_no_one',
    severity: 'warning',
    items: reach
      .filter((r) => r.status !== 'active' && (r.status === null || !r.email?.trim()))
      .map((r) => item(r.personId, names)),
    count: 0,
    link: { kind: 'person', section: 'record' },
  });

  // People: completeness and pay set-up, for those still in the calculation.
  const members = await loadMembers(s, run);
  const memberOf = new Map(members.map((m) => [m.personId, m]));
  // People paid after they left (WP-39): what the compute reads for them, and their record.
  const former = live.filter((r) => r.afterExit);
  if (draft) {
    const completeness = await computeCompleteness(
      s,
      live.filter((r) => !r.afterExit).map((r) => r.personId),
    );
    // A former employee's record counts too: payment needs a bank account (blocking); with no PAN
    // the higher tax rule applies (a warning, below).
    const formerRecord = await computeCompleteness(
      s,
      former.map((r) => r.personId),
      { includeExited: true },
    );
    out({
      key: 'incomplete_people',
      severity: 'blocking',
      items: [
        ...live
          .filter((r) => !r.afterExit)
          .flatMap((r) =>
            (completeness.get(r.personId)?.blocking ?? []).map((k) => item(r.personId, names, k)),
          ),
        ...former
          .filter((r) => formerRecord.get(r.personId)?.missing.includes('bankAccount'))
          .map((r) => item(r.personId, names, 'bankAccount')),
      ],
      count: 0,
      link: { kind: 'person', section: 'record' },
    });
    out({
      key: 'after_exit_no_pan',
      severity: 'warning',
      items: former
        .filter((r) => formerRecord.get(r.personId)?.missing.includes('pan'))
        .map((r) => item(r.personId, names, 'pan')),
      count: 0,
      link: { kind: 'person', section: 'record' },
    });
    // Who cannot open their payment advice themselves (no sign-in linked to them now, or one that is
    // disabled): the advice must reach them by hand (review of 7171b89).
    const signIns = former.length
      ? await s.tx
          .select({ personId: people.id, status: users.status })
          .from(people)
          .leftJoin(users, eq(users.id, people.userId))
          .where(
            and(
              eq(people.orgId, s.actor.orgId),
              inArray(
                people.id,
                former.map((r) => r.personId),
              ),
            ),
          )
      : [];
    out({
      key: 'after_exit_no_sign_in',
      severity: 'warning',
      items: former
        .filter((r) => signIns.find((x) => x.personId === r.personId)?.status !== 'active')
        .map((r) => item(r.personId, names)),
      count: 0,
      link: { kind: 'person', section: 'record' },
    });
    const noPay: CheckItem[] = [];
    for (const r of live) {
      if (r.afterExit) continue;
      const m = memberOf.get(r.personId);
      if (!m) continue;
      const comp = await compensationOf(s, run, m.employmentId);
      for (const problem of comp.problems) noPay.push(item(r.personId, names, problem));
    }
    const basis = await afterExitBasis(s, run, former, memberOf);
    for (const r of former)
      for (const problem of basis.get(r.personId)?.problems ?? [])
        noPay.push(item(r.personId, names, problem));
    out({
      key: 'no_pay',
      severity: 'blocking',
      items: noPay,
      count: 0,
      link: { kind: 'person', section: 'pay' },
    });

    const pendingAdj = await s.tx
      .select({ personId: payrollAdjustments.personId })
      .from(payrollAdjustments)
      .where(and(eq(payrollAdjustments.runId, run.id), eq(payrollAdjustments.status, 'pending')));
    out({
      key: 'pending_adjustments',
      severity: 'blocking',
      items: pendingAdj.map((a) => item(a.personId, names)),
      count: 0,
      link: { kind: 'adjustments' },
    });
    const pendingHolds = await s.tx
      .select({ personId: payrollHolds.personId })
      .from(payrollHolds)
      .where(and(eq(payrollHolds.runId, run.id), eq(payrollHolds.status, 'pending')));
    out({
      key: 'pending_holds',
      severity: 'blocking',
      items: pendingHolds.map((h) => item(h.personId, names)),
      count: 0,
      link: { kind: 'holds' },
    });
  }

  // Paid after they left (information: one-off items only, no days).
  out({
    key: 'after_exit',
    severity: 'info',
    items: counted.filter((r) => r.afterExit).map((r) => item(r.personId, names)),
    count: 0,
    link: { kind: 'person', section: 'record' },
  });

  // Joiners and leavers in the period (information: they are prorated).
  out({
    key: 'joiners',
    severity: 'info',
    items: counted
      .filter((r) => {
        const m = memberOf.get(r.personId);
        return !!m && m.joiningDate > run.periodFrom && m.joiningDate <= run.periodTo;
      })
      .map((r) => item(r.personId, names)),
    count: 0,
    link: { kind: 'person', section: 'record' },
  });
  out({
    key: 'leavers',
    severity: 'info',
    items: counted
      .filter((r) => {
        const m = memberOf.get(r.personId);
        return (
          !!m && m.exitDate !== null && m.exitDate >= run.periodFrom && m.exitDate <= run.periodTo
        );
      })
      .map((r) => item(r.personId, names)),
    count: 0,
    link: { kind: 'person', section: 'record' },
  });

  // A joining tax declaration from an earlier tax year is not used in this one (an earlier employer's
  // pay, the declared heads, the regime): the default regime and nothing declared apply until the
  // person declares for this year. Each person is named with the year their declaration is for.
  const runYear = await taxYearOn(s, run.payDate);
  if (runYear) {
    const years = await joiningDeclarationYears(
      delegated(s, ['onboarding.case.read']),
      // WP-39: not someone paid after they left. They can no longer declare, and the tax of a payment
      // after exit is the payment year's: the regime that year's last run used, else the default.
      live.filter((r) => !r.afterExit).map((r) => r.personId),
    );
    // Someone who has declared for this year is not named, whatever their joining declaration says.
    const source = taxDeclarationSource();
    const covered =
      source && runYear.label !== null
        ? await source.coveredPeople(s, {
            personIds: [...years.keys()],
            taxYear: { start: runYear.start, label: runYear.label },
          })
        : new Set<string>();
    out({
      key: 'old_tax_declaration',
      severity: 'warning',
      items: live
        .filter((r) => !r.afterExit)
        .filter((r) => years.has(r.personId) && !declaredForYear(years.get(r.personId)!, runYear))
        .filter((r) => !covered.has(r.personId))
        .map((r) => item(r.personId, names, years.get(r.personId)?.label ?? null)),
      count: 0,
      link: { kind: 'person', section: 'pay' },
    });
  }

  // Months paid before this product paid them (approved opening figures): tax is never worked out
  // on part of a year. Holding a person does not lift it (a hold is released later, and no tax was
  // worked for that row). A person the product has already taxed this year is named, not stopped.
  if (draft && runYear) {
    const ask = { taxYear: runYear, runMonth: monthOf(run.periodFrom) };
    const standings = new Map([
      ...(await openingStandings(s, {
        ...ask,
        personIds: counted.filter((r) => !r.afterExit).map((r) => r.personId),
      })),
      ...(await openingStandings(s, {
        ...ask,
        personIds: former.map((r) => r.personId),
        ownEntity: run.legalEntityId,
      })),
    ]);
    for (const [key, state, severity] of [
      ['opening_pay_missing', 'missing', 'blocking'],
      ['opening_pay_gap', 'gap', 'warning'],
    ] as const)
      out({
        key,
        severity,
        items: counted.flatMap((r) => {
          const found = standings.get(r.personId);
          if (!found || found.withheld || found.standing.state !== state) return [];
          return [item(r.personId, names, found.standing.missing.join(','))];
        }),
        count: 0,
        link: { kind: 'opening_pay' },
      });
    // Months a locked run left them out of before this product first paid them: counted as
    // nothing paid, and named so that whoever prepares the run can confirm it.
    out({
      key: 'opening_pay_confirm',
      severity: 'warning',
      items: counted.flatMap((r) => {
        const found = standings.get(r.personId);
        const confirm = found && !found.withheld ? found.standing.confirm : undefined;
        return confirm ? [item(r.personId, names, confirm.join(','))] : [];
      }),
      count: 0,
      link: { kind: 'opening_pay' },
    });
    // Figures were brought in for this very month: where they show pay, it is not paid again.
    out({
      key: 'opening_pay_month_paid',
      severity: 'warning',
      items: counted.flatMap((r) => {
        const found = r.afterExit ? undefined : standings.get(r.personId);
        const here = found?.covers.some(
          (c) =>
            c.kind === 'figures' &&
            c.legalEntityId === run.legalEntityId &&
            c.months.includes(monthOf(run.periodFrom)),
        );
        return here ? [item(r.personId, names)] : [];
      }),
      count: 0,
      link: { kind: 'opening_pay' },
    });
  }

  // Compute state.
  if (draft) {
    if (run.computeState === 'failed')
      out({
        key: 'compute_failed',
        severity: 'blocking',
        items: [],
        count: 1,
        link: { kind: 'compute' },
      });
    else if (run.computeState === 'idle')
      out({
        key: 'not_computed',
        severity: 'blocking',
        items: [],
        count: 1,
        link: { kind: 'compute' },
      });
    else if (run.computeState === 'done') {
      const findings = staleFindings(
        run.fingerprint as unknown as Fingerprint,
        await currentFingerprint(s, run),
      );
      if (findings.length > 0)
        out({
          key: 'stale',
          severity: 'blocking',
          items: [],
          count: findings.length,
          link: { kind: 'compute' },
        });
    }
  }

  // What the engine says about each person (codes only).
  if (run.computeState === 'done' || !draft) {
    const cipher = getFieldCipher();
    const blocked: CheckItem[] = [];
    for (const r of counted.filter((x) => x.resultStatus === 'blocked')) {
      // Held pay is left out here, except where the tax declaration was refused: a hold is released
      // later, and no tax was ever worked out for it.
      const refused = ['DECLARATION_WITHHELD', 'OPENING_PAY_WITHHELD'];
      if (r.state === 'held' && !r.issueCodes.some((c) => refused.includes(c))) continue;
      let code = r.issueCodes[0] ?? 'INTERNAL_ERROR';
      if (r.resultEnc) {
        const result = fromJson<EmployeeResult>(
          await cipher.decrypt(r.resultEnc, { orgId: s.actor.orgId, purpose: SEAL.result }),
        );
        code = result.issues.find((i) => i.severity === 'blocking')?.code ?? code;
      }
      blocked.push(item(r.personId, names, code));
    }
    // A person who has no input at all has already been named by the checks above.
    const named = new Set(
      checks
        .filter(
          (c) =>
            c.key === 'no_pay' || c.key === 'incomplete_people' || c.key === 'opening_pay_missing',
        )
        .flatMap((c) => c.items.map((i) => i.personId)),
    );
    out({
      key: 'engine_blocked',
      severity: 'blocking',
      items: blocked.filter((b) => !named.has(b.personId) || run.status !== 'draft'),
      count: 0,
      link: { kind: 'person', section: 'pay' },
    });
    // A real site (set up through the setup screen) does not let a run leave draft on rules nobody
    // has verified; tests and the demo leave the setting off, where this stays a warning.
    const [org] = await s.tx
      .select({ strict: orgs.requireVerifiedRules })
      .from(orgs)
      .where(eq(orgs.id, s.actor.orgId));
    out({
      key: 'unverified_rules',
      severity: org?.strict && draft ? 'blocking' : 'warning',
      items: [],
      count: counted.filter((r) => r.issueCodes.includes('RULE_UNVERIFIED')).length,
      rules: await unverifiedRuleNames(s, run.totalsEnc),
      link: { kind: 'compute' },
    });
    // Months counted for tax as months of no pay, named per person, so a lower HRA exemption is
    // explained (the month's run locked without them).
    const nil: CheckItem[] = [];
    for (const r of counted.filter((x) => x.issueCodes.includes('TAX_NIL_PAY_MONTH'))) {
      if (!r.resultEnc) continue;
      const result = fromJson<EmployeeResult>(
        await cipher.decrypt(r.resultEnc, { orgId: s.actor.orgId, purpose: SEAL.result }),
      );
      const months = result.issues.find((i) => i.code === 'TAX_NIL_PAY_MONTH')?.params.months;
      if (months) nil.push(item(r.personId, names, months));
    }
    out({
      key: 'tax_nil_months',
      severity: 'info',
      items: nil,
      count: 0,
      link: { kind: 'person', section: 'pay' },
    });
  }

  // People who are in the run but not in the attendance snapshot.
  const noTime =
    run.kind !== 'off_cycle'
      ? counted.filter((r) => r.mode === 'full' && memberOf.has(r.personId))
      : [];
  void noTime;

  const blocking = checks.filter((c) => c.severity === 'blocking').length;
  const warnings = checks.filter((c) => c.severity === 'warning').length;
  return { checks, blocking, warnings, canSend: draft && blocking === 0 };
}

/** Throws unless the run has no blocking check. Used before a run is sent for checking. */
export async function assertNoBlocking(s: ScopedSession, runId: string): Promise<void> {
  const result = await runChecks(s, { runId });
  if (!result.canSend) {
    const { ConflictError } = await import('@solarhr/core');
    throw new ConflictError('errors.payrollRun.blockingChecks');
  }
}

export { loadRun };
