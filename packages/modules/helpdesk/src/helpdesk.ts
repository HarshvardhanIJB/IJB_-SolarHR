import { and, asc, desc, eq, inArray, or, sql } from '@solarhr/db/orm';
import {
  helpdeskCases,
  helpdeskCategories,
  helpdeskCategoryTargets,
  helpdeskFaq,
  helpdeskMessages,
  roles,
  users,
  type HelpdeskCaseRow,
  type HelpdeskCategoryRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  loadActor,
  notify,
  type Actor,
  getFieldCipher,
  ScopedSession,
  systemActor,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { AUDIT, EVENTS, MAX_BODY_LENGTH } from './constants';
import { actingUser, orgToday, randomReference, userNames } from './context';
import { helpdeskPermissions as p } from './permissions';
import { readReopenDays } from './policy';
import { activeMinutes, canReopen, readTarget, type TargetReading } from './pure';

/*
 * Ordinary help cases: anyone asks HR a question and sees it answered within a promised time. The
 * clock runs from the moment the case is opened, stops while the case waits for the employee, and
 * is read against the category's first-response and resolution targets (settings, per priority).
 * Internal notes are never sent to the employee. A category may be sensitive: then only its owner
 * group sees its cases. Nothing here touches a confidential matter.
 */

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];
export type CaseStatus = 'open' | 'waiting_employee' | 'resolved' | 'closed';

export interface CategoryView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  ownerRoleKey: string;
  sensitive: boolean;
  active: boolean;
  sortOrder: number;
  targets: { priority: Priority; firstResponseHours: number; resolutionHours: number }[];
}

export interface CaseRow {
  id: string;
  reference: string;
  subject: string;
  categoryId: string;
  categoryName: string;
  priority: Priority;
  status: CaseStatus;
  requesterName: string;
  ownerUserId: string | null;
  ownerName: string | null;
  openedAt: string;
  firstResponse: TargetReading | null;
  resolution: TargetReading | null;
  breaching: boolean;
  mine: boolean;
}

export interface MessageView {
  id: string;
  kind: 'public' | 'internal' | 'system';
  authorName: string | null;
  fromRequester: boolean;
  body: string;
  createdAt: string;
}

export interface CaseDetail extends CaseRow {
  messages: MessageView[];
  can: {
    reply: boolean;
    note: boolean;
    resolve: boolean;
    reopen: boolean;
    assign: boolean;
    close: boolean;
  };
  reopenUntil: string | null;
}

const trimmed = (value: string, min: number, max: number, code: string): string => {
  const v = value.trim();
  if (v.length < min || v.length > max) throw new ValidationError(code);
  return v;
};

/* ── Categories and targets (settings) ─────────────────────────────────────────────────────────── */

export async function listCategories(
  s: ScopedSession,
  options: { all?: boolean | undefined } = {},
): Promise<CategoryView[]> {
  actingUser(s);
  const manage = hasPermission(s.actor, p['helpdesk.category.manage']);
  const rows = await s.tx
    .select()
    .from(helpdeskCategories)
    .where(
      and(
        eq(helpdeskCategories.orgId, s.actor.orgId),
        options.all && manage ? undefined : eq(helpdeskCategories.active, true),
      ),
    )
    .orderBy(asc(helpdeskCategories.sortOrder), asc(helpdeskCategories.name));
  const targets = await s.tx
    .select()
    .from(helpdeskCategoryTargets)
    .where(eq(helpdeskCategoryTargets.orgId, s.actor.orgId));
  return rows.map((c) => ({
    id: c.id,
    key: c.key,
    name: c.name,
    description: c.description,
    ownerRoleKey: c.ownerRoleKey,
    sensitive: c.sensitive,
    active: c.active,
    sortOrder: c.sortOrder,
    targets: targets
      .filter((t) => t.categoryId === c.id)
      .map((t) => ({
        priority: t.priority as Priority,
        firstResponseHours: t.firstResponseHours,
        resolutionHours: t.resolutionHours,
      })),
  }));
}

export interface CategoryInput {
  id?: string | undefined;
  key: string;
  name: string;
  description?: string | null | undefined;
  ownerRoleKey: string;
  sensitive: boolean;
  active: boolean;
  sortOrder?: number | undefined;
  targets: { priority: Priority; firstResponseHours: number; resolutionHours: number }[];
}

