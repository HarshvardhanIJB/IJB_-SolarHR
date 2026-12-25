import { and, asc, desc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import {
  employments,
  leaveAbsenceAlerts,
  leaveRequests,
  leaveRotationPostings,
  orgs,
  people,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  hasPermission,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { dailyRecords, loadDirectory } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { closeLeaversEncashments } from './encashment';
import { accrualHeldForGoLive } from './jobs';
import { AUDIT } from './constants';
import { leaveEvents } from './events';
import { listLeaveTypes, typeIneligibility } from './leave-types';
import { ledgerLines, postLedgerEntry } from './ledger';
import { notifyHr } from './notify-hr';
import { leavePermissions as p } from './permissions';
import { orgToday, personFacts, trustedSession } from './person';
import { absenceAlertsResource } from './resources';
import { readLeaveSettings } from './settings';
import { proposeYearEnd } from './year-end';
import {
  absenceSpells,
  addDays,
  readTypeRules,
  rotationCycles,
  type DayMark,
  type RotationDay,
} from './pure';

/*
 * The background work of the company's rules: site rotation blocks as cycles complete, telling HR of
 * absence without leave, and proposing the close of a leave year. Each is safe to run twice.
 */

const ABSENCE_LOOKBACK_DAYS = 90;

/** The daily records of a person over any length of range. */
async function recordsOver(t: ScopedSession, personId: string, from: string, to: string) {
  const out: Awaited<ReturnType<typeof dailyRecords>> = [];
  for (let start = from; start <= to; start = addDays(start, 365)) {
    const end = addDays(start, 364) < to ? addDays(start, 364) : to;
    out.push(...(await dailyRecords(t, { personIds: [personId], from: start, to: end })));
  }
  return out;
}

/** What a day of a posting is worth towards a block, when attendance is counted. */
const ATTENDED = new Set(['present', 'half_day', 'on_duty']);
const AWAY = new Set(['absent', 'on_leave']);

/**
 * Credits a block of rotation leave for every cycle completed in an approved posting. Cycles are
 * counted from the posting's first day, over the days that have not earned a block yet.
 */
export async function runRotationGrants(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ granted: number }> {
  if (!hasPermission(s.actor, p['leave.accrual.run'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s, options.now ?? clockNow());
  const yesterday = addDays(today, -1);
  const summary = { granted: 0 };
  const types = (await listLeaveTypes(t, { asOf: today })).filter(
    (x) => readTypeRules(x.version?.rules).rotation,
  );
  if (types.length === 0) return summary;
  const postings = await t.tx
    .select()
    .from(leaveRotationPostings)
    .where(
      and(
        eq(leaveRotationPostings.orgId, s.actor.orgId),
        // Only what a second person approved earns anything.
        eq(leaveRotationPostings.status, 'approved'),
        lte(leaveRotationPostings.fromDate, yesterday),
      ),
    )
    .orderBy(asc(leaveRotationPostings.fromDate));
  if (postings.length === 0) return summary;
  const facts = await personFacts(t, [...new Set(postings.map((x) => x.personId))], today);
  for (const posting of postings) {
    const upTo = posting.toDate && posting.toDate < yesterday ? posting.toDate : yesterday;
    const person = facts.get(posting.personId);
    if (!person) continue;
    const directory = await loadDirectory(t, [posting.personId], posting.fromDate, upTo);
    let statuses: Map<string, string> | null = null;
    for (const type of types) {
      const rule = readTypeRules(type.version!.rules).rotation!;
      if (typeIneligibility(type.version!, person)) continue;
      // Every block of a posting long over has lapsed already.
      if (addDays(upTo, rule.daysAtSite) < today) continue;
      if (rule.count === 'attended' && statuses === null) {
        const records = await recordsOver(t, posting.personId, posting.fromDate, upTo);
        statuses = new Map(records.map((r) => [r.workDate, r.status]));
      }
      const dayAt = (date: string): RotationDay => {
        if (rule.count === 'calendar') return 'counts';
        const status = statuses!.get(date);
        if (status && ATTENDED.has(status)) return 'counts';
        return status && AWAY.has(status) ? 'breaks' : 'neutral';
      };
      // Read again for each posting: one entered twice over the same days earns them once.
      const spent = (await ledgerLines(t, posting.personId, type.id))
        .filter((x) => x.row.sourceType === 'rotation')
        .map((x) => x.row.explanation[0]!.params as { from: string; to: string });
      for (const cycle of rotationCycles({
        from: posting.fromDate,
        upTo,
        cycleDays: rule.daysAtSite,
        dayAt,
        spent,
      })) {
        // A block does not add to the next: it lapses when the next could be earned.
        const expiresOn = addDays(cycle.to, rule.daysAtSite);
        if (expiresOn < today) continue;
        const seat = directory.seatOf(posting.personId, cycle.to);
        const posted = await postLedgerEntry(t, {
          personId: posting.personId,
          leaveTypeId: type.id,
          kind: 'credit',
          milliDays: Math.round(rule.leaveDays * 1000),
          effectiveOn: addDays(cycle.to, 1),
          expiresOn,
          sourceType: 'rotation',
          sourceId: posting.id,
          idempotencyKey: `rotation:${posting.id}:${type.id}:${cycle.from}`,
          explanation: [
            {
              code: 'rotation.earned',
              params: { from: cycle.from, to: cycle.to, expiresOn },
              versionIds: [],
            },
          ],
          legalEntityId: seat?.legalEntityId ?? null,
          departmentId: seat?.departmentId ?? null,
          createdBy: null,
        });
        if (!posted.duplicate) summary.granted += 1;
      }
    }
  }
  return summary;
}

/** Tells HR, once for each spell, of people absent without leave for so many working days. */
export async function runAbsenceAlerts(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ alerts: number }> {
  if (!hasPermission(s.actor, p['leave.lop.manage'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s, options.now ?? clockNow());
  const settings = await readLeaveSettings(t);
  const summary = { alerts: 0 };
  const threshold = settings.absenceAlertDays;
  if (!threshold) return summary;
  const from = addDays(today, -ABSENCE_LOOKBACK_DAYS);
  const to = addDays(today, -1);
  const staff = await t.tx
    .selectDistinct({ id: people.id, name: people.fullName })
    .from(people)
    .innerJoin(employments, eq(employments.personId, people.id))
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        lte(employments.startDate, to),
        or(isNull(employments.endDate), gte(employments.endDate, today)),
      ),
    );
  if (staff.length === 0) return summary;
  const ids = staff.map((x) => x.id);
  const records = await dailyRecords(t, { personIds: ids, from, to });
  // Asking for leave is contact, whether or not it has been decided.
  const asked = await t.tx
    .select({
      personId: leaveRequests.personId,
      from: leaveRequests.fromDate,
      to: leaveRequests.toDate,
    })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, s.actor.orgId),
        inArray(leaveRequests.personId, ids),
        inArray(leaveRequests.status, ['pending', 'approved', 'sent_back']),
        gte(leaveRequests.toDate, from),
      ),
    );
  const directory = await loadDirectory(t, ids, today, today);
  for (const person of staff) {
    const mine = records.filter((r) => r.personId === person.id);
    const leave = asked.filter((r) => r.personId === person.id);
    const spells = absenceSpells(
      mine.map((r) => ({
        date: r.workDate,
        mark: (leave.some((l) => l.from <= r.workDate && l.to >= r.workDate)
          ? 'other'
          : r.status === 'absent'
            ? 'absent'
            : r.status === 'weekly_off' || r.status === 'holiday'
              ? 'off'
              : 'other') as DayMark,
      })),
      threshold,
    );
    for (const spell of spells) {
      const seat = directory.seatOf(person.id, today);
      // A run already told that goes on (or whose start has slid out of view) is the same run.
      const [open] = await t.tx
        .select()
        .from(leaveAbsenceAlerts)
        .where(
          and(
            eq(leaveAbsenceAlerts.orgId, s.actor.orgId),
            eq(leaveAbsenceAlerts.personId, person.id),
            gte(leaveAbsenceAlerts.toDate, spell.from),
            lte(leaveAbsenceAlerts.fromDate, spell.to),
          ),
        )
        .limit(1);
      if (open) {
        if (spell.to > open.toDate) {
          const more = mine.filter(
            (r) => r.workDate > open.toDate && r.workDate <= spell.to && r.status === 'absent',
          ).length;
          await t.tx
            .update(leaveAbsenceAlerts)
            .set({ toDate: spell.to, workingDays: open.workingDays + more })
            .where(eq(leaveAbsenceAlerts.id, open.id));
        }
        continue;
      }
      const [added] = await t.tx
        .insert(leaveAbsenceAlerts)
        .values({
          orgId: s.actor.orgId,
          personId: person.id,
          fromDate: spell.from,
          toDate: spell.to,
          workingDays: spell.workingDays,
          legalEntityId: seat?.legalEntityId ?? null,
          departmentId: seat?.departmentId ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: leaveAbsenceAlerts.id });
      if (!added) continue;
      summary.alerts += 1;
      await t.audit({
        action: 'leave.absence.alert',
        entityType: AUDIT.absence,
        entityId: added.id,
        metadata: { personId: person.id, from: spell.from, to: spell.to },
      });
      await notifyHr(t, {
        event: leaveEvents.absentWithoutLeave,
        vars: {
          name: person.name,
          from: spell.from,
          to: spell.to,
          days: String(spell.workingDays),
        },
        path: '/staff/leave/loss-of-pay',
        today,
      });
    }
  }
  return summary;
}

export interface AbsenceAlertView {
  id: string;
  personId: string;
  personName: string;
  fromDate: string;
  toDate: string;
  workingDays: number;
}

/** Spells HR has been told about, newest first. Needs `leave.lop.read`. */
export async function listAbsenceAlerts(s: ScopedSession): Promise<AbsenceAlertView[]> {
  const rows = await s.list(absenceAlertsResource, {
    orderBy: [desc(leaveAbsenceAlerts.fromDate)],
    limit: 200,
  });
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const names = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(people.id, [...new Set(rows.map((r) => r.personId))]),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    personId: r.personId,
    personName: names.find((n) => n.id === r.personId)?.name ?? '',
    fromDate: r.fromDate,
    toDate: r.toDate,
    workingDays: r.workingDays,
  }));
}

