import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { auditLog, ruleFieldProvenance, ruleVersions } from '@solarhr/db';
import { AccessDeniedError, ValidationError, type ScopedSession } from '@solarhr/core';
import { RulesError, type FieldValue, type Scope } from '@solarhr/rules';
import { RuleRefusedError } from './errors';
import { requiresVerifiedRules } from './verified-gate';
import { rulesPermissions as p } from './permissions';
import { getVersionDetail, type FieldState, type VersionDetail } from './read';
import {
  bumpRevision,
  getVersionRow,
  requirePermission,
  rowToVersion,
  ruleRepository,
  type VersionRow,
} from './repository';
import { supportedConfidence, type StoredSource } from './sources';

/*
 * Sign-off: each field of an approved version carries its source, confidence and a verification
 * state. A person holding `rules.value.verify` verifies a field with a note (and may correct its
 * source reference). Nobody verifies a value they entered, or any value of a version they
 * created, moved or edited. A version becomes `verified` only when every one of its fields is. On a site that requires
 * verified rules, a shipped (seed) value needs two different people (the first is recorded).
 */

export interface VerifyInput {
  versionId: string;
  field: string;
  /** What the reviewer checked. Required. */
  note: string;
  /** Replaces the source reference when the seeded one was wrong or missing. */
  source?:
    | {
        title: string;
        url?: string | undefined;
        kind?: 'primary' | 'secondary' | 'catalogue' | undefined;
      }
    | undefined;
}

export interface VerifyResult {
  field: FieldState;
  /** True when this verification completed the version. */
  versionVerified: boolean;
  remaining: number;
}

async function loadProvenance(s: ScopedSession, versionId: string, field: string) {
  const [row] = await s.tx
    .select()
    .from(ruleFieldProvenance)
    .where(
      and(
        eq(ruleFieldProvenance.orgId, s.actor.orgId),
        eq(ruleFieldProvenance.versionId, versionId),
        eq(ruleFieldProvenance.field, field),
      ),
    )
    .for('update');
  return row;
}

async function refreshVersionFlag(s: ScopedSession, row: VersionRow): Promise<boolean> {
  const fields = await s.tx
    .select({ verification: ruleFieldProvenance.verification })
    .from(ruleFieldProvenance)
    .where(
      and(eq(ruleFieldProvenance.orgId, s.actor.orgId), eq(ruleFieldProvenance.versionId, row.id)),
    );
  const all = fields.length > 0 && fields.every((f) => f.verification === 'verified');
  if (all !== row.verified) {
    await s.tx
      .update(ruleVersions)
      .set({ verified: all, updatedBy: s.actor.userId, updatedAt: new Date() })
      .where(and(eq(ruleVersions.orgId, s.actor.orgId), eq(ruleVersions.id, row.id)));
    await bumpRevision(s);
    await s.audit({
      action: all ? 'rules.version.verified' : 'rules.version.unverified',
      entityType: 'rules.version',
      entityId: row.id,
      before: { verified: row.verified },
      after: { verified: all },
      metadata: { versionKey: row.versionKey, packKey: row.packKey },
    });
  }
  return all;
}

/** Whether the actor created this version or saved it while it was a draft (each save is audited). */
async function authored(s: ScopedSession, row: VersionRow): Promise<boolean> {
  const me = s.actor.userId;
  if (!me) return false; // The system actor is nobody's second person, and verifies nothing.
  if (row.createdBy === me) return true;
  const [save] = await s.tx
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, s.actor.orgId),
        eq(auditLog.entityType, 'rules.version'),
        eq(auditLog.entityId, row.id),
        eq(auditLog.actorUserId, me),
        inArray(auditLog.action, ['create', 'update']),
        // Approval also writes the row, as `approved`: that is not authorship.
        sql`${auditLog.after}->>'status' = 'draft'`,
      ),
    )
    .limit(1);
  return !!save;
}