export async function saveCategory(s: ScopedSession, input: CategoryInput): Promise<string> {
  actingUser(s);
  if (!hasPermission(s.actor, p['helpdesk.category.manage'])) throw new AccessDeniedError();
  const key = trimmed(input.key, 2, 60, 'errors.helpdesk.categoryKey');
  const name = trimmed(input.name, 2, 120, 'errors.helpdesk.categoryName');
  const [role] = await s.tx
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, input.ownerRoleKey)));
  if (!role) throw new ValidationError('errors.helpdesk.ownerGroup');
  for (const t of input.targets) {
    if (t.firstResponseHours < 1 || t.resolutionHours < t.firstResponseHours) {
      throw new ValidationError('errors.helpdesk.targetHours');
    }
  }
  const values = {
    key,
    name,
    description: input.description?.trim() || null,
    ownerRoleKey: input.ownerRoleKey,
    sensitive: input.sensitive,
    active: input.active,
    sortOrder: input.sortOrder ?? 100,
    updatedBy: s.actor.userId,
  };
  let id = input.id;
  if (id) {
    const [updated] = await s.tx
      .update(helpdeskCategories)
      .set(values)
      .where(and(eq(helpdeskCategories.orgId, s.actor.orgId), eq(helpdeskCategories.id, id)))
      .returning({ id: helpdeskCategories.id });
    if (!updated) throw new NotFoundError('errors.helpdesk.categoryNotFound');
  } else {
    const [created] = await s.tx
      .insert(helpdeskCategories)
      .values({ orgId: s.actor.orgId, ...values, createdBy: s.actor.userId })
      .returning({ id: helpdeskCategories.id });
    id = created!.id;
  }
  for (const t of input.targets) {
    await s.tx
      .insert(helpdeskCategoryTargets)
      .values({
        orgId: s.actor.orgId,
        categoryId: id,
        priority: t.priority,
        firstResponseHours: t.firstResponseHours,
        resolutionHours: t.resolutionHours,
      })
      .onConflictDoUpdate({
        target: [helpdeskCategoryTargets.categoryId, helpdeskCategoryTargets.priority],
        set: {
          firstResponseHours: t.firstResponseHours,
          resolutionHours: t.resolutionHours,
          updatedAt: clockNow(),
        },
      });
  }
  await s.audit({
    action: input.id ? 'helpdesk.category.update' : 'helpdesk.category.create',
    entityType: AUDIT.category,
    entityId: id,
    after: { key, sensitive: input.sensitive, ownerRoleKey: input.ownerRoleKey },
  });
  return id;
}

/* ── Who may work which case ───────────────────────────────────────────────────────────────────── */

const roleKeysOfActor = (actor: Actor): Set<string> => new Set(actor.grants.map((g) => g.roleKey));

/** A worker sees a category's cases unless it is sensitive and they are not in its owner group. */
export function mayWork(
  actor: Actor,
  category: Pick<HelpdeskCategoryRow, 'sensitive' | 'ownerRoleKey'>,
) {
  if (!hasPermission(actor, p['helpdesk.case.work'])) return false;
  return !category.sensitive || roleKeysOfActor(actor).has(category.ownerRoleKey);
}

interface Loaded {
  row: HelpdeskCaseRow;
  category: HelpdeskCategoryRow;
}

async function load(
  s: ScopedSession,
  id: string,
): Promise<Loaded & { requester: boolean; worker: boolean }> {
  const me = actingUser(s);
  const [found] = await s.tx
    .select({ row: helpdeskCases, category: helpdeskCategories })
    .from(helpdeskCases)
    .innerJoin(helpdeskCategories, eq(helpdeskCategories.id, helpdeskCases.categoryId))
    .where(and(eq(helpdeskCases.orgId, s.actor.orgId), eq(helpdeskCases.id, id)));
  if (!found) throw new NotFoundError('errors.helpdesk.notFound');
  const requester = found.row.requesterUserId === me;
  // Whoever raised a case reads it as its requester, whatever else they work: never its internal notes.
  const worker = !requester && mayWork(s.actor, found.category);
  // A case the person may not see does not exist for them.
  if (!requester && !worker) throw new NotFoundError('errors.helpdesk.notFound');
  if (requester && !hasPermission(s.actor, p['helpdesk.case.read']) && !worker) {
    throw new NotFoundError('errors.helpdesk.notFound');
  }
  return { ...found, requester, worker };
}

/* ── Reading ───────────────────────────────────────────────────────────────────────────────────── */

type Targets = Map<string, { first: number; resolution: number }>;

async function loadTargets(s: ScopedSession): Promise<Targets> {
  const rows = await s.tx
    .select()
    .from(helpdeskCategoryTargets)
    .where(eq(helpdeskCategoryTargets.orgId, s.actor.orgId));
  return new Map(
    rows.map((t) => [
      `${t.categoryId}:${t.priority}`,
      { first: t.firstResponseHours, resolution: t.resolutionHours },
    ]),
  );
}

function readClock(row: HelpdeskCaseRow, targets: Targets, now: Date) {
  const target = targets.get(`${row.categoryId}:${row.priority}`);
  const running = activeMinutes(
    {
      openedAt: row.openedAt,
      pausedMinutes: row.pausedMinutes,
      waitingSince: row.waitingSince,
      stoppedAt: row.resolvedAt,
    },
    now,
  );
  const paused = row.status === 'waiting_employee';
  const stopped = row.status === 'resolved' || row.status === 'closed';
  const firstResponse = target
    ? readTarget({
        targetHours: target.first,
        doneMinutes: row.firstResponseMinutes,
        runningMinutes: running,
        paused,
      })
    : null;
  const resolution = target
    ? readTarget({
        targetHours: target.resolution,
        doneMinutes: stopped ? (row.resolutionMinutes ?? running) : null,
        runningMinutes: running,
        paused,
      })
    : null;
  const breaching =
    (firstResponse?.state === 'breached' && row.firstResponseMinutes === null) ||
    (resolution?.state === 'breached' && !stopped);
  return { firstResponse, resolution, breaching };
}

