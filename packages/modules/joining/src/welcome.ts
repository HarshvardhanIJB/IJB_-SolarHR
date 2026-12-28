import { and, eq } from '@solarhr/db/orm';
import { joiningTasks, joinings, joiningLetters } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { reportsOf } from '@solarhr/module-org';
import { onboardingStatusFor } from '@solarhr/module-onboarding';
import { z } from 'zod';
import {
  addEvent,
  auditJoining,
  delegated,
  sessionToday,
  staffJoining,
  trustedSession,
} from './context';
import { joinerAccess } from './joiner';
import { isClockTime, pickPlan, welcomeIsOpen } from './logic';
import { managerForSeat, personNames } from './lookup';
import { joiningPermissions as p } from './permissions';
import { acknowledgementViewsFor, type AckView } from './policies';
import { plansAsOf, loadSettings } from './settings';
import { viewTasks, type TaskView } from './tasks';
import { reportOf } from './report';

/*
 * The welcome page (ONB-11): what happens on day one, for the joiner. Before joining it is read on
 * the candidate side, from the moment the joining exists; after joining it shows on the staff side for
 * the first days (a setting). Before joining it shows names, job titles and work email only: never a
 * personal phone number, address or identifier.
 */

export interface WelcomeView {
  today: string;
  via: 'candidate' | 'employee';
  /** The staff-side page is shown only for the days of the settings after joining. */
  open: boolean;
  joined: boolean;
  joiner: {
    name: string;
    positionTitle: string;
    departmentName: string;
    locationName: string | null;
  };
  joining: {
    id: string;
    date: string;
    reportTime: string | null;
    place: string | null;
    contactName: string | null;
  };
  manager: { name: string; positionTitle: string | null; workEmail: string | null } | null;
  team: { name: string; positionTitle: string }[];
  buddy: { name: string; workEmail: string | null } | null;
  plan: {
    title: string;
    items: { when: 'first_day' | 'first_week'; time: string | null; text: string }[];
  } | null;
  toBring: { label: string; dueDate: string | null }[];
  tasks: TaskView[];
  policies: AckView[];
  report: { recorded: boolean; signed: boolean; date: string | null; place: string | null };
  letters: { id: string; kind: 'confirmation' | 'extension'; status: string }[];
}

/**
 * Whether the staff-side welcome page has anything for this person. A question every screen of the
 * section may ask, so "no" (not a joiner, a joiner whose first days are over, a login with no person)
 * is an answer and not an error: the page itself still refuses them as before.
 */
export async function welcomeIsOpenFor(s: ScopedSession): Promise<boolean> {
  let who;
  try {
    who = await joinerAccess(s);
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof AccessDeniedError) return false;
    throw error;
  }
  if (!who.joining || who.via !== 'employee') return false;
  const today = await sessionToday(s);
  const settings = await loadSettings(who.t.tx, s.actor.orgId);
  return welcomeIsOpen(who.joining.joiningDate, today, settings.welcomeDaysAfterJoining);
}