export async function verifyField(s: ScopedSession, input: VerifyInput): Promise<VerifyResult> {
  requirePermission(s, p['rules.value.verify']);
  const note = input.note.trim();
  if (note.length < 3) throw new ValidationError('errors.rules.noteRequired');
  const row = await getVersionRow(s, input.versionId);
  if (row.status !== 'approved') throw new RuleRefusedError('errors.rules.verifyApprovedOnly');
  const prov = await loadProvenance(s, row.id, input.field);
  if (!prov) throw new ValidationError('errors.rules.unknownField');
  if (prov.verification === 'verified') throw new RuleRefusedError('errors.rules.alreadyVerified');
  // The maker-checker rule for values: whoever entered or last changed it cannot sign it off.
  if (prov.enteredBy && prov.enteredBy === s.actor.userId)
    throw new AccessDeniedError('errors.rules.cannotVerifyOwn');
  if (await authored(s, row)) throw new AccessDeniedError('errors.rules.cannotVerifyOwnVersion');
  // A shipped value (nobody on the site entered it) on a site that requires verified rules needs
  // two different people: the first verification is recorded and the field stays unverified.
  if (row.origin === 'seed' && (await requiresVerifiedRules(s))) {
    if (prov.firstVerifiedBy === s.actor.userId)
      throw new AccessDeniedError('errors.rules.secondVerifierNeeded');
    if (!prov.firstVerifiedBy) {
      const at = new Date();
      await s.tx
        .update(ruleFieldProvenance)
        .set({ firstVerifiedBy: s.actor.userId, firstVerifiedAt: at, updatedAt: at })
        .where(eq(ruleFieldProvenance.id, prov.id));
      await s.audit({
        action: 'rules.value.verify_first',
        entityType: 'rules.field',
        entityId: prov.id,
        metadata: {
          versionId: row.id,
          versionKey: row.versionKey,
          packKey: row.packKey,
          field: input.field,
          note: note.slice(0, 1000),
        },
      });
      const detail = await getVersionDetail(s, row.id);
      return {
        field: detail.fields.find((f) => f.field === input.field)!,
        versionVerified: false,
        remaining: detail.unverifiedCount,
      };
    }
  }
  const sources = input.source
    ? [
        {
          id: 'reviewer',
          title: input.source.title.slice(0, 300),
          ...(input.source.url ? { url: input.source.url.slice(0, 500) } : {}),
          kind: input.source.kind ?? 'secondary',
        },
      ]
    : undefined;
  const now = new Date();
  await s.tx
    .update(ruleFieldProvenance)
    .set({
      verification: 'verified',
      verifiedBy: s.actor.userId,
      verifiedAt: now,
      verificationNote: note.slice(0, 1000),
      ...(sources ? { sources, confidence: 'primary_confirmed' as const } : {}),
      updatedAt: now,
    })
    .where(eq(ruleFieldProvenance.id, prov.id));
  await s.audit({
    action: 'rules.value.verify',
    entityType: 'rules.field',
    entityId: prov.id,
    before: { verification: 'unverified' },
    after: { verification: 'verified' },
    metadata: {
      versionId: row.id,
      versionKey: row.versionKey,
      packKey: row.packKey,
      field: input.field,
      sourceCorrected: !!sources,
    },
  });
  const versionVerified = await refreshVersionFlag(s, row);
  const detail = await getVersionDetail(s, row.id);
  return {
    field: detail.fields.find((f) => f.field === input.field)!,
    versionVerified,
    remaining: detail.unverifiedCount,
  };
}