async function toRows(
  s: ScopedSession,
  rows: { row: HelpdeskCaseRow; category: HelpdeskCategoryRow }[],
): Promise<CaseRow[]> {
  const targets = await loadTargets(s);
  const names = await userNames(
    s,
    rows.flatMap((r) => [r.row.requesterUserId, r.row.ownerUserId]),
  );
  const now = clockNow();
  return rows.map(({ row, category }) => ({
    id: row.id,
    reference: row.reference,
    subject: row.subject,
    categoryId: category.id,
    categoryName: category.name,
    priority: row.priority as Priority,
    status: row.status as CaseStatus,
    requesterName: names.get(row.requesterUserId) ?? '',
    ownerUserId: row.ownerUserId,
    ownerName: row.ownerUserId ? (names.get(row.ownerUserId) ?? '') : null,
    openedAt: row.openedAt.toISOString(),
    ...readClock(row, targets, now),
    mine: row.requesterUserId === s.actor.userId,
  }));
}

/** The caller's own cases, newest first. */
export async function myCases(s: ScopedSession): Promise<CaseRow[]> {
  const me = actingUser(s);
  const rows = await s.tx
    .select({ row: helpdeskCases, category: helpdeskCategories })
    .from(helpdeskCases)
    .innerJoin(helpdeskCategories, eq(helpdeskCategories.id, helpdeskCases.categoryId))
    .where(and(eq(helpdeskCases.orgId, s.actor.orgId), eq(helpdeskCases.requesterUserId, me)))
    .orderBy(desc(helpdeskCases.openedAt))
    .limit(200);
  return toRows(s, rows);
}

export type QueueFilter = 'all' | 'mine' | 'unassigned' | 'breaching';

/** The team queue: cases the caller may work, with what is breaching. */
export async function queue(
  s: ScopedSession,
  input: { filter?: QueueFilter | undefined; includeDone?: boolean | undefined } = {},
): Promise<CaseRow[]> {
  const me = actingUser(s);
  if (!hasPermission(s.actor, p['helpdesk.case.work'])) throw new AccessDeniedError();
  const groups = [...roleKeysOfActor(s.actor)];
  const open = input.includeDone
    ? undefined
    : inArray(helpdeskCases.status, ['open', 'waiting_employee']);
  const rows = await s.tx
    .select({ row: helpdeskCases, category: helpdeskCategories })
    .from(helpdeskCases)
    .innerJoin(helpdeskCategories, eq(helpdeskCategories.id, helpdeskCases.categoryId))
    .where(
      and(
        eq(helpdeskCases.orgId, s.actor.orgId),
        sql`${helpdeskCases.requesterUserId} <> ${me}`,
        open,
        groups.length > 0
          ? or(
              eq(helpdeskCategories.sensitive, false),
              inArray(helpdeskCategories.ownerRoleKey, groups),
            )
          : eq(helpdeskCategories.sensitive, false),
        input.filter === 'mine' ? eq(helpdeskCases.ownerUserId, me) : undefined,
        input.filter === 'unassigned' ? sql`${helpdeskCases.ownerUserId} is null` : undefined,
      ),
    )
    .orderBy(asc(helpdeskCases.openedAt))
    .limit(500);
  const all = await toRows(s, rows);
  return input.filter === 'breaching' ? all.filter((r) => r.breaching) : all;
}

export async function getCase(s: ScopedSession, id: string): Promise<CaseDetail> {
  const loaded = await load(s, id);
  const [row] = await toRows(s, [loaded]);
  const reads = loaded.worker ? undefined : inArray(helpdeskMessages.kind, ['public', 'system']);
  const messages = await s.tx
    .select()
    .from(helpdeskMessages)
    .where(and(eq(helpdeskMessages.orgId, s.actor.orgId), eq(helpdeskMessages.caseId, id), reads))
    .orderBy(asc(helpdeskMessages.createdAt), asc(helpdeskMessages.id));
  const names = await userNames(
    s,
    messages.map((m) => m.authorUserId),
  );
  const today = await orgToday(s);
  const reopenDays = await readReopenDays(s, today).catch(() => 0);
  const status = loaded.row.status as CaseStatus;
  const reopenUntil = loaded.row.resolvedAt
    ? new Date(loaded.row.resolvedAt.getTime() + reopenDays * 86_400_000).toISOString()
    : null;
  return {
    ...row!,
    messages: messages.map((m) => ({
      id: m.id,
      kind: m.kind as MessageView['kind'],
      authorName: m.authorUserId ? (names.get(m.authorUserId) ?? '') : null,
      fromRequester: m.authorUserId === loaded.row.requesterUserId,
      body: m.body,
      createdAt: m.createdAt.toISOString(),
    })),
    can: {
      reply: status !== 'closed' && status !== 'resolved',
      note: loaded.worker,
      resolve: loaded.worker && (status === 'open' || status === 'waiting_employee'),
      reopen:
        status === 'resolved' &&
        canReopen({ resolvedAt: loaded.row.resolvedAt, now: clockNow(), reopenDays }),
      assign: loaded.worker,
      close: status === 'resolved',
    },
    reopenUntil,
  };
}

