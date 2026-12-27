import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  auditLog,
  rulePacks,
  rulePins,
  ruleFieldProvenance,
  ruleRevisions,
  ruleVersions,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  hasPermission,
  NotFoundError,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import {
  assertTransition,
  findOverlaps,
  packDefinitionSchema,
  RuleBook,
  RulesError,
  ruleVersionSchema,
  schemaParse,
  stableStringify,
  type FieldValue,
  type PackDefinition,
  type Pin,
  type Regime,
  type RuleRepository,
  type RuleVersion,
  type Scope,
  type VersionStatus,
} from '@solarhr/rules';
import { RuleRefusedError } from './errors';
import { assertPackOpen } from './pack-gate';
import { rulesPermissions as p } from './permissions';
import { provenanceAfterChange, type StoredSource, type ValueProvenance } from './sources';
import { ruleVersionsResource, rulePacksResource } from './resources';

/*
 * The database implementation of the engine's RuleRepository, scoped to one org through the
 * session. Reads need `rules.pack.read`, writes `rules.version.manage`. Versions are never
 * deleted; an approved version can only be retired or have its end date moved earlier, and never
 * earlier than a period a stored pin used it for. The database enforces the same rules in
 * triggers (migration 0012), so no code path can get around them.
 */

export type VersionRow = typeof ruleVersions.$inferSelect;
export type PackRow = typeof rulePacks.$inferSelect;

