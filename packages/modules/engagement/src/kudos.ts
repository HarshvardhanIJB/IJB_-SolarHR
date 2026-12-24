import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, isNull } from '@solarhr/db/orm';
import {
  engagementAwardTypes,
  engagementAwards,
  engagementKudos,
  engagementValues,
} from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { now } from './clock';
import {
  me,
  meOrNull,
  orgDays,
  orgToday,
  peopleOn,
  personNames,
  requirePermission,
} from './context';
import { LINKS, engagementEvents, tell } from './events';

/*
 * Thank-you notes between colleagues, tied to a company value, and the feed they and the announced
 * awards appear on. HR can hide a note with a reason; the note itself is never edited.
 */

export const KUDOS_LIMIT = 500;

export const kudosInput = z.strictObject({
  toPersonId: z.uuid(),
  valueId: z.uuid(),
  message: z.string().trim().min(1).max(KUDOS_LIMIT),
});

export interface NamedItem {
  id: string;
  name: string;
  description: string;
  active: boolean;
}

export async function listValues(s: ScopedSession): Promise<NamedItem[]> {
  requirePermission(s.actor, 'engagement.kudos.read');
  const rows = await s.tx
    .select()
    .from(engagementValues)
    .where(eq(engagementValues.orgId, s.actor.orgId))
    .orderBy(asc(engagementValues.sortOrder), asc(engagementValues.name));
  const all = hasPermission(s.actor, 'engagement.value.manage');
  return rows
    .filter((r) => all || r.active)
    .map(({ id, name, description, active }) => ({ id, name, description, active }));
}

export async function listAwardTypes(s: ScopedSession): Promise<NamedItem[]> {
  requirePermission(s.actor, 'engagement.kudos.read');
  const rows = await s.tx
    .select()
    .from(engagementAwardTypes)
    .where(eq(engagementAwardTypes.orgId, s.actor.orgId))
    .orderBy(asc(engagementAwardTypes.name));
  const all = hasPermission(s.actor, 'engagement.value.manage');
  return rows
    .filter((r) => all || r.active)
    .map(({ id, name, description, active }) => ({ id, name, description, active }));
}

export const namedItemInput = z.strictObject({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200).default(''),
  active: z.boolean().default(true),
});

async function saveNamed(
  s: ScopedSession,
  table: typeof engagementValues | typeof engagementAwardTypes,
  entityType: string,
  raw: z.input<typeof namedItemInput>,
): Promise<{ id: string }> {
  requirePermission(s.actor, 'engagement.value.manage');
  // The two tables share every column this writes.
  const named = table as unknown as typeof engagementAwardTypes;
  const parsed = namedItemInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.engagement.value');
  const { id, ...values } = parsed.data;
  if (id) {
    const [row] = await s.tx
      .update(named)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(and(eq(named.orgId, s.actor.orgId), eq(named.id, id)))
      .returning({ id: named.id });
    if (!row) throw new NotFoundError();
    await s.audit({ action: `${entityType}.update`, entityType, entityId: id, after: values });
    return row;
  }
  // The key is only the seed's handle; a new item gets one of its own.
  const [row] = await s.tx
    .insert(named)
    .values({
      ...values,
      orgId: s.actor.orgId,
      key: randomUUID(),
      createdBy: s.actor.userId,
    })
    .returning({ id: named.id });
  await s.audit({ action: `${entityType}.create`, entityType, entityId: row!.id, after: values });
  return row!;
}

export const saveValue = (s: ScopedSession, raw: z.input<typeof namedItemInput>) =>
  saveNamed(s, engagementValues, 'engagement.value', raw);

export const saveAwardType = (s: ScopedSession, raw: z.input<typeof namedItemInput>) =>
  saveNamed(s, engagementAwardTypes, 'engagement.award_type', raw);

export interface Colleague {
  personId: string;
  name: string;
  title: string;
}