/* ── Writing ───────────────────────────────────────────────────────────────────────────────────── */

export interface RaiseCaseInput {
  categoryId: string;
  priority?: Priority | undefined;
  subject: string;
  body: string;
}

export async function raiseCase(
  s: ScopedSession,
  input: RaiseCaseInput,
): Promise<{ id: string; reference: string }> {
  const me = actingUser(s);
  if (!hasPermission(s.actor, p['helpdesk.case.raise'])) throw new AccessDeniedError();
  const subject = trimmed(input.subject, 3, 200, 'errors.helpdesk.subject');
  const body = trimmed(input.body, 3, MAX_BODY_LENGTH, 'errors.helpdesk.body');
  const priority = input.priority ?? 'normal';
  // Employees choose low, normal or high; "urgent" is for the desk to set.
  if (priority === 'urgent') throw new ValidationError('errors.helpdesk.priority');
  const [category] = await s.tx
    .select()
    .from(helpdeskCategories)
    .where(
      and(
        eq(helpdeskCategories.orgId, s.actor.orgId),
        eq(helpdeskCategories.id, input.categoryId),
        eq(helpdeskCategories.active, true),
      ),
    );
  if (!category) throw new NotFoundError('errors.helpdesk.categoryNotFound');
  const at = clockNow();
  const [row] = await s.tx
    .insert(helpdeskCases)
    .values({
      orgId: s.actor.orgId,
      reference: randomReference('HD', 2, 3),
      categoryId: category.id,
      priority,
      subject,
      requesterUserId: me,
      openedAt: at,
      createdBy: me,
    })
    .returning({ id: helpdeskCases.id, reference: helpdeskCases.reference });
  await s.tx.insert(helpdeskMessages).values({
    orgId: s.actor.orgId,
    caseId: row!.id,
    kind: 'public',
    authorUserId: me,
    body,
    createdAt: at,
  });
  await s.audit({
    action: 'helpdesk.case.raise',
    entityType: AUDIT.helpCase,
    entityId: row!.id,
    after: { reference: row!.reference, categoryId: category.id, priority },
  });
  return row!;
}

async function addMessage(
  s: ScopedSession,
  caseId: string,
  kind: 'public' | 'internal' | 'system',
  body: string,
  author: string | null,
  at: Date,
): Promise<void> {
  await s.tx.insert(helpdeskMessages).values({
    orgId: s.actor.orgId,
    caseId,
    kind,
    authorUserId: author,
    body,
    createdAt: at,
  });
}

/** A reply the employee sees. A worker's first reply stops the first-response clock; an employee's reply restarts a paused one. */
export async function reply(
  s: ScopedSession,
  input: { caseId: string; body: string; waitForEmployee?: boolean | undefined },
): Promise<void> {
  const me = actingUser(s);
  const loaded = await load(s, input.caseId);
  const row = loaded.row;
  if (row.status === 'closed' || row.status === 'resolved') {
    throw new ConflictError('errors.helpdesk.caseDone');
  }
  const body = trimmed(input.body, 1, MAX_BODY_LENGTH, 'errors.helpdesk.body');
  const at = clockNow();
  await addMessage(s, row.id, 'public', body, me, at);
  const patch: Partial<typeof helpdeskCases.$inferInsert> = { updatedBy: me };
  const fromDesk = loaded.worker && me !== row.requesterUserId;
  if (fromDesk) {
    if (row.firstResponseAt === null) {
      patch.firstResponseAt = at;
      patch.firstResponseMinutes = activeMinutes(
        {
          openedAt: row.openedAt,
          pausedMinutes: row.pausedMinutes,
          waitingSince: row.waitingSince,
        },
        at,
      );
    }
    if (input.waitForEmployee && row.status === 'open') {
      patch.status = 'waiting_employee';
      patch.waitingSince = at;
    }
    if (row.ownerUserId === null) patch.ownerUserId = me;
  } else if (row.status === 'waiting_employee' && row.waitingSince) {
    patch.status = 'open';
    patch.waitingSince = null;
    patch.pausedMinutes =
      row.pausedMinutes + Math.floor((at.getTime() - row.waitingSince.getTime()) / 60_000);
  }
  await s.tx.update(helpdeskCases).set(patch).where(eq(helpdeskCases.id, row.id));
  // Every change of status is audited, the move between open and waiting for the employee included.
  if (patch.status && patch.status !== row.status) {
    await s.audit({
      action: `helpdesk.case.${patch.status}`,
      entityType: AUDIT.helpCase,
      entityId: row.id,
      before: { status: row.status },
      after: { status: patch.status },
    });
  }
  if (fromDesk) {
    await notify(s, {
      event: EVENTS.caseUpdate,
      recipients: [row.requesterUserId],
      vars: { reference: row.reference },
      link: { entityType: AUDIT.helpCase, entityId: row.id },
    });
  }
}