export interface LeaveRulesJobResult {
  orgs: number;
  granted: number;
  alerts: number;
  proposals: number;
  errors: number;
  /** Which part failed, for which organisation, and the kind of error. */
  failed: { orgId: string; part: string; error: string }[];
}

/**
 * Nightly, organisation by organisation: leavers' unpaid encashments, rotation blocks, absence alerts
 * and the year-end proposal. Each is its own transaction, so one failing undoes none of the others,
 * and each failure is returned by name for the worker to log.
 */
export async function runLeaveRulesJob(
  db: Database,
  options: { now: Date },
): Promise<LeaveRulesJobResult> {
  const result: LeaveRulesJobResult = {
    orgs: 0,
    granted: 0,
    alerts: 0,
    proposals: 0,
    errors: 0,
    failed: [],
  };
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    result.orgs += 1;
    const part = async (name: string, work: (s: ScopedSession) => Promise<void>) => {
      try {
        await withScope(db, systemActor(org.id), work);
      } catch (error) {
        result.errors += 1;
        // The kind of error only: a message may carry a person's details.
        const kind = error instanceof Error ? error.name : 'unknown';
        const code = (error as { code?: unknown } | null)?.code;
        result.failed.push({
          orgId: org.id,
          part: name,
          error: typeof code === 'string' ? `${kind} ${code}` : kind,
        });
      }
    };
    await part('leavers', async (s) => {
      await closeLeaversEncashments(trustedSession(s), await orgToday(s, options.now));
    });
    await part('rotation', async (s) => {
      // Like accrual, grants wait until a company going live has brought its balances over.
      if (await accrualHeldForGoLive(s)) return;
      const { granted } = await runRotationGrants(s, options);
      result.granted += granted;
    });
    await part('absences', async (s) => {
      const { alerts } = await runAbsenceAlerts(s, options);
      result.alerts += alerts;
    });
    await part('year-end', async (s) => {
      if ((await proposeYearEnd(s, options)).lines > 0) result.proposals += 1;
    });
  }
  return result;
}