export function requirePermission(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

/** SHA-256 of a field value in the engine's stable JSON form. */
export function hashValue(value: FieldValue): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function rowToVersion(row: VersionRow): RuleVersion {
  const scope: Scope = {
    country: row.scopeCountry,
    ...(row.scopeState ? { state: row.scopeState } : {}),
    ...(row.scopeEntity ? { entity: row.scopeEntity } : {}),
    ...(row.scopeGrade ? { grade: row.scopeGrade } : {}),
  };
  return {
    id: row.versionKey,
    packKey: row.packKey,
    effectiveFrom: row.effectiveFrom,
    ...(row.effectiveTo ? { effectiveTo: row.effectiveTo } : {}),
    scope,
    ...(row.regime ? { regime: row.regime as Regime } : {}),
    status: row.status,
    verified: row.verified,
    source: row.source,
    changeNote: row.changeNote,
    values: row.values as RuleVersion['values'],
  };
}

export function versionColumns(v: RuleVersion) {
  return {
    versionKey: v.id,
    packKey: v.packKey,
    effectiveFrom: v.effectiveFrom,
    effectiveTo: v.effectiveTo ?? null,
    scopeCountry: v.scope.country,
    scopeState: v.scope.state ?? null,
    scopeEntity: v.scope.entity ?? null,
    scopeGrade: v.scope.grade ?? null,
    regime: v.regime ?? null,
    status: v.status,
    verified: v.verified,
    source: v.source,
    changeNote: v.changeNote,
    values: v.values,
  };
}

// ---------------------------------------------------------------- revision counter and cache

/** Moves whenever the approved or retired set changes; every cached book is tied to it. */
export async function currentRevision(s: ScopedSession): Promise<number> {
  const [row] = await s.tx
    .select({ revision: ruleRevisions.revision })
    .from(ruleRevisions)
    .where(eq(ruleRevisions.orgId, s.actor.orgId));
  return row?.revision ?? 0;
}

/** Sessions that changed the approved set: their books can contain uncommitted data, never cached. */
const dirtySessions = new WeakSet<ScopedSession>();

export async function bumpRevision(s: ScopedSession): Promise<number> {
  dirtySessions.add(s);
  const [row] = await s.tx
    .insert(ruleRevisions)
    .values({ orgId: s.actor.orgId, revision: 1 })
    .onConflictDoUpdate({
      target: ruleRevisions.orgId,
      set: { revision: sql`${ruleRevisions.revision} + 1`, updatedAt: new Date() },
    })
    .returning({ revision: ruleRevisions.revision });
  return row!.revision;
}

/** How many times a book was built from the database (tests count loads per action). */
let bookLoads = 0;
export const ruleBookLoads = () => bookLoads;

const bookCache = new Map<string, { revision: number; book: RuleBook }>();

/** Drops cached books (all orgs, or one). Mostly for tests: the revision counter keeps them fresh. */
export function clearRuleBookCache(orgId?: string): void {
  if (orgId) bookCache.delete(orgId);
  else bookCache.clear();
}

// ---------------------------------------------------------------- pins

export interface PinInput {
  refType: string;
  refId: string;
  label?: string;
  pin: Pin;
  periodFrom: string;
  periodTo: string;
}

export interface StoredPin {
  id: string;
  refType: string;
  refId: string;
  label: string;
  pin: Pin;
  periodFrom: string;
  periodTo: string;
  createdAt: Date;
}

/**
 * Records the versions a calculation used (a payroll run): from now on no end date can move to
 * before the end of `periodTo` for a version the pin names. Recording the same reference twice
 * with the same pin is a no-op; with a different pin it is refused (a pin is evidence).
 */
export async function recordPin(s: ScopedSession, input: PinInput): Promise<StoredPin> {
  requirePermission(s, p['rules.version.manage']);
  if (input.periodTo < input.periodFrom) throw new RuleRefusedError('errors.rules.badPeriod', {});
  const keys = [...new Set(input.pin.versionIds)].sort();
  const known = await s.tx
    .select({ key: ruleVersions.versionKey })
    .from(ruleVersions)
    .where(and(eq(ruleVersions.orgId, s.actor.orgId), inArray(ruleVersions.versionKey, keys)));
  if (known.length !== keys.length) throw new RuleRefusedError('errors.rules.pinUnknownVersion');
  const [existing] = await s.tx
    .select()
    .from(rulePins)
    .where(
      and(
        eq(rulePins.orgId, s.actor.orgId),
        eq(rulePins.refType, input.refType),
        eq(rulePins.refId, input.refId),
      ),
    );
  if (existing) {
    const same =
      JSON.stringify(existing.versionKeys) === JSON.stringify(keys) &&
      existing.periodFrom === input.periodFrom &&
      existing.periodTo === input.periodTo;
    if (!same) throw new RuleRefusedError('errors.rules.pinExists');
    return storedPin(existing);
  }
  const [row] = await s.tx
    .insert(rulePins)
    .values({
      orgId: s.actor.orgId,
      refType: input.refType,
      refId: input.refId,
      label: input.label ?? '',
      versionKeys: keys,
      periodFrom: input.periodFrom,
      periodTo: input.periodTo,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'rules.pin.record',
    entityType: 'rules.pin',
    entityId: row!.id,
    metadata: {
      refType: input.refType,
      refId: input.refId,
      versions: keys.length,
      periodFrom: input.periodFrom,
      periodTo: input.periodTo,
    },
  });
  return storedPin(row!);
}

function storedPin(row: typeof rulePins.$inferSelect): StoredPin {
  return {
    id: row.id,
    refType: row.refType,
    refId: row.refId,
    label: row.label,
    pin: { versionIds: row.versionKeys as string[] },
    periodFrom: row.periodFrom,
    periodTo: row.periodTo,
    createdAt: row.createdAt,
  };
}

export async function getPin(
  s: ScopedSession,
  refType: string,
  refId: string,
): Promise<StoredPin | null> {
  requirePermission(s, p['rules.pack.read']);
  const [row] = await s.tx
    .select()
    .from(rulePins)
    .where(
      and(
        eq(rulePins.orgId, s.actor.orgId),
        eq(rulePins.refType, refType),
        eq(rulePins.refId, refId),
      ),
    );
  return row ? storedPin(row) : null;
}

export async function listPins(s: ScopedSession, refType?: string): Promise<StoredPin[]> {
  requirePermission(s, p['rules.pack.read']);
  const rows = await s.tx
    .select()
    .from(rulePins)
    .where(
      and(eq(rulePins.orgId, s.actor.orgId), refType ? eq(rulePins.refType, refType) : undefined),
    )
    .orderBy(asc(rulePins.createdAt));
  return rows.map(storedPin);
}

/**
 * An end date may not move to before the end of a period a pin used the version for, because the
 * replay of that calculation would no longer find the rule (the engine reports NO_RULE).
 */
export async function assertEndDateMoveAllowed(
  s: ScopedSession,
  version: Pick<VersionRow, 'versionKey' | 'effectiveTo' | 'effectiveFrom'>,
  newEnd: string,
): Promise<void> {
  const oldEnd = version.effectiveTo ?? '9999-12-31';
  const pins = await s.tx
    .select({
      refType: rulePins.refType,
      refId: rulePins.refId,
      periodFrom: rulePins.periodFrom,
      periodTo: rulePins.periodTo,
    })
    .from(rulePins)
    .where(
      and(
        eq(rulePins.orgId, s.actor.orgId),
        sql`${rulePins.versionKeys} @> ${JSON.stringify([version.versionKey])}::jsonb`,
      ),
    );
  const blocking = pins.filter((pin) => {
    const usedUntil = pin.periodTo < oldEnd ? pin.periodTo : oldEnd;
    return newEnd < usedUntil && pin.periodFrom <= oldEnd;
  });
  if (blocking.length > 0) {
    const first = blocking[0]!;
    throw new RuleRefusedError('errors.rules.pinnedPeriod', {
      count: blocking.length,
      refType: first.refType,
      refId: first.refId,
      periodTo: first.periodTo,
    });
  }
}

// ---------------------------------------------------------------- repository

export class DbRuleRepository implements RuleRepository {
  constructor(readonly s: ScopedSession) {}

  async listPacks(): Promise<readonly PackDefinition[]> {
    const rows = await this.s.list(rulePacksResource, { orderBy: [rulePacks.key] });
    return rows.map((r) => r.definition as PackDefinition);
  }

  async listVersions(
    filter: { packKeys?: readonly string[]; statuses?: readonly VersionStatus[] } = {},
  ): Promise<readonly RuleVersion[]> {
    const keys = filter.packKeys?.flatMap((k) => [k, `${k}:regime`]);
    const rows = await this.s.list(ruleVersionsResource, {
      where: and(
        keys ? inArray(ruleVersions.packKey, keys) : undefined,
        filter.statuses ? inArray(ruleVersions.status, [...filter.statuses]) : undefined,
      ),
      orderBy: [ruleVersions.packKey, ruleVersions.effectiveFrom, ruleVersions.versionKey],
    });
    return rows.map(rowToVersion);
  }

  async getVersions(ids: readonly string[]): Promise<readonly RuleVersion[]> {
    if (ids.length === 0) return [];
    const rows = await this.s.list(ruleVersionsResource, {
      where: inArray(ruleVersions.versionKey, [...ids]),
    });
    return rows.map(rowToVersion);
  }

  async savePack(pack: PackDefinition): Promise<void> {
    requirePermission(this.s, p['rules.version.manage']);
    const parsed = schemaParse(packDefinitionSchema, pack, 'INVALID_PACK', 'pack');
    const [existing] = await this.s.list(rulePacksResource, {
      where: eq(rulePacks.key, parsed.key),
      limit: 1,
    });
    if (existing) {
      // Changing a shape would invalidate stored versions; new shapes get a new pack key.
      throw new RulesError('INVALID_PACK', `Pack "${parsed.key}" already exists.`);
    }
    const [row] = await this.s.tx
      .insert(rulePacks)
      .values({
        orgId: this.s.actor.orgId,
        key: parsed.key,
        label: parsed.label,
        description: parsed.description ?? null,
        regimeAware: parsed.regimeAware,
        definition: parsed,
        createdBy: this.s.actor.userId,
        updatedBy: this.s.actor.userId,
      })
      .returning({ id: rulePacks.id });
    await bumpRevision(this.s);
    await this.s.audit({
      action: 'create',
      entityType: 'rules.pack',
      entityId: row!.id,
      after: { key: parsed.key, label: parsed.label, fields: parsed.fields.length },
    });
  }

  /**
   * Saves one version. `assertTransition` and overlap rules apply, drafts are validated against
   * the live book, and a pin blocks moving an end date to before a pinned period.
   */
  async saveVersion(version: RuleVersion): Promise<void> {
    await this.saveVersionRow(version);
  }

  /** Same as saveVersion, returning the stored row and its previous state. */
  async saveVersionRow(
    version: RuleVersion,
    extra: Partial<typeof ruleVersions.$inferInsert> = {},
    options: {
      /** The caller already validated the whole change against the book (activation does). */
      validated?: boolean;
      /** The caller bumps the revision once for the whole change. */
      skipRevision?: boolean;
    } = {},
  ): Promise<{ row: VersionRow; previous: VersionRow | undefined }> {
    const s = this.s;
    requirePermission(s, p['rules.version.manage']);
    const parsed = schemaParse(ruleVersionSchema, version, 'INVALID_VERSION', 'version');
    const [previous] = await s.list(ruleVersionsResource, {
      where: eq(ruleVersions.versionKey, parsed.id),
      limit: 1,
    });
    assertTransition(previous ? rowToVersion(previous) : undefined, parsed);
    if (parsed.status === 'approved') await assertPackOpen(s, parsed.packKey);
    if (parsed.status === 'draft' && parsed.verified)
      throw new RulesError('INVALID_VERSION', 'A draft cannot be verified.');

    if (!options.validated) {
      const book = await this.loadRuleBook();
      // Validates shape and formulas (a draft too) against the live packs.
      book.withDrafts(parsed.status === 'retired' ? [] : [parsed]);
      if (parsed.status === 'approved') {
        const others = book.versions().filter((v) => v.id !== parsed.id);
        const pairs = findOverlaps([...others, parsed]);
        if (pairs.length > 0) {
          const [a, b] = pairs[0]!;
          throw new RuleRefusedError('errors.rules.overlap', { a: a.id, b: b.id });
        }
      }
    }
    if (
      previous &&
      previous.status === 'approved' &&
      parsed.effectiveTo !== undefined &&
      parsed.effectiveTo !== (previous.effectiveTo ?? undefined)
    ) {
      await assertEndDateMoveAllowed(s, previous, parsed.effectiveTo);
    }

    let row: VersionRow;
    if (previous) {
      const retiring = previous.status !== 'retired' && parsed.status === 'retired';
      [row] = (await s.tx
        .update(ruleVersions)
        .set({
          ...versionColumns(parsed),
          ...extra,
          updatedBy: s.actor.userId,
          ...(retiring ? { retiredAt: new Date() } : {}),
        })
        .where(and(eq(ruleVersions.orgId, s.actor.orgId), eq(ruleVersions.id, previous.id)))
        .returning()) as [VersionRow];
    } else {
      [row] = (await s.tx
        .insert(ruleVersions)
        .values({
          orgId: s.actor.orgId,
          ...versionColumns(parsed),
          createdBy: s.actor.userId,
          updatedBy: s.actor.userId,
          ...extra,
        })
        .returning()) as [VersionRow];
    }
    if (row.status === 'draft') await syncProvenance(s, row);
    if (
      !options.skipRevision &&
      ((previous?.status ?? 'draft') !== 'draft' || row.status !== 'draft')
    )
      await bumpRevision(s);
    await s.audit({
      action: previous ? 'update' : 'create',
      entityType: 'rules.version',
      entityId: row.id,
      before: previous ? summary(previous) : null,
      after: summary(row),
      metadata: { versionKey: row.versionKey, packKey: row.packKey },
    });
    return { row, previous };
  }

  /** The validated book of every approved and retired version of this org (cached by revision). */
  async loadRuleBook(): Promise<RuleBook> {
    const s = this.s;
    requirePermission(s, p['rules.pack.read']);
    const dirty = dirtySessions.has(s);
    const revision = await currentRevision(s);
    const cached = bookCache.get(s.actor.orgId);
    if (!dirty && cached && cached.revision === revision) return cached.book;
    const packs = await this.listPacks();
    const versions = await this.listVersions({ statuses: ['approved', 'retired'] });
    bookLoads += 1;
    const book = RuleBook.create({ packs, versions });
    // Another request may have changed the set while this one loaded: tie the book to the
    // revision seen before reading, so a stale read is simply reloaded next time.
    if (!dirty) bookCache.set(s.actor.orgId, { revision, book });
    return book;
  }

  /** A book that replays exactly a pin's versions (any status). */
  async loadPinnedBook(pin: Pin): Promise<RuleBook> {
    const packs = await this.listPacks();
    const versions = await this.getVersions(pin.versionIds);
    return RuleBook.create({ packs, versions }).pinned(pin);
  }
}

/**
 * Whether this person created the version or saved it while it was a draft. Every save is audited;
 * approval also writes the row, as `approved`, which is not authorship.
 */
export async function isAuthor(
  s: ScopedSession,
  row: VersionRow,
  userId: string,
): Promise<boolean> {
  if (row.createdBy === userId) return true;
  const [save] = await s.tx
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, s.actor.orgId),
        eq(auditLog.entityType, 'rules.version'),
        eq(auditLog.entityId, row.id),
        eq(auditLog.actorUserId, userId),
        inArray(auditLog.action, ['create', 'update']),
        sql`${auditLog.after}->>'status' = 'draft'`,
      ),
    )
    .limit(1);
  return !!save;
}