/** An internal note: the desk only, never sent to the employee. */
export async function addNote(
  s: ScopedSession,
  input: { caseId: string; body: string },
): Promise<void> {
  const me = actingUser(s);
  const loaded = await load(s, input.caseId);
  if (!loaded.worker) throw new NotFoundError('errors.helpdesk.notFound');
  await addMessage(
    s,
    loaded.row.id,
    'internal',
    trimmed(input.body, 1, MAX_BODY_LENGTH, 'errors.helpdesk.body'),
    me,
    clockNow(),
  );
}

export async function resolveCase(
  s: ScopedSession,
  input: { caseId: string; body?: string | undefined },
): Promise<void> {
  const me = actingUser(s);
  const loaded = await load(s, input.caseId);
  if (!loaded.worker) throw new NotFoundError('errors.helpdesk.notFound');
  const row = loaded.row;
  if (row.status !== 'open' && row.status !== 'waiting_employee') {
    throw new ConflictError('errors.helpdesk.caseDone');
  }
  const at = clockNow();
  let paused = row.pausedMinutes;
  if (row.waitingSince) paused += Math.floor((at.getTime() - row.waitingSince.getTime()) / 60_000);
  const minutes = activeMinutes(
    { openedAt: row.openedAt, pausedMinutes: paused, waitingSince: null },
    at,
  );
  if (input.body?.trim()) await addMessage(s, row.id, 'public', input.body.trim(), me, at);
  await s.tx
    .update(helpdeskCases)
    .set({
      status: 'resolved',
      resolvedAt: at,
      resolutionMinutes: minutes,
      pausedMinutes: paused,
      waitingSince: null,
      ownerUserId: row.ownerUserId ?? me,
      // A resolution is also an answer: it ends the first-response clock if nobody replied.
      ...(row.firstResponseAt === null
        ? { firstResponseAt: at, firstResponseMinutes: minutes }
        : {}),
      updatedBy: me,
    })
    .where(eq(helpdeskCases.id, row.id));
  await addMessage(s, row.id, 'system', 'resolved', me, at);
  await s.audit({
    action: 'helpdesk.case.resolve',
    entityType: AUDIT.helpCase,
    entityId: row.id,
    after: { minutes },
  });
  await notify(s, {
    event: EVENTS.caseUpdate,
    recipients: [row.requesterUserId],
    vars: { reference: row.reference },
    link: { entityType: AUDIT.helpCase, entityId: row.id },
  });
}

/** Reopen a resolved case within the days the policy gives; the time it sat resolved does not count against the clock. */
export async function reopenCase(
  s: ScopedSession,
  input: { caseId: string; body: string },
): Promise<void> {
  const me = actingUser(s);
  const loaded = await load(s, input.caseId);
  const row = loaded.row;
  if (row.status !== 'resolved' || !row.resolvedAt)
    throw new ConflictError('errors.helpdesk.notResolved');
  const at = clockNow();
  const days = await readReopenDays(s, await orgToday(s, at));
  if (!canReopen({ resolvedAt: row.resolvedAt, now: at, reopenDays: days })) {
    throw new ConflictError('errors.helpdesk.reopenWindow');
  }
  await addMessage(
    s,
    row.id,
    'public',
    trimmed(input.body, 1, MAX_BODY_LENGTH, 'errors.helpdesk.body'),
    me,
    at,
  );
  await s.tx
    .update(helpdeskCases)
    .set({
      status: 'open',
      resolvedAt: null,
      resolutionMinutes: null,
      pausedMinutes:
        row.pausedMinutes + Math.floor((at.getTime() - row.resolvedAt.getTime()) / 60_000),
      reopenedCount: row.reopenedCount + 1,
      updatedBy: me,
    })
    .where(eq(helpdeskCases.id, row.id));
  await s.audit({
    action: 'helpdesk.case.reopen',
    entityType: AUDIT.helpCase,
    entityId: row.id,
  });
}

/** The person (or the desk) closes a resolved case for good. */
export async function closeCase(s: ScopedSession, caseId: string): Promise<void> {
  const me = actingUser(s);
  const loaded = await load(s, caseId);
  if (loaded.row.status !== 'resolved') throw new ConflictError('errors.helpdesk.notResolved');
  await s.tx
    .update(helpdeskCases)
    .set({ status: 'closed', closedAt: clockNow(), updatedBy: me })
    .where(eq(helpdeskCases.id, caseId));
  await s.audit({ action: 'helpdesk.case.close', entityType: AUDIT.helpCase, entityId: caseId });
}