/** Everyone who works here but me: whom I may thank or nominate. */
export async function colleagues(s: ScopedSession): Promise<Colleague[]> {
  requirePermission(s.actor, 'engagement.kudos.give');
  const everyone = await peopleOn(s, await orgToday(s));
  return [...everyone.values()]
    .filter((p) => p.userId !== s.actor.userId || !s.actor.userId)
    .map(({ personId, name, title }) => ({ personId, name, title }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function giveKudos(
  s: ScopedSession,
  raw: z.input<typeof kudosInput>,
): Promise<{ id: string }> {
  requirePermission(s.actor, 'engagement.kudos.give');
  const parsed = kudosInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.engagement.kudos');
  const input = parsed.data;
  const everyone = await peopleOn(s, await orgToday(s));
  const own = await me(s, everyone);
  if (input.toPersonId === own.personId) throw new ConflictError('errors.engagement.kudosSelf');
  const to = everyone.get(input.toPersonId);
  if (!to) throw new NotFoundError();
  const [value] = await s.tx
    .select({ id: engagementValues.id })
    .from(engagementValues)
    .where(
      and(
        eq(engagementValues.orgId, s.actor.orgId),
        eq(engagementValues.id, input.valueId),
        eq(engagementValues.active, true),
      ),
    );
  if (!value) throw new ValidationError('errors.engagement.kudos');
  const [row] = await s.tx
    .insert(engagementKudos)
    .values({ orgId: s.actor.orgId, fromPersonId: own.personId, ...input, createdAt: now() })
    .returning({ id: engagementKudos.id });
  await s.audit({
    action: 'engagement.kudos.give',
    entityType: 'engagement.kudos',
    entityId: row!.id,
    metadata: { toPersonId: input.toPersonId, valueId: input.valueId },
  });
  await tell(
    s,
    engagementEvents.kudos,
    [to.userId],
    { person: own.name },
    LINKS.person(to.personId),
  );
  return row!;
}

export const hideInput = z.strictObject({
  id: z.uuid(),
  reason: z.string().trim().min(3).max(200),
});

export async function hideKudos(s: ScopedSession, raw: z.input<typeof hideInput>): Promise<void> {
  requirePermission(s.actor, 'engagement.kudos.moderate');
  const parsed = hideInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.engagement.hideReason');
  const { id, reason } = parsed.data;
  const [row] = await s.tx
    .update(engagementKudos)
    .set({ hiddenAt: now(), hiddenBy: s.actor.userId, hiddenReason: reason })
    .where(
      and(
        eq(engagementKudos.orgId, s.actor.orgId),
        eq(engagementKudos.id, id),
        isNull(engagementKudos.hiddenAt),
      ),
    )
    .returning({ id: engagementKudos.id });
  if (!row) throw new NotFoundError();
  await s.audit({
    action: 'engagement.kudos.hide',
    entityType: 'engagement.kudos',
    entityId: id,
    metadata: { reason },
  });
}

export interface FeedItem {
  kind: 'kudos' | 'award';
  id: string;
  /** The organisation's date it appeared. */
  on: string;
  toPersonId: string;
  toName: string;
  /** Kudos: who thanked. Awards: empty. */
  fromName: string;
  /** The company value, or the kind of award. */
  label: string;
  message: string;
  /** Only a moderator is ever sent a hidden note. */
  hiddenReason: string | null;
}

/** The public feed, newest first; with `personId`, only what that person received. */
export async function recognitionFeed(
  s: ScopedSession,
  options: { personId?: string | undefined; limit?: number } = {},
): Promise<FeedItem[]> {
  requirePermission(s.actor, 'engagement.kudos.read');
  const limit = Math.min(options.limit ?? 30, 100);
  const moderator = hasPermission(s.actor, 'engagement.kudos.moderate');
  const names = await personNames(s);
  const dayOf = await orgDays(s);
  const values = new Map(
    (
      await s.tx
        .select({ id: engagementValues.id, name: engagementValues.name })
        .from(engagementValues)
        .where(eq(engagementValues.orgId, s.actor.orgId))
    ).map((v) => [v.id, v.name]),
  );
  const notes = await s.tx
    .select()
    .from(engagementKudos)
    .where(
      and(
        eq(engagementKudos.orgId, s.actor.orgId),
        options.personId ? eq(engagementKudos.toPersonId, options.personId) : undefined,
        moderator ? undefined : isNull(engagementKudos.hiddenAt),
      ),
    )
    .orderBy(desc(engagementKudos.createdAt))
    .limit(limit);
  const awards = await s.tx
    .select({ award: engagementAwards, type: engagementAwardTypes.name })
    .from(engagementAwards)
    .innerJoin(engagementAwardTypes, eq(engagementAwardTypes.id, engagementAwards.typeId))
    .where(
      and(
        eq(engagementAwards.orgId, s.actor.orgId),
        eq(engagementAwards.status, 'approved'),
        options.personId ? eq(engagementAwards.personId, options.personId) : undefined,
      ),
    )
    .orderBy(desc(engagementAwards.announcedOn))
    .limit(limit);
  const items: (FeedItem & { at: string })[] = [];
  for (const k of notes) {
    items.push({
      kind: 'kudos',
      id: k.id,
      on: dayOf(k.createdAt),
      at: k.createdAt.toISOString(),
      toPersonId: k.toPersonId,
      toName: names.get(k.toPersonId) ?? '',
      fromName: names.get(k.fromPersonId) ?? '',
      label: values.get(k.valueId) ?? '',
      message: k.message,
      hiddenReason: k.hiddenReason,
    });
  }
  for (const { award, type } of awards) {
    items.push({
      kind: 'award',
      id: award.id,
      on: award.announcedOn!,
      at: award.updatedAt.toISOString(),
      toPersonId: award.personId,
      toName: names.get(award.personId) ?? '',
      fromName: '',
      label: type,
      message: award.citation,
      hiddenReason: null,
    });
  }
  return items
    .sort((a, b) => b.on.localeCompare(a.on) || b.at.localeCompare(a.at))
    .slice(0, limit)
    .map(({ at: _at, ...item }) => item);
}

/** A colleague's page of recognition: who they are and what they received. */
export async function recognitionOf(
  s: ScopedSession,
  personId: string,
): Promise<{ person: Colleague; isMe: boolean; items: FeedItem[] }> {
  requirePermission(s.actor, 'engagement.kudos.read');
  const everyone = await peopleOn(s, await orgToday(s));
  const person = everyone.get(personId);
  if (!person) throw new NotFoundError();
  const own = await meOrNull(s, everyone);
  return {
    person: { personId, name: person.name, title: person.title },
    isMe: own?.personId === personId,
    items: await recognitionFeed(s, { personId, limit: 100 }),
  };
}