/** Takes a verification back (the reviewer found a mistake). Needs the same permission and a reason. */
export async function reopenField(
  s: ScopedSession,
  input: { versionId: string; field: string; reason: string },
): Promise<VersionDetail> {
  requirePermission(s, p['rules.value.verify']);
  if (input.reason.trim().length < 3) throw new ValidationError('errors.rules.noteRequired');
  const row = await getVersionRow(s, input.versionId);
  if (row.status !== 'approved') throw new RuleRefusedError('errors.rules.verifyApprovedOnly');
  const prov = await loadProvenance(s, row.id, input.field);
  if (!prov || prov.verification !== 'verified')
    throw new RuleRefusedError('errors.rules.notVerified');
  // A confirmation the verification gave goes with it.
  const confidence =
    prov.confidence === 'primary_confirmed'
      ? supportedConfidence(
          prov.sources as StoredSource[],
          (row.values as Record<string, FieldValue>)[input.field]!,
          rowToVersion(row),
        )
      : (prov.confidence as VersionDetail['fields'][number]['confidence']);
  await s.tx
    .update(ruleFieldProvenance)
    .set({
      confidence,
      verification: 'unverified',
      verifiedBy: null,
      verifiedAt: null,
      verificationNote: null,
      firstVerifiedBy: null,
      firstVerifiedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(ruleFieldProvenance.id, prov.id));
  await s.audit({
    action: 'rules.value.reopen',
    entityType: 'rules.field',
    entityId: prov.id,
    before: { verification: 'verified' },
    after: { verification: 'unverified' },
    metadata: {
      versionKey: row.versionKey,
      field: input.field,
      reason: input.reason.trim().slice(0, 500),
    },
  });
  await refreshVersionFlag(s, row);
  return getVersionDetail(s, row.id);
}

export interface QueueItem extends FieldState {
  /** Whether the actor may verify it (not their own entry). */
  canVerify: boolean;
}

/** The unverified fields of a version in pack order, for the walk-through screen. */
export async function signoffQueue(
  s: ScopedSession,
  versionId: string,
): Promise<{ version: VersionDetail; queue: QueueItem[]; total: number; verified: number }> {
  const version = await getVersionDetail(s, versionId);
  const own = await authored(s, await getVersionRow(s, versionId));
  const queue = version.fields
    .filter((f) => f.verification !== 'verified')
    .map((f) => ({ ...f, canVerify: !own && !(f.enteredBy && f.enteredBy === s.actor.userId) }));
  return {
    version,
    queue,
    total: version.fields.length,
    verified: version.fields.length - queue.length,
  };
}

// ---------------------------------------------------------------- blockers

export type BlockerStatus = 'no_rule' | 'unverified' | 'verified';

export interface Blocker {
  packKey: string;
  label: string;
  status: BlockerStatus;
  /** Versions that resolved (selector included). */
  versionKeys: string[];
  unverifiedFields: number;
}

/**
 * Which packs block payroll for a state on a date: `no_rule` (nothing applies, payroll cannot
 * run) or `unverified` (it runs; on a real site a run that used it is neither sent nor locked).
 */
export async function payrollBlockers(
  s: ScopedSession,
  input: { state?: string; asOf: string; scope?: Scope },
): Promise<Blocker[]> {
  requirePermission(s, p['rules.pack.read']);
  const scope: Scope = input.scope ?? {
    country: 'IN',
    ...(input.state ? { state: input.state } : {}),
  };
  const book = await ruleRepository(s).loadRuleBook();
  const rows = await s.tx
    .select({ id: ruleVersions.id, key: ruleVersions.versionKey, verified: ruleVersions.verified })
    .from(ruleVersions)
    .where(eq(ruleVersions.orgId, s.actor.orgId));
  const idByKey = new Map(rows.map((r) => [r.key, r]));
  const counts = await s.tx
    .select({
      versionId: ruleFieldProvenance.versionId,
      verification: ruleFieldProvenance.verification,
    })
    .from(ruleFieldProvenance)
    .where(eq(ruleFieldProvenance.orgId, s.actor.orgId));
  const unverifiedBy = new Map<string, number>();
  for (const c of counts)
    if (c.verification !== 'verified')
      unverifiedBy.set(c.versionId, (unverifiedBy.get(c.versionId) ?? 0) + 1);

  const out: Blocker[] = [];
  for (const pack of book.packs()) {
    try {
      const r = book.resolve(pack.key, { date: input.asOf, scope });
      const used = r.versionIds.map((id) => idByKey.get(id)).filter((v) => !!v);
      const allVerified = used.length > 0 && used.every((v) => v!.verified);
      out.push({
        packKey: pack.key,
        label: pack.label,
        status: allVerified ? 'verified' : 'unverified',
        versionKeys: [...r.versionIds],
        unverifiedFields: used.reduce((n, v) => n + (unverifiedBy.get(v!.id) ?? 0), 0),
      });
    } catch (error) {
      if (!(
        error instanceof RulesError &&
        (error.code === 'NO_RULE' || error.code === 'NO_REGIME')
      ))
        throw error;
      out.push({
        packKey: pack.key,
        label: pack.label,
        status: 'no_rule',
        versionKeys: [],
        unverifiedFields: 0,
      });
    }
  }
  return out;
}