/** Assign or reassign the owner of a case (the desk). */
export async function assignCase(
  s: ScopedSession,
  input: { caseId: string; ownerUserId: string | null; priority?: Priority | undefined },
): Promise<void> {
  const me = actingUser(s);
  const loaded = await load(s, input.caseId);
  if (!loaded.worker) throw new NotFoundError('errors.helpdesk.notFound');
  if (input.ownerUserId) {
    // The owner is an active login that may work this category, and never the person who asked.
    const owner = await loadActor(s.tx, { orgId: s.actor.orgId, userId: input.ownerUserId });
    if (
      input.ownerUserId === loaded.row.requesterUserId ||
      !owner.active ||
      !mayWork(owner, loaded.category)
    ) {
      throw new ValidationError('errors.helpdesk.ownerNotAllowed');
    }
  }
  await s.tx
    .update(helpdeskCases)
    .set({
      ownerUserId: input.ownerUserId,
      ...(input.priority ? { priority: input.priority } : {}),
      updatedBy: me,
    })
    .where(eq(helpdeskCases.id, loaded.row.id));
  await addMessage(s, loaded.row.id, 'system', 'reassigned', me, clockNow());
  await s.audit({
    action: 'helpdesk.case.assign',
    entityType: AUDIT.helpCase,
    entityId: loaded.row.id,
    before: { ownerUserId: loaded.row.ownerUserId, priority: loaded.row.priority },
    after: { ownerUserId: input.ownerUserId, priority: input.priority ?? loaded.row.priority },
  });
}

/* ── What automation reads and sets (CORE-13) ──────────────────────────────────────────────────── */

const OPEN_CASES_LIMIT = 10_000;

export interface OpenCaseForRules {
  id: string;
  reference: string;
  priority: Priority;
  openedAt: Date;
  requesterUserId: string;
}

/**
 * Open ordinary cases waiting on the desk that the caller may work, never their own and never one of
 * a sensitive category: what an automation rule's "waiting" trigger reads. Nothing of the matter.
 */
export async function openOrdinaryCases(s: ScopedSession): Promise<OpenCaseForRules[]> {
  const me = actingUser(s);
  if (!hasPermission(s.actor, p['helpdesk.case.work'])) throw new AccessDeniedError();
  const rows = await s.tx
    .select({ row: helpdeskCases })
    .from(helpdeskCases)
    .innerJoin(helpdeskCategories, eq(helpdeskCategories.id, helpdeskCases.categoryId))
    .where(
      and(
        eq(helpdeskCases.orgId, s.actor.orgId),
        eq(helpdeskCases.status, 'open'),
        eq(helpdeskCategories.sensitive, false),
        sql`${helpdeskCases.requesterUserId} <> ${me}`,
      ),
    )
    .orderBy(asc(helpdeskCases.openedAt))
    .limit(OPEN_CASES_LIMIT);
  // A rule must not quietly stop seeing cases: it says so instead.
  if (rows.length === OPEN_CASES_LIMIT) throw new ValidationError('errors.helpdesk.tooMany');
  return rows.map(({ row }) => ({
    id: row.id,
    reference: row.reference,
    priority: row.priority as Priority,
    openedAt: row.openedAt,
    requesterUserId: row.requesterUserId,
  }));
}

/**
 * Raises the priority of an open ordinary case the caller may work. It never lowers one: the write
 * itself holds that, so an assignment made at the same moment is not undone. With `rule`, the
 * caller's right is still what is checked, and the history names the system acting for that rule.
 */
export async function raiseCasePriority(
  s: ScopedSession,
  caseId: string,
  priority: 'high' | 'urgent',
  rule?: { ruleId: string; runId: string },
): Promise<'raised' | 'already' | 'closed'> {
  const me = actingUser(s);
  const loaded = await load(s, caseId);
  if (!loaded.worker || loaded.category.sensitive) {
    throw new NotFoundError('errors.helpdesk.notFound');
  }
  const lower = PRIORITIES.slice(0, PRIORITIES.indexOf(priority));
  const [before] = await s.tx
    .select({ priority: helpdeskCases.priority, status: helpdeskCases.status })
    .from(helpdeskCases)
    .where(eq(helpdeskCases.id, loaded.row.id))
    .for('update');
  if (before?.status !== 'open') return 'closed';
  const changed = await s.tx
    .update(helpdeskCases)
    .set({ priority, updatedBy: rule ? null : me })
    .where(
      and(
        eq(helpdeskCases.id, loaded.row.id),
        eq(helpdeskCases.status, 'open'),
        inArray(helpdeskCases.priority, [...lower]),
      ),
    )
    .returning({ id: helpdeskCases.id });
  if (changed.length === 0) return 'already';
  const writer = rule
    ? new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher())
    : s;
  await writer.audit({
    action: 'helpdesk.case.priority',
    entityType: AUDIT.helpCase,
    entityId: loaded.row.id,
    before: { priority: before.priority },
    after: { priority },
    ...(rule ? { metadata: { automationRuleId: rule.ruleId, automationRunId: rule.runId } } : {}),
  });
  return 'raised';
}

