import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  lte,
  notExists,
  or,
  sql,
} from '@solarhr/db/orm';
import {
  attendanceHolidayClaims,
  auditLog,
  leaveCreditNotices,
  leaveLedgerEntries,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  DomainError,
  ValidationError,
  hasPermission,
  notify,
  type ScopedSession,
} from '@solarhr/core';
import {
  exportHolidayWorkClaims,
  holidayWorkClaims,
  loadDirectory,
} from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { AUDIT } from './constants';
import { leaveEvents } from './events';
import { listLeaveTypes } from './leave-types';
import { ledgerLines, postLedgerEntry } from './ledger';
import { leavePermissions as p } from './permissions';
import { notifyHr } from './notify-hr';
import { orgToday, trustedSession } from './person';
import { policyBook, readLeavePolicy } from './policy';
import { readLeaveSettings } from './settings';
import {
  addDays,
  compOffExpiry,
  compOffMilli,
  creditRemainders,
  daysBetween,
  formatDays,
  isDate,
  MILLI_PER_DAY,
  readTypeRules,
} from './pure';

/*
 * Compensatory off (LVE-05). Approved holiday-work claims whose outcome is a compensatory day off
 * (attendance's `exportHolidayWorkClaims`) become one credit each in the compensatory-off ledger,
 * once per claim, with an expiry from policy counted from the day the claim was approved. A job
 * tells the employee before the days lapse and then expires what is unused.
 */

export interface CompOffSyncSummary {
  claims: number;
  credited: number;
  alreadyCredited: number;
  skipped: number;
}

/** How far back the nightly job looks for approved claims to credit. */
export const COMP_OFF_LOOKBACK_DAYS = 120;

export async function syncCompOffCredits(
  s: ScopedSession,
  input: { from: string; to: string },
  options: { now?: Date } = {},
): Promise<CompOffSyncSummary> {
  if (!hasPermission(s.actor, p['leave.accrual.run'])) throw new AccessDeniedError();
  if (!isDate(input.from) || !isDate(input.to) || input.to < input.from) {
    throw new ValidationError('errors.leave.badRange');
  }
  const t = trustedSession(s);
  const today = await orgToday(s, options.now ?? clockNow());
  const summary: CompOffSyncSummary = { claims: 0, credited: 0, alreadyCredited: 0, skipped: 0 };
  const type = (await listLeaveTypes(t, { asOf: today })).find(
    (x) => x.category === 'comp_off' && x.version,
  );
  if (!type) return summary;
  const exported = await exportHolidayWorkClaims(t, input);
  // Worked minutes are on the claim; read them only when the type sets bands by hours.
  const minutes = new Map<string, number>(
    exported.compOffCredits.length === 0 || !readTypeRules(type.version!.rules).compOff
      ? []
      : (await holidayWorkClaims(t, { ...input, status: ['approved'] })).map((c) => [
          c.id,
          c.workedMinutes,
        ]),
  );
  summary.claims = exported.compOffCredits.length;
  if (summary.claims === 0) return summary;
  const book = await policyBook(t);
  const ids = [...new Set(exported.compOffCredits.map((c) => c.personId))];
  const dates = exported.compOffCredits.map((c) => c.workDate).sort();
  const directory = await loadDirectory(t, ids, dates[0]!, dates[dates.length - 1]!);
  for (const credit of exported.compOffCredits) {
    const grantedOn = credit.grantedOn ?? credit.workDate;
    const seat = directory.seatOf(credit.personId, credit.workDate);
    const policy = readLeavePolicy(book, {
      gradeCode: seat?.gradeCode ?? null,
      typeCode: type.code,
      date: grantedOn,
    });
    if (!policy) {
      summary.skipped += 1;
      continue;
    }
    const rules = readTypeRules(type.version!.rules).compOff;
    const milliDays = rules
      ? compOffMilli(minutes.get(credit.claimId) ?? 0, rules.bands)
      : MILLI_PER_DAY;
    if (milliDays === 0) {
      summary.skipped += 1;
      continue;
    }
    const expiresOn = compOffExpiry({
      workDate: credit.workDate,
      approvedOn: grantedOn,
      validityDays: policy.compOffValidityDays,
      validFrom: rules?.validFrom ?? 'approval',
    });
    const posted = await postLedgerEntry(t, {
      personId: credit.personId,
      leaveTypeId: type.id,
      kind: 'credit',
      milliDays,
      effectiveOn: grantedOn,
      expiresOn,
      sourceType: 'comp_off',
      sourceId: credit.claimId,
      idempotencyKey: `comp_off:${credit.claimId}`,
      explanation: [
        {
          code: 'comp_off.credit',
          params: { workDate: credit.workDate, dayKind: credit.dayKind, grantedOn, expiresOn },
          versionIds: policy.versionIds,
        },
      ],
      versionIds: policy.versionIds,
      legalEntityId: seat?.legalEntityId ?? null,
      departmentId: seat?.departmentId ?? null,
      createdBy: null,
    });
    if (posted.duplicate) summary.alreadyCredited += 1;
    else summary.credited += 1;
  }
  return summary;
}