export async function getWelcome(s: ScopedSession): Promise<WelcomeView> {
  const who = await joinerAccess(s);
  const joining = who.joining;
  if (!joining) throw new NotFoundError();
  const t = who.t;
  const orgId = s.actor.orgId;
  const today = await sessionToday(s);
  const settings = await loadSettings(t.tx, orgId);
  const joined = joining.status === 'joined';
  const open =
    who.via === 'candidate'
      ? true
      : welcomeIsOpen(joining.joiningDate, today, settings.welcomeDaysAfterJoining);
  const facts = joining.facts as {
    candidateName?: string;
    positionTitle?: string;
    departmentName?: string;
    locationName?: string | null;
    locationKind?: string | null;
  };
  const asOf = joining.joiningDate > today ? joining.joiningDate : today;
  const grants = delegated(t, ['org.position.read', 'org.person.read', 'onboarding.case.read']);
  const manager = await managerForSeat(grants, joining.positionId, asOf).catch(() => null);
  let team: WelcomeView['team'] = [];
  if (manager?.positionId) {
    const reports = await reportsOf(grants, manager.positionId, { asOf }).catch(() => []);
    team = reports
      .filter((seat) => seat.positionId !== joining.positionId && seat.holder)
      .map((seat) => ({ name: seat.holder!.fullName, positionTitle: seat.title }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  const buddy = joining.buddyPersonId
    ? (await personNames(t.tx, orgId, [joining.buddyPersonId])).get(joining.buddyPersonId)
    : null;
  const plans = await plansAsOf(t.tx, orgId, today);
  const chosen = pickPlan(plans, {
    departmentId: joining.departmentId,
    locationKind: facts.locationKind ?? null,
  });
  const status = await onboardingStatusFor(grants, joining.applicationId).catch(() => null);
  const rows = await t.tx
    .select()
    .from(joiningTasks)
    .where(and(eq(joiningTasks.joiningId, joining.id), eq(joiningTasks.ownerKind, 'joiner')));
  const tasks = await viewTasks(
    t,
    rows.filter((r) => r.status !== 'cancelled'),
    today,
  );
  const report = await reportOf(t.tx, joining.id);
  const letters = joined
    ? await t.tx.select().from(joiningLetters).where(eq(joiningLetters.personId, who.personId))
    : [];
  return {
    today,
    via: who.via,
    open,
    joined,
    joiner: {
      name: facts.candidateName ?? '',
      positionTitle: facts.positionTitle ?? '',
      departmentName: facts.departmentName ?? '',
      locationName: facts.locationName ?? null,
    },
    joining: {
      id: joining.id,
      date: joining.joiningDate,
      reportTime: joining.reportTime,
      place: joining.reportPlace ?? facts.locationName ?? null,
      contactName: joining.contactName ?? manager?.name ?? null,
    },
    manager: manager
      ? { name: manager.name, positionTitle: manager.positionTitle, workEmail: manager.workEmail }
      : null,
    team,
    buddy: buddy ? { name: buddy.name, workEmail: buddy.workEmail } : null,
    plan: chosen
      ? {
          title: chosen.title,
          items: (
            chosen.items as {
              when: 'first_day' | 'first_week';
              time?: string | null;
              text: string;
            }[]
          ).map((i) => ({
            when: i.when,
            time: i.time ?? null,
            text: i.text,
          })),
        }
      : null,
    toBring: (status?.toFollow ?? []).map((f) => ({ label: f.label, dueDate: f.dueDate })),
    tasks,
    policies: await acknowledgementViewsFor(t, who.personId, today),
    report: report
      ? {
          recorded: true,
          signed: report.signState === 'signed',
          date: report.reportedDate,
          place: report.place,
        }
      : { recorded: false, signed: false, date: null, place: null },
    letters: letters.map((l) => ({
      id: l.id,
      kind: l.kind as 'confirmation' | 'extension',
      status: l.status,
    })),
  };
}

/** The joiner marks one of their own tasks done (bring the originals, set up the email password). */
export async function completeMyTask(s: ScopedSession, taskId: string): Promise<void> {
  const who = await joinerAccess(s);
  if (!who.joining) throw new NotFoundError();
  const [task] = await who.t.tx
    .select()
    .from(joiningTasks)
    .where(
      and(
        eq(joiningTasks.id, taskId),
        eq(joiningTasks.joiningId, who.joining.id),
        eq(joiningTasks.ownerKind, 'joiner'),
      ),
    )
    .for('update');
  if (!task) throw new NotFoundError();
  if (task.status !== 'open') throw new ConflictError('errors.joining.taskClosed');
  await who.t.tx
    .update(joiningTasks)
    .set({ status: 'done', closedBy: who.userId, closedAt: new Date(), updatedBy: who.userId })
    .where(eq(joiningTasks.id, task.id));
  await addEvent(s, {
    joiningId: who.joining.id,
    kind: 'task_done',
    detail: { key: task.key, how: 'joiner', task: task.title },
  });
  await s.audit({
    action: 'joining.task.done',
    entityType: 'joining.task',
    entityId: task.id,
    before: { status: 'open' },
    after: { status: 'done' },
    metadata: { joiningId: who.joining.id, key: task.key, how: 'joiner' },
  });
}

export const arrangementsInput = z.strictObject({
  place: z.string().trim().min(2).max(200),
  time: z.string().refine(isClockTime),
  contactName: z.string().trim().max(120).nullish(),
});
export type ArrangementsInput = z.input<typeof arrangementsInput>;

export type ArrangementField = 'reportPlace' | 'reportTime' | 'contactName';

/**
 * Fills one arrangement that is still blank (what an automation rule may set, CORE-13). It never
 * replaces what somebody typed. With `rule`, the caller's right is still what is checked, and the
 * timeline and the audit log name the system acting for that rule.
 */
export async function fillArrangement(
  s: ScopedSession,
  joiningId: string,
  field: ArrangementField,
  value: string,
  rule?: { ruleId: string; runId: string },
): Promise<'filled' | 'already'> {
  const row = await staffJoining(s, joiningId, p['joining.record.manage'], { lock: true });
  const parsed = arrangementsInput.partial().safeParse({
    [field === 'reportPlace' ? 'place' : field === 'reportTime' ? 'time' : 'contactName']: value,
  });
  if (!parsed.success || !value.trim()) {
    throw new ValidationError('errors.joining.invalidArrangements');
  }
  if (row.status !== 'preparing') throw new ConflictError('errors.joining.notPreparing');
  if (row[field]) return 'already';
  const writer = rule ? trustedSession(s) : s;
  const by = rule ? { automationRuleId: rule.ruleId, automationRunId: rule.runId } : {};
  await s.tx
    .update(joinings)
    .set({ [field]: value.trim(), updatedBy: rule ? null : s.actor.userId })
    .where(eq(joinings.id, row.id));
  await addEvent(writer, { joiningId: row.id, kind: 'arrangements_set', detail: by });
  await auditJoining(writer, row.id, 'joining.arrangements', { field, ...by });
  return 'filled';
}

/** HR says where and when the joiner reports on the first day, and whom to ask for. */
export async function setArrangements(
  s: ScopedSession,
  joiningId: string,
  raw: ArrangementsInput,
): Promise<void> {
  const row = await staffJoining(s, joiningId, p['joining.record.manage'], { lock: true });
  const parsed = arrangementsInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidArrangements');
  if (row.status !== 'preparing') throw new ConflictError('errors.joining.notPreparing');
  await s.tx
    .update(joinings)
    .set({
      reportPlace: parsed.data.place,
      reportTime: parsed.data.time,
      contactName: parsed.data.contactName?.trim() || null,
      updatedBy: s.actor.userId,
    })
    .where(eq(joinings.id, row.id));
  await addEvent(s, { joiningId: row.id, kind: 'arrangements_set' });
  await auditJoining(s, row.id, 'joining.arrangements', {});
}