/* ── FAQ ───────────────────────────────────────────────────────────────────────────────────────── */

export interface FaqView {
  id: string;
  title: string;
  body: string;
  categoryId: string | null;
  keywords: string;
  published: boolean;
}

const faqView = (r: typeof helpdeskFaq.$inferSelect): FaqView => ({
  id: r.id,
  title: r.title,
  body: r.body,
  categoryId: r.categoryId,
  keywords: r.keywords,
  published: r.published,
});

export async function listFaq(s: ScopedSession): Promise<FaqView[]> {
  actingUser(s);
  const manage = hasPermission(s.actor, p['helpdesk.faq.manage']);
  const rows = await s.tx
    .select()
    .from(helpdeskFaq)
    .where(
      and(
        eq(helpdeskFaq.orgId, s.actor.orgId),
        manage ? undefined : eq(helpdeskFaq.published, true),
      ),
    )
    .orderBy(asc(helpdeskFaq.title));
  return rows.map(faqView);
}

export async function getFaq(s: ScopedSession, id: string): Promise<FaqView> {
  const rows = await listFaq(s);
  const found = rows.find((r) => r.id === id);
  if (!found) throw new NotFoundError('errors.helpdesk.faqNotFound');
  return found;
}

export async function saveFaq(
  s: ScopedSession,
  input: {
    id?: string | undefined;
    title: string;
    body: string;
    categoryId?: string | null | undefined;
    keywords?: string | undefined;
    published: boolean;
  },
): Promise<string> {
  actingUser(s);
  if (!hasPermission(s.actor, p['helpdesk.faq.manage'])) throw new AccessDeniedError();
  const values = {
    title: trimmed(input.title, 3, 200, 'errors.helpdesk.subject'),
    body: trimmed(input.body, 3, MAX_BODY_LENGTH, 'errors.helpdesk.body'),
    categoryId: input.categoryId ?? null,
    keywords: (input.keywords ?? '').trim().slice(0, 500),
    published: input.published,
    updatedBy: s.actor.userId,
  };
  let id = input.id;
  if (id) {
    const [updated] = await s.tx
      .update(helpdeskFaq)
      .set(values)
      .where(and(eq(helpdeskFaq.orgId, s.actor.orgId), eq(helpdeskFaq.id, id)))
      .returning({ id: helpdeskFaq.id });
    if (!updated) throw new NotFoundError('errors.helpdesk.faqNotFound');
  } else {
    const [created] = await s.tx
      .insert(helpdeskFaq)
      .values({ orgId: s.actor.orgId, ...values, createdBy: s.actor.userId })
      .returning({ id: helpdeskFaq.id });
    id = created!.id;
  }
  await s.audit({
    action: input.id ? 'helpdesk.faq.update' : 'helpdesk.faq.create',
    entityType: AUDIT.faq,
    entityId: id,
    after: { published: input.published },
  });
  return id;
}

