import { and, asc, eq, inArray, isNull, or, sql } from '@solarhr/db/orm';
import {
  legalEntityRegistrations,
  roleAssignments,
  roles,
  statutoryChallans,
  statutoryFilings,
  statutoryObligations,
  statutoryOwners,
  statutorySettings,
  users,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { payrollRunToday } from '@solarhr/module-payroll-run';
import { AUDIT } from './constants';
import { require_ } from './context';
import { calendarEntitiesResource, obligationsResource } from './resources';
import { dueLookup, ruleBook, type Gap } from './rules';
import {
  HAS_FILING,
  addMonths,
  daysBetween,
  financialYear,
  obligationsFor,
  statusOf,
  type CalendarItem,
  type CalendarStatus,
  type ObligationKind,
} from './pure';

/*
 * The compliance calendar: obligations per legal entity from its registrations and the rule packs,
 * their owners, reminder settings and status. Rows exist in the database only once something happens
 * to an obligation (an owner is named, a filing is prepared, a challan is recorded, a reminder is
 * sent); the calendar itself is computed.
 */

export interface Settings {
  leadDays: number[];
  dueSoonDays: number;
  fallbackRoleKey: string;
}

export const DEFAULT_SETTINGS: Settings = {
  leadDays: [7, 3, 1],
  dueSoonDays: 7,
  fallbackRoleKey: 'hr_admin',
};

export async function getSettings(s: ScopedSession): Promise<Settings> {
  const [row] = await s.tx
    .select()
    .from(statutorySettings)
    .where(eq(statutorySettings.orgId, s.actor.orgId));
  return row
    ? { leadDays: row.leadDays, dueSoonDays: row.dueSoonDays, fallbackRoleKey: row.fallbackRoleKey }
    : DEFAULT_SETTINGS;
}

/** Changes the reminder lead days, the "due soon" window and the fallback role. Needs `statutory.settings.manage`. */
export async function saveSettings(s: ScopedSession, input: Settings): Promise<Settings> {
  require_(s, 'statutory.settings.manage');
  const lead = [...new Set(input.leadDays)].filter((n) => Number.isInteger(n));
  if (lead.length > 8 || lead.some((n) => n < 1 || n > 60))
    throw new ValidationError('errors.statutory.leadDays');
  if (!Number.isInteger(input.dueSoonDays) || input.dueSoonDays < 0 || input.dueSoonDays > 60)
    throw new ValidationError('errors.statutory.dueSoon');
  const [role] = await s.tx
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, input.fallbackRoleKey)));
  if (!role) throw new ValidationError('errors.statutory.noSuchRole');
  const values = {
    leadDays: lead.sort((a, b) => b - a),
    dueSoonDays: input.dueSoonDays,
    fallbackRoleKey: input.fallbackRoleKey,
  };
  await s.tx
    .insert(statutorySettings)
    .values({
      orgId: s.actor.orgId,
      ...values,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoUpdate({
      target: statutorySettings.orgId,
      set: { ...values, updatedBy: s.actor.userId },
    });
  await s.audit({
    action: 'statutory.settings.changed',
    entityType: AUDIT.settings,
    entityId: s.actor.orgId,
    metadata: {
      leadDays: values.leadDays,
      dueSoonDays: values.dueSoonDays,
      fallback: values.fallbackRoleKey,
    },
  });
  return values;
}

// ---------------------------------------------------------------------------------------------
// Owners

export interface OwnerRef {
  type: 'role' | 'user';
  ref: string;
}

export interface OwnerView extends OwnerRef {
  label: string;
  /** Where the owner came from: this obligation, the entity's setting, or the organisation's fallback. */
  source: 'obligation' | 'entity_kind' | 'entity' | 'fallback';
}

export interface OwnerRow {
  id: string;
  legalEntityId: string;
  kind: ObligationKind | null;
  type: 'role' | 'user';
  ref: string;
  label: string;
}

async function labelOf(
  s: ScopedSession,
  owner: OwnerRef,
  cache: Map<string, string> = new Map(),
): Promise<string> {
  const key = `${owner.type}:${owner.ref}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  const label = await labelOfUncached(s, owner);
  cache.set(key, label);
  return label;
}

async function labelOfUncached(s: ScopedSession, owner: OwnerRef): Promise<string> {
  if (owner.type === 'role') {
    const [role] = await s.tx
      .select({ name: roles.name })
      .from(roles)
      .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, owner.ref)));
    return role?.name ?? owner.ref;
  }
  const [u] = await s.tx
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), eq(users.id, owner.ref)));
  return u?.name ?? '';
}

/** The owners set per entity (and kind). Needs `statutory.calendar.read`. */
export async function listOwners(s: ScopedSession): Promise<OwnerRow[]> {
  require_(s, 'statutory.calendar.read');
  const entities = await s.list(calendarEntitiesResource);
  if (entities.length === 0) return [];
  const rows = await s.tx
    .select()
    .from(statutoryOwners)
    .where(
      and(
        eq(statutoryOwners.orgId, s.actor.orgId),
        inArray(
          statutoryOwners.legalEntityId,
          entities.map((e) => e.id),
        ),
      ),
    )
    .orderBy(asc(statutoryOwners.createdAt));
  const out: OwnerRow[] = [];
  for (const r of rows)
    out.push({
      id: r.id,
      legalEntityId: r.legalEntityId,
      kind: (r.kind as ObligationKind | null) ?? null,
      type: r.ownerType as 'role' | 'user',
      ref: r.ownerRef,
      label: await labelOf(s, { type: r.ownerType as 'role' | 'user', ref: r.ownerRef }),
    });
  return out;
}

async function checkOwner(s: ScopedSession, owner: OwnerRef): Promise<void> {
  if (owner.type === 'role') {
    const [role] = await s.tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, owner.ref)));
    if (!role) throw new ValidationError('errors.statutory.noSuchRole');
  } else {
    const [u] = await s.tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.orgId, s.actor.orgId),
          eq(users.id, owner.ref),
          eq(users.status, 'active'),
          eq(users.userType, 'staff'),
        ),
      );
    if (!u) throw new ValidationError('errors.statutory.noSuchUser');
  }
}

/** Names the owner of an entity's obligations (all kinds, or one kind); `owner: null` clears it. Needs `statutory.settings.manage`. */
export async function setEntityOwner(
  s: ScopedSession,
  input: { legalEntityId: string; kind: ObligationKind | null; owner: OwnerRef | null },
): Promise<void> {
  require_(s, 'statutory.settings.manage');
  await s.get(calendarEntitiesResource, input.legalEntityId);
  const where = and(
    eq(statutoryOwners.orgId, s.actor.orgId),
    eq(statutoryOwners.legalEntityId, input.legalEntityId),
    input.kind ? eq(statutoryOwners.kind, input.kind) : isNull(statutoryOwners.kind),
  );
  if (input.owner === null) {
    await s.tx.delete(statutoryOwners).where(where);
  } else {
    await checkOwner(s, input.owner);
    const [existing] = await s.tx
      .select({ id: statutoryOwners.id })
      .from(statutoryOwners)
      .where(where);
    if (existing)
      await s.tx
        .update(statutoryOwners)
        .set({ ownerType: input.owner.type, ownerRef: input.owner.ref, updatedBy: s.actor.userId })
        .where(eq(statutoryOwners.id, existing.id));
    else
      await s.tx.insert(statutoryOwners).values({
        orgId: s.actor.orgId,
        legalEntityId: input.legalEntityId,
        kind: input.kind,
        ownerType: input.owner.type,
        ownerRef: input.owner.ref,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      });
  }
  await s.audit({
    action: 'statutory.owner.changed',
    entityType: AUDIT.owner,
    entityId: input.legalEntityId,
    metadata: { kind: input.kind, type: input.owner?.type ?? null },
  });
}

/** Names the owner of one obligation only (a person away, a handover). Needs `statutory.settings.manage`. */
export async function setObligationOwner(
  s: ScopedSession,
  input: { obligationId: string; owner: OwnerRef | null },
): Promise<void> {
  require_(s, 'statutory.settings.manage');
  const row = await s.get(obligationsResource, input.obligationId);
  if (input.owner) await checkOwner(s, input.owner);
  await s.tx
    .update(statutoryObligations)
    .set({
      ownerType: input.owner?.type ?? null,
      ownerRef: input.owner?.ref ?? null,
      updatedBy: s.actor.userId,
    })
    .where(eq(statutoryObligations.id, row.id));
  await s.audit({
    action: 'statutory.owner.changed',
    entityType: AUDIT.obligation,
    entityId: row.id,
    metadata: { kind: row.kind, type: input.owner?.type ?? null },
  });
}

/** The user ids an owner resolves to on a date: the user, or everyone holding the role for the entity. */
export async function ownerUsers(
  s: ScopedSession,
  owner: OwnerRef,
  legalEntityId: string,
  onDate: string,
): Promise<string[]> {
  if (owner.type === 'user') {
    const [u] = await s.tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(eq(users.orgId, s.actor.orgId), eq(users.id, owner.ref), eq(users.status, 'active')),
      );
    return u ? [u.id] : [];
  }
  const rows = await s.tx
    .selectDistinct({ userId: roleAssignments.userId })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, s.actor.orgId),
        eq(roles.key, owner.ref),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
        sql`${roleAssignments.effectiveFrom} <= ${onDate}`,
        sql`(${roleAssignments.effectiveTo} is null or ${roleAssignments.effectiveTo} >= ${onDate})`,
        or(
          eq(roleAssignments.scopeType, 'all'),
          and(eq(roleAssignments.scopeType, 'entity'), eq(roleAssignments.scopeRef, legalEntityId)),
        ),
      ),
    );
  return rows.map((r) => r.userId);
}

// ---------------------------------------------------------------------------------------------
// Obligations

export interface ObligationKey {
  legalEntityId: string;
  kind: ObligationKind;
  stateCode: string | null;
  periodFrom: string;
}

/** The row of an obligation, made on first use. Runs in the caller's transaction. */
export async function ensureObligation(
  s: ScopedSession,
  key: ObligationKey,
): Promise<typeof statutoryObligations.$inferSelect> {
  const where = and(
    eq(statutoryObligations.orgId, s.actor.orgId),
    eq(statutoryObligations.legalEntityId, key.legalEntityId),
    eq(statutoryObligations.kind, key.kind),
    key.stateCode
      ? eq(statutoryObligations.stateCode, key.stateCode)
      : isNull(statutoryObligations.stateCode),
    eq(statutoryObligations.periodFrom, key.periodFrom),
  );
  const [found] = await s.tx.select().from(statutoryObligations).where(where);
  if (found) return found;
  const [made] = await s.tx
    .insert(statutoryObligations)
    .values({
      orgId: s.actor.orgId,
      legalEntityId: key.legalEntityId,
      kind: key.kind,
      stateCode: key.stateCode,
      periodFrom: key.periodFrom,
      createdBy: s.actor.userId,
    })
    .onConflictDoNothing()
    .returning();
  if (made) return made;
  const [again] = await s.tx.select().from(statutoryObligations).where(where);
  if (!again) throw new ConflictError('errors.statutory.obligation');
  return again;
}

/**
 * Opens an obligation of the calendar for work (a filing page): checks that the calendar really has
 * it, so a made-up month or state cannot be opened. Needs `statutory.filing.read`.
 */
export async function openObligation(
  s: ScopedSession,
  key: ObligationKey,
): Promise<{ obligationId: string }> {
  require_(s, 'statutory.filing.read');
  await s.get(calendarEntitiesResource, key.legalEntityId);
  if (!/^\d{4}-\d{2}-01$/.test(key.periodFrom)) throw new ValidationError('errors.core.badDate');
  const calendar = await entityItems(s, key.legalEntityId, key.periodFrom, 1);
  const hit = calendar.items.find(
    (i) => i.kind === key.kind && (i.stateCode ?? null) === (key.stateCode ?? null),
  );
  if (!hit) throw new NotFoundError();
  const row = await ensureObligation(s, key);
  return { obligationId: row.id };
}

// ---------------------------------------------------------------------------------------------
// The calendar

export interface CalendarRow {
  key: string;
  obligationId: string | null;
  legalEntityId: string;
  entityName: string;
  kind: ObligationKind;
  stateCode: string | null;
  periodFrom: string;
  periodTo: string;
  dueDate: string;
  returnDueDate: string | null;
  status: CalendarStatus;
  /** Days until the due date; negative once it has passed. */
  daysToDue: number;
  owner: OwnerView;
  hasFiling: boolean;
  filingStatus: 'open' | 'prepared' | 'filed' | 'paid' | null;
  confirmed: { filed: boolean; paid: boolean };
  /** A record waits for its second person. */
  pending: { filed: boolean; paid: boolean };
}

export interface Calendar {
  today: string;
  fromMonth: string;
  months: number;
  entities: { id: string; name: string }[];
  rows: CalendarRow[];
  /** Obligations the rule packs cannot date (a state with no due-date rule): shown, never dropped. */
  gaps: Gap[];
  /** Entities with no registration at all: nothing to track until one is entered. */
  unregistered: { id: string; name: string }[];
  settings: Settings;
  counts: Record<CalendarStatus, number>;
}

export async function entityItems(
  s: ScopedSession,
  legalEntityId: string,
  fromMonth: string,
  months: number,
  gaps: Gap[] = [],
): Promise<{ items: CalendarItem[]; registrations: number }> {
  const regs = await s.tx
    .select()
    .from(legalEntityRegistrations)
    .where(
      and(
        eq(legalEntityRegistrations.orgId, s.actor.orgId),
        eq(legalEntityRegistrations.legalEntityId, legalEntityId),
      ),
    );
  const book = await ruleBook(s);
  const items = obligationsFor({
    registrations: regs.map((r) => ({
      kind: r.kind,
      stateCode: r.stateCode,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo,
    })),
    due: dueLookup(book, gaps),
    fromMonth,
    months,
  });
  return { items, registrations: regs.length };
}

async function ownerFor(
  s: ScopedSession,
  ob: { ownerType: string | null; ownerRef: string | null } | undefined,
  entityId: string,
  kind: ObligationKind,
  owners: (typeof statutoryOwners.$inferSelect)[],
  settings: Settings,
  labels: Map<string, string>,
): Promise<OwnerView> {
  if (ob?.ownerType && ob.ownerRef) {
    const owner = { type: ob.ownerType as 'role' | 'user', ref: ob.ownerRef };
    return { ...owner, label: await labelOf(s, owner, labels), source: 'obligation' };
  }
  const forKind = owners.find((o) => o.legalEntityId === entityId && o.kind === kind);
  const forEntity = owners.find((o) => o.legalEntityId === entityId && o.kind === null);
  const hit = forKind ?? forEntity;
  if (hit) {
    const owner = { type: hit.ownerType as 'role' | 'user', ref: hit.ownerRef };
    return {
      ...owner,
      label: await labelOf(s, owner, labels),
      source: forKind ? 'entity_kind' : 'entity',
    };
  }
  const fallback: OwnerRef = { type: 'role', ref: settings.fallbackRoleKey };
  return { ...fallback, label: await labelOf(s, fallback, labels), source: 'fallback' };
}

/**
 * The calendar for the entities the caller may see: the obligations of `months` months from
 * `fromMonth` (default: this financial year), each with its due date from the packs, owner and
 * status. Needs `statutory.calendar.read`; scoped by legal entity.
 */
export async function getCalendar(
  s: ScopedSession,
  input: {
    legalEntityId?: string | undefined;
    fromMonth?: string | undefined;
    months?: number | undefined;
  } = {},
): Promise<Calendar> {
  require_(s, 'statutory.calendar.read');
  const today = await payrollRunToday(s);
  const fromMonth = input.fromMonth ?? financialYear(today).from;
  if (!/^\d{4}-\d{2}-01$/.test(fromMonth)) throw new ValidationError('errors.core.badDate');
  const months = Math.min(Math.max(input.months ?? 12, 1), 24);
  const settings = await getSettings(s);
  let entities = await s.list(calendarEntitiesResource);
  if (input.legalEntityId) {
    entities = entities.filter((e) => e.id === input.legalEntityId);
    if (entities.length === 0) throw new NotFoundError();
  }
  const gaps: Gap[] = [];
  const labels = new Map<string, string>();
  const unregistered: Calendar['unregistered'] = [];
  const rows: CalendarRow[] = [];
  const obligations =
    entities.length === 0
      ? []
      : await s.tx
          .select()
          .from(statutoryObligations)
          .where(
            and(
              eq(statutoryObligations.orgId, s.actor.orgId),
              inArray(
                statutoryObligations.legalEntityId,
                entities.map((e) => e.id),
              ),
              sql`${statutoryObligations.periodFrom} >= ${fromMonth}`,
              sql`${statutoryObligations.periodFrom} < ${addMonths(fromMonth, months)}`,
            ),
          );
  const ids = obligations.map((o) => o.id);
  const filings = ids.length
    ? await s.tx.select().from(statutoryFilings).where(inArray(statutoryFilings.obligationId, ids))
    : [];
  const challans = ids.length
    ? await s.tx
        .select()
        .from(statutoryChallans)
        .where(
          and(
            inArray(statutoryChallans.obligationId, ids),
            inArray(statutoryChallans.status, ['pending', 'confirmed']),
          ),
        )
    : [];
  const owners = entities.length
    ? await s.tx.select().from(statutoryOwners).where(eq(statutoryOwners.orgId, s.actor.orgId))
    : [];
  for (const entity of entities) {
    const { items, registrations } = await entityItems(s, entity.id, fromMonth, months, gaps);
    if (registrations === 0) unregistered.push({ id: entity.id, name: entity.legalName });
    for (const item of items) {
      const ob = obligations.find(
        (o) =>
          o.legalEntityId === entity.id &&
          o.kind === item.kind &&
          (o.stateCode ?? null) === (item.stateCode ?? null) &&
          o.periodFrom === item.periodFrom,
      );
      const mine = ob ? challans.filter((c) => c.obligationId === ob.id) : [];
      const confirmed = {
        filed: mine.some((c) => c.kind === 'filed' && c.status === 'confirmed'),
        paid: mine.some((c) => c.kind === 'paid' && c.status === 'confirmed'),
      };
      const filing = ob ? filings.find((f) => f.obligationId === ob.id) : undefined;
      rows.push({
        key: `${entity.id}:${item.kind}:${item.stateCode ?? ''}:${item.periodFrom}`,
        obligationId: ob?.id ?? null,
        legalEntityId: entity.id,
        entityName: entity.legalName,
        kind: item.kind,
        stateCode: item.stateCode,
        periodFrom: item.periodFrom,
        periodTo: item.periodTo,
        dueDate: item.dueDate,
        returnDueDate: item.returnDueDate,
        status: statusOf({
          kind: item.kind,
          dueDate: item.dueDate,
          today,
          dueSoonDays: settings.dueSoonDays,
          confirmed,
        }),
        daysToDue: daysBetween(today, item.dueDate),
        owner: await ownerFor(s, ob, entity.id, item.kind, owners, settings, labels),
        hasFiling: HAS_FILING[item.kind],
        filingStatus: (filing?.status as CalendarRow['filingStatus']) ?? null,
        confirmed,
        pending: {
          filed: mine.some((c) => c.kind === 'filed' && c.status === 'pending'),
          paid: mine.some((c) => c.kind === 'paid' && c.status === 'pending'),
        },
      });
    }
  }
  rows.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) ||
      a.entityName.localeCompare(b.entityName) ||
      a.kind.localeCompare(b.kind) ||
      (a.stateCode ?? '').localeCompare(b.stateCode ?? ''),
  );
  const counts: Calendar['counts'] = { upcoming: 0, due_soon: 0, overdue: 0, filed: 0, paid: 0 };
  for (const r of rows) counts[r.status] += 1;
  return {
    today,
    fromMonth,
    months,
    entities: entities.map((e) => ({ id: e.id, name: e.legalName })),
    rows,
    gaps,
    unregistered,
    settings,
    counts,
  };
}

/** The entities the caller may see, for pickers. Needs `statutory.calendar.read`. */
export async function calendarEntities(s: ScopedSession): Promise<{ id: string; name: string }[]> {
  require_(s, 'statutory.calendar.read');
  const entities = await s.list(calendarEntitiesResource);
  return entities.map((e) => ({ id: e.id, name: e.legalName }));
}

export interface RegistrationRow {
  id: string;
  legalEntityId: string;
  entityName: string;
  kind: string;
  stateCode: string | null;
  registrationNumber: string;
  authority: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

/** The registrations (PF, ESI, PT, LWF, TAN, ...) of the entities the caller may see, read from core. Needs `statutory.calendar.read`. */
export async function listRegistrations(s: ScopedSession): Promise<RegistrationRow[]> {
  require_(s, 'statutory.calendar.read');
  const entities = await s.list(calendarEntitiesResource);
  if (entities.length === 0) return [];
  const rows = await s.tx
    .select()
    .from(legalEntityRegistrations)
    .where(
      and(
        eq(legalEntityRegistrations.orgId, s.actor.orgId),
        inArray(
          legalEntityRegistrations.legalEntityId,
          entities.map((e) => e.id),
        ),
      ),
    )
    .orderBy(asc(legalEntityRegistrations.kind), asc(legalEntityRegistrations.effectiveFrom));
  const name = new Map(entities.map((e) => [e.id, e.legalName]));
  return rows.map((r) => ({
    id: r.id,
    legalEntityId: r.legalEntityId,
    entityName: name.get(r.legalEntityId) ?? '',
    kind: r.kind,
    stateCode: r.stateCode,
    registrationNumber: r.registrationNumber,
    authority: r.authority,
    effectiveFrom: r.effectiveFrom,
    effectiveTo: r.effectiveTo,
  }));
}

export interface FilingDueFact {
  id: string;
  kind: ObligationKind;
  dueDate: string;
  overdue: boolean;
}

/**
 * Obligations the signed-in person owns (named, or through a role they hold) that are due soon or
 * overdue, for the home's "filings due" row. Empty for a person without the calendar right.
 */
export async function myFilingsDue(s: ScopedSession): Promise<FilingDueFact[]> {
  if (
    !s.actor.userId ||
    !s.actor.grants.some(
      (g) =>
        g.permission === 'statutory.calendar.read' ||
        g.permission === 'statutory.*' ||
        g.permission === '*',
    )
  )
    return [];
  const today = await payrollRunToday(s);
  const cal = await getCalendar(s, {
    fromMonth: addMonths(`${today.slice(0, 7)}-01`, -4),
    months: 7,
  });
  const roleKeys = new Set(s.actor.grants.map((g) => g.roleKey));
  return cal.rows
    .filter(
      (r) =>
        (r.status === 'due_soon' || r.status === 'overdue') &&
        ((r.owner.type === 'user' && r.owner.ref === s.actor.userId) ||
          (r.owner.type === 'role' && roleKeys.has(r.owner.ref))),
    )
    .map((r) => ({ id: r.key, kind: r.kind, dueDate: r.dueDate, overdue: r.status === 'overdue' }));
}

export interface SettingsOverview {
  settings: Settings;
  owners: OwnerRow[];
  registrations: RegistrationRow[];
  /** Role keys an owner or the fallback may be (staff roles of the organisation). */
  roles: { key: string; name: string }[];
  /** Active staff logins a named owner may be. */
  staff: { id: string; name: string }[];
}

/** Everything the settings page shows in one read. Needs `statutory.calendar.read`. */
export async function settingsOverview(s: ScopedSession): Promise<SettingsOverview> {
  require_(s, 'statutory.calendar.read');
  const settings = await getSettings(s);
  const owners = await listOwners(s);
  const registrations = await listRegistrations(s);
  const roleRows = await s.tx
    .select({ key: roles.key, name: roles.name })
    .from(roles)
    .where(eq(roles.orgId, s.actor.orgId))
    .orderBy(asc(roles.name));
  const staff = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(eq(users.orgId, s.actor.orgId), eq(users.status, 'active'), eq(users.userType, 'staff')),
    )
    .orderBy(asc(users.name))
    .limit(300);
  return { settings, owners, registrations, roles: roleRows, staff };
}

/** The organisation's date now, computed on the server for screens that need a default date. Needs `statutory.calendar.read`. */
export async function calendarToday(s: ScopedSession): Promise<string> {
  require_(s, 'statutory.calendar.read');
  return payrollRunToday(s);
}