function summary(row: VersionRow) {
  return {
    status: row.status,
    packKey: row.packKey,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    verified: row.verified,
    submission: row.submission,
  };
}

export function ruleRepository(s: ScopedSession): DbRuleRepository {
  return new DbRuleRepository(s);
}

/** For modules that resolve rules (payroll): the validated book of the session's org. */
export function loadRuleBook(s: ScopedSession): Promise<RuleBook> {
  return new DbRuleRepository(s).loadRuleBook();
}

/** The same from a job or a service with no signed-in user (reads as the system actor). */
export function loadRuleBookForOrg(db: Database, orgId: string): Promise<RuleBook> {
  return withScope(db, systemActor(orgId), (s) => loadRuleBook(s));
}

export async function getVersionRow(s: ScopedSession, id: string): Promise<VersionRow> {
  const [row] = await s.list(ruleVersionsResource, {
    where: eq(ruleVersions.id, id),
    limit: 1,
  });
  if (!row) throw new NotFoundError('errors.rules.notFound');
  return row;
}

export async function getVersionRowByKey(
  s: ScopedSession,
  key: string,
): Promise<VersionRow | undefined> {
  const [row] = await s.list(ruleVersionsResource, {
    where: eq(ruleVersions.versionKey, key),
    limit: 1,
  });
  return row;
}