export interface CompOffExpirySummary {
  expired: number;
  noticesSent: number;
}

async function tell(
  t: ScopedSession,
  personId: string,
  event:
    | typeof leaveEvents.compOffExpiring
    | typeof leaveEvents.compOffExpired
    | typeof leaveEvents.rotationExpiring
    | typeof leaveEvents.rotationExpired,
  expiresOn: string,
  milli: number,
): Promise<boolean> {
  const [person] = await t.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, t.actor.orgId), eq(people.id, personId)));
  if (!person?.userId) return false;
  try {
    await notify(t, {
      event,
      recipients: [person.userId],
      vars: { expiresOn, days: formatDays(milli) },
      link: { path: '/staff/leave' },
    });
    return true;
  } catch (error) {
    if (error instanceof DomainError) return false;
    throw error;
  }
}

/**
 * Tells people their compensatory days are about to lapse (once per credit, `comp_off_notice_days`
 * ahead, from policy) and expires what is unused once the expiry date has passed. Idempotent.
 */
export async function runCompOffExpiry(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<CompOffExpirySummary> {
  if (!hasPermission(s.actor, p['leave.accrual.run'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s, options.now ?? clockNow());
  const summary: CompOffExpirySummary = { expired: 0, noticesSent: 0 };
  const holders = await t.tx
    .selectDistinct({
      personId: leaveLedgerEntries.personId,
      typeId: leaveLedgerEntries.leaveTypeId,
    })
    .from(leaveLedgerEntries)
    .where(
      and(eq(leaveLedgerEntries.orgId, s.actor.orgId), isNotNull(leaveLedgerEntries.expiresOn)),
    );
  if (holders.length === 0) return summary;
  const types = await listLeaveTypes(t, { asOf: today });
  const book = await policyBook(t);
  const directory = await loadDirectory(
    t,
    [...new Set(holders.map((h) => h.personId))],
    today,
    today,
  );
  for (const holder of holders) {
    const type = types.find((x) => x.id === holder.typeId);
    if (!type) continue;
    const rows = await ledgerLines(t, holder.personId, holder.typeId);
    const credits = new Map(rows.map((r) => [r.row.id, r.row]));
    for (const remainder of creditRemainders(rows.map((r) => r.line))) {
      if (remainder.remainingMilli <= 0) continue;
      const credit = credits.get(remainder.id)!;
      if (remainder.expiresOn < today) {
        const posted = await postLedgerEntry(t, {
          personId: holder.personId,
          leaveTypeId: holder.typeId,
          kind: 'expiry',
          milliDays: -remainder.remainingMilli,
          effectiveOn: addDays(remainder.expiresOn, 1),
          sourceType: 'expiry',
          sourceId: credit.id,
          idempotencyKey: `expiry:${credit.id}`,
          explanation: [
            {
              code: type.category === 'rotation' ? 'rotation.expired' : 'comp_off.expired',
              params: { expiresOn: remainder.expiresOn, milliDays: remainder.remainingMilli },
              versionIds: credit.versionIds,
            },
          ],
          versionIds: credit.versionIds,
          legalEntityId: credit.legalEntityId,
          departmentId: credit.departmentId,
          createdBy: null,
        });
        if (!posted.duplicate) {
          summary.expired += 1;
          await tell(
            t,
            holder.personId,
            type.category === 'rotation' ? leaveEvents.rotationExpired : leaveEvents.compOffExpired,
            remainder.expiresOn,
            remainder.remainingMilli,
          );
        }
        continue;
      }
      const seat = directory.seatOf(holder.personId, today);
      const policy = readLeavePolicy(book, {
        gradeCode: seat?.gradeCode ?? null,
        typeCode: type.code,
        date: today,
      });
      const notice = policy?.compOffNoticeDays ?? 0;
      if (notice > 0 && daysBetween(today, remainder.expiresOn) <= notice) {
        const [noted] = await t.tx
          .insert(leaveCreditNotices)
          .values({
            orgId: s.actor.orgId,
            creditEntryId: credit.id,
            personId: holder.personId,
            noticeOn: today,
          })
          .onConflictDoNothing()
          .returning({ id: leaveCreditNotices.id });
        if (noted) {
          await tell(
            t,
            holder.personId,
            type.category === 'rotation'
              ? leaveEvents.rotationExpiring
              : leaveEvents.compOffExpiring,
            remainder.expiresOn,
            remainder.remainingMilli,
          );
          summary.noticesSent += 1;
          await t.audit({
            action: 'leave.comp_off.notice',
            entityType: AUDIT.ledger,
            entityId: credit.id,
            metadata: { personId: holder.personId, expiresOn: remainder.expiresOn },
          });
        }
      }
    }
  }
  return summary;
}

/** Why a claim past its due date has not been credited. */
export type CompOffBlock =
  'not_approved' | 'no_leave_type' | 'no_policy' | 'below_band' | 'too_old' | 'not_credited';

const BLOCK_WORDS: Record<CompOffBlock, string> = {
  not_approved: 'waiting for approval',
  no_leave_type: 'no compensatory-off leave type',
  no_policy: 'no leave policy for the grade',
  below_band: 'too few hours for any credit',
  too_old: 'approved too late for the nightly credit',
  not_credited: 'approved and not credited yet',
};

/**
 * How far back the nightly reminder looks for uncredited claims. Housekeeping, so that it does not
 * read all history every night: not a statutory value. Older claims are not reminded.
 */
export const REMINDER_LOOKBACK_DAYS = 2 * 365;

/** A claim for comp off with no credit in the ledger. */
interface Uncredited {
  id: string;
  personId: string;
  workDate: string;
  status: string;
  workedMinutes: number;
}

/**
 * Every comp off claim waiting or approved for a day up to `due` with no credit, read in pages so that
 * none is left out however many there are.
 */
async function uncreditedClaims(
  t: ScopedSession,
  from: string,
  due: string,
  pageSize: number,
): Promise<Uncredited[]> {
  const out: Uncredited[] = [];
  for (;;) {
    const last = out.at(-1);
    const page = await t.tx
      .select({
        id: attendanceHolidayClaims.id,
        personId: attendanceHolidayClaims.personId,
        workDate: attendanceHolidayClaims.workDate,
        status: attendanceHolidayClaims.status,
        workedMinutes: attendanceHolidayClaims.workedMinutes,
      })
      .from(attendanceHolidayClaims)
      .where(
        and(
          eq(attendanceHolidayClaims.orgId, t.actor.orgId),
          eq(attendanceHolidayClaims.outcome, 'comp_off'),
          inArray(attendanceHolidayClaims.status, ['pending', 'approved']),
          gte(attendanceHolidayClaims.workDate, from),
          lte(attendanceHolidayClaims.workDate, due),
          notExists(
            t.tx
              .select({ one: sql`1` })
              .from(leaveLedgerEntries)
              .where(
                and(
                  eq(leaveLedgerEntries.orgId, t.actor.orgId),
                  eq(leaveLedgerEntries.sourceType, 'comp_off'),
                  eq(leaveLedgerEntries.sourceId, attendanceHolidayClaims.id),
                ),
              ),
          ),
          last
            ? or(
                gt(attendanceHolidayClaims.workDate, last.workDate),
                and(
                  eq(attendanceHolidayClaims.workDate, last.workDate),
                  gt(attendanceHolidayClaims.id, last.id),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(asc(attendanceHolidayClaims.workDate), asc(attendanceHolidayClaims.id))
      .limit(pageSize);
    out.push(...page);
    if (page.length < pageSize) return out;
  }
}

/** Which of the overdue claims cannot be, or were not, credited, and why. */
async function blocksOf(
  t: ScopedSession,
  claims: readonly Uncredited[],
  today: string,
): Promise<Map<string, CompOffBlock>> {
  const out = new Map<string, CompOffBlock>();
  for (const claim of claims) if (claim.status === 'pending') out.set(claim.id, 'not_approved');
  const owed = claims.filter((c) => c.status === 'approved');
  if (owed.length === 0) return out;
  const type = (await listLeaveTypes(t, { asOf: today })).find(
    (x) => x.category === 'comp_off' && x.version,
  );
  if (!type) {
    for (const claim of owed) out.set(claim.id, 'no_leave_type');
    return out;
  }
  const rules = readTypeRules(type.version!.rules).compOff;
  const book = await policyBook(t);
  const dates = owed.map((c) => c.workDate).sort();
  const directory = await loadDirectory(
    t,
    [...new Set(owed.map((c) => c.personId))],
    dates[0]!,
    dates[dates.length - 1]!,
  );
  for (const claim of owed) {
    const policy = readLeavePolicy(book, {
      gradeCode: directory.seatOf(claim.personId, claim.workDate)?.gradeCode ?? null,
      typeCode: type.code,
      date: claim.workDate,
    });
    out.set(
      claim.id,
      !policy
        ? 'no_policy'
        : rules && compOffMilli(claim.workedMinutes, rules.bands) === 0
          ? 'below_band'
          : claim.workDate < addDays(today, -COMP_OFF_LOOKBACK_DAYS)
            ? 'too_old'
            : 'not_credited',
    );
  }
  return out;
}

/**
 * Tells HR of comp off not credited by its due date (the company's setting): claims for comp off that
 * many days past the day worked that are still waiting for approval, or approved and not credited.
 * Each claim is reported once for each reason, and counted as reported only when HR was told.
 * Returns how many were.
 */
export async function remindOverdueCompOff(
  s: ScopedSession,
  options: { now?: Date; pageSize?: number } = {},
): Promise<number> {
  if (!hasPermission(s.actor, p['leave.accrual.run'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const { compOffCreditDays } = await readLeaveSettings(t);
  if (compOffCreditDays === null) return 0;
  const today = await orgToday(s, options.now ?? clockNow());
  const due = addDays(today, -compOffCreditDays - 1);
  const claims = await uncreditedClaims(
    t,
    addDays(today, -REMINDER_LOOKBACK_DAYS),
    due,
    options.pageSize ?? 500,
  );
  if (claims.length === 0) return 0;
  const blocks = await blocksOf(t, claims, today);
  if (blocks.size === 0) return 0;
  const told = new Set(
    (
      await t.tx
        .select({ id: auditLog.entityId, after: auditLog.after })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.orgId, s.actor.orgId),
            eq(auditLog.action, 'leave.comp_off.overdue'),
            inArray(auditLog.entityId, [...blocks.keys()]),
          ),
        )
    ).map((r) => `${r.id}|${String((r.after as { reason?: unknown } | null)?.reason)}`),
  );
  const fresh = claims.filter((c) => {
    const block = blocks.get(c.id);
    return block !== undefined && !told.has(`${c.id}|${block}`);
  });
  if (fresh.length === 0) return 0;
  const counts = new Map<CompOffBlock, number>();
  for (const claim of fresh)
    counts.set(blocks.get(claim.id)!, (counts.get(blocks.get(claim.id)!) ?? 0) + 1);
  const sent = await notifyHr(t, {
    event: leaveEvents.compOffOverdue,
    vars: {
      count: String(fresh.length),
      detail: [...counts].map(([block, n]) => `${n} ${BLOCK_WORDS[block]}`).join(', '),
    },
    path: '/staff/attendance/holiday-work',
    today,
  });
  // Nobody to tell: left unrecorded, so it is raised again until someone is.
  if (!sent) return 0;
  for (const claim of fresh)
    await t.audit({
      action: 'leave.comp_off.overdue',
      entityType: 'attendance.holiday_work',
      entityId: claim.id,
      after: { workDate: claim.workDate, reason: blocks.get(claim.id)! },
    });
  return fresh.length;
}