/** Articles offered while the person types the subject: words of three letters or more, best match first. */
export async function suggestFaq(s: ScopedSession, typed: string): Promise<FaqView[]> {
  actingUser(s);
  const words = [
    ...new Set(
      typed
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3),
    ),
  ].slice(0, 8);
  if (words.length === 0) return [];
  const rows = await s.tx
    .select()
    .from(helpdeskFaq)
    .where(and(eq(helpdeskFaq.orgId, s.actor.orgId), eq(helpdeskFaq.published, true)));
  return rows
    .map((r) => {
      const title = r.title.toLowerCase();
      const rest = `${r.keywords} ${r.body}`.toLowerCase();
      const score = words.reduce(
        (sum, w) => sum + (title.includes(w) ? 3 : 0) + (rest.includes(w) ? 1 : 0),
        0,
      );
      return { r, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.r.title.localeCompare(b.r.title))
    .slice(0, 5)
    .map((x) => faqView(x.r));
}

/* ── For the home ──────────────────────────────────────────────────────────────────────────────── */

export interface HelpdeskWork {
  /** The person's cases waiting for their answer. */
  waitingOnMe: number;
  /** The desk: open cases the caller may work, those unassigned and those breaching a target. */
  desk: { open: number; mine: number; unassigned: number; breaching: number } | null;
  /** Sits on a committee now: only then does the home ask the confidential area anything. */
  committeeMember: boolean;
}

interface HomeRow extends Record<string, unknown> {
  waiting: number;
  open: number;
  mine: number;
  unassigned: number;
  breaching: number;
  member: boolean;
}

/**
 * What the home asks, in ONE query (the home keeps a budget): the cases waiting for the person, and for
 * the desk the open ones they may work with how many are unowned, theirs and past a target, counted
 * in the database with the same clock rule as `activeMinutes`; and whether they sit on a committee.
 */
export async function helpdeskWork(s: ScopedSession): Promise<HelpdeskWork> {
  const me = actingUser(s);
  const works = hasPermission(s.actor, p['helpdesk.case.work']);
  const groups = [...roleKeysOfActor(s.actor)];
  const inGroup = groups.length
    ? sql`owner_role_key in (${sql.join(
        groups.map((g) => sql`${g}`),
        sql`, `,
      )})`
    : sql`false`;
  const desk = sql`(${works}::boolean and requester_user_id <> ${me}::uuid and (not sensitive or ${inGroup}))`;
  const result = await s.tx.execute<HomeRow>(sql`
    with base as (
      select c.requester_user_id, c.owner_user_id, c.status, c.first_response_minutes,
             k.sensitive, k.owner_role_key, t.first_response_hours, t.resolution_hours,
             greatest(0, floor(
               extract(epoch from (${clockNow().toISOString()}::timestamptz - c.opened_at)) / 60
               - c.paused_minutes
               - case when c.waiting_since is not null
                   then extract(epoch from (${clockNow().toISOString()}::timestamptz - c.waiting_since)) / 60
                   else 0 end
             )) as running
        from helpdesk_cases c
        join helpdesk_categories k on k.id = c.category_id
        left join helpdesk_category_targets t on t.category_id = c.category_id and t.priority = c.priority
       where c.org_id = ${s.actor.orgId}::uuid and c.status in ('open', 'waiting_employee')
    )
    select
      (count(*) filter (where requester_user_id = ${me}::uuid and status = 'waiting_employee'))::int as waiting,
      (count(*) filter (where ${desk}))::int as open,
      (count(*) filter (where ${desk} and owner_user_id = ${me}::uuid))::int as mine,
      (count(*) filter (where ${desk} and owner_user_id is null))::int as unassigned,
      (count(*) filter (where ${desk} and first_response_hours is not null and (
          (first_response_minutes is null and running > first_response_hours * 60)
          or running > resolution_hours * 60)))::int as breaching,
      exists (
        select 1 from committee_members m
         where m.org_id = ${s.actor.orgId}::uuid and m.user_id = ${me}::uuid and m.left_at is null
      ) as member
    from base
  `);
  const r = result.rows[0];
  return {
    waitingOnMe: r?.waiting ?? 0,
    desk: works
      ? {
          open: r?.open ?? 0,
          mine: r?.mine ?? 0,
          unassigned: r?.unassigned ?? 0,
          breaching: r?.breaching ?? 0,
        }
      : null,
    committeeMember: r?.member === true,
  };
}

export interface CaseMatch {
  id: string;
  reference: string;
  subject: string;
  categoryName: string;
  requesterName: string;
  status: CaseStatus;
}

/**
 * Global search (UI-07): ordinary help cases the viewer may open (the rule of `getCase`) where the
 * reference, subject and requester's name hold every word, newest first: their own, and for a desk
 * worker other people's, a sensitive category's only for its owner group. Messages are not
 * searched. Confidential matters are never searched. One statement. `words` are lower case.
 */
export async function findCases(
  s: ScopedSession,
  words: readonly string[],
  limit: number,
): Promise<CaseMatch[]> {
  const me = s.actor.userId;
  if (words.length === 0 || !me) return [];
  const own = hasPermission(s.actor, p['helpdesk.case.read'])
    ? eq(helpdeskCases.requesterUserId, me)
    : null;
  const groups = [...roleKeysOfActor(s.actor)];
  const worked = hasPermission(s.actor, p['helpdesk.case.work'])
    ? and(
        sql`${helpdeskCases.requesterUserId} <> ${me}`,
        groups.length > 0
          ? or(
              eq(helpdeskCategories.sensitive, false),
              inArray(helpdeskCategories.ownerRoleKey, groups),
            )
          : eq(helpdeskCategories.sensitive, false),
      )
    : null;
  if (!own && !worked) return [];
  const text = sql`lower(concat_ws(' ', ${helpdeskCases.reference}, ${helpdeskCases.subject}, ${users.name}))`;
  const rows = await s.tx
    .select({
      id: helpdeskCases.id,
      reference: helpdeskCases.reference,
      subject: helpdeskCases.subject,
      categoryName: helpdeskCategories.name,
      requesterName: users.name,
      status: helpdeskCases.status,
    })
    .from(helpdeskCases)
    .innerJoin(helpdeskCategories, eq(helpdeskCategories.id, helpdeskCases.categoryId))
    .innerJoin(users, eq(users.id, helpdeskCases.requesterUserId))
    .where(
      and(
        eq(helpdeskCases.orgId, s.actor.orgId),
        or(...[own, worked].filter((part) => part != null)),
        ...words.map((word) => sql`strpos(${text}, ${word}) > 0`),
      ),
    )
    .orderBy(desc(helpdeskCases.openedAt), desc(helpdeskCases.id))
    .limit(limit);
  return rows.map((row) => ({ ...row, status: row.status as CaseStatus }));
}