const asValueProvenance = (row: typeof ruleFieldProvenance.$inferSelect) => ({
  valueHash: row.valueHash,
  sources: row.sources as StoredSource[],
  confidence: row.confidence as ValueProvenance['confidence'],
  review: row.review,
  note: row.note,
});

/**
 * Makes the provenance rows of a draft match its values: a row for every field, and a changed
 * value starts again, unverified, entered by the actor. What becomes of its sources is
 * `provenanceAfterChange`: a citation stays only under a figure its text states.
 */
export async function syncProvenance(s: ScopedSession, row: VersionRow): Promise<void> {
  const values = row.values as Record<string, FieldValue>;
  const existing = await s.tx
    .select()
    .from(ruleFieldProvenance)
    .where(
      and(eq(ruleFieldProvenance.orgId, s.actor.orgId), eq(ruleFieldProvenance.versionId, row.id)),
    );
  const byField = new Map(existing.map((e) => [e.field, e]));
  const based = row.basedOnId
    ? await s.tx
        .select()
        .from(ruleFieldProvenance)
        .where(
          and(
            eq(ruleFieldProvenance.orgId, s.actor.orgId),
            eq(ruleFieldProvenance.versionId, row.basedOnId),
          ),
        )
    : [];
  const baseByField = new Map(based.map((e) => [e.field, asValueProvenance(e)]));
  const now = new Date();
  for (const [field, value] of Object.entries(values)) {
    const hash = hashValue(value);
    const current = byField.get(field);
    if (!current) {
      await s.tx.insert(ruleFieldProvenance).values({
        orgId: s.actor.orgId,
        versionId: row.id,
        field,
        enteredBy: s.actor.userId,
        enteredAt: now,
        valueHash: hash,
      });
    } else if (current.valueHash !== hash) {
      const next = provenanceAfterChange(
        value,
        hash,
        asValueProvenance(current),
        baseByField.get(field),
      );
      await s.tx
        .update(ruleFieldProvenance)
        .set({
          valueHash: hash,
          sources: next.sources as unknown as object,
          confidence: next.confidence,
          review: next.review,
          note: next.note,
          verification: 'unverified',
          verifiedBy: null,
          verifiedAt: null,
          verificationNote: null,
          firstVerifiedBy: null,
          firstVerifiedAt: null,
          enteredBy: s.actor.userId,
          enteredAt: now,
          updatedAt: now,
        })
        .where(eq(ruleFieldProvenance.id, current.id));
    }
  }
}
