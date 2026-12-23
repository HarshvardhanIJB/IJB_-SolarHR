import { createHash } from 'node:crypto';
import { eq, sql } from '@solarhr/db/orm';
import { referenceLedger, type Database } from '@solarhr/db';
import { systemActor } from '../access/actor';
import { writeAudit } from '../audit/audit';

export * from './items';

/*
 * Reference data: what every organisation needs before anyone can use a module (role grants,
 * approval workflows, document and message templates, document types, number formats, rule packs,
 * settings rows), kept apart from invented demo data.
 *
 * Each module exports one `reference = defineReferenceData({ module, register, apply })` from
 * `src/reference.ts` (package export `./reference`). A real site's release applies every module's
 * reference to its organisation; the demo seed applies the same function first, then adds its
 * invented data.
 *
 * The rule for a later release: every item has a stable key (`<module>:<kind>:<name>`, e.g.
 * `leave:grant:hr_admin:leave.request.approve`) and is applied once per organisation, recorded in
 * `reference_ledger`. A key the ledger has is never applied again, so a grant an administrator
 * removed stays removed, an edited template stays edited and an approved rule version is untouched.
 * A deliberate change to an existing item is a new numbered key (`leave:change:0001-<what>`) that
 * adds a new version (workflow from a date, unverified rule version, draft template version) rather
 * than editing one in place.
 */

export interface ReferenceContext {
  /** The owner connection (or an open transaction on it): the seeds' rights. */
  db: Database;
  orgId: string;
  /**
   * True only inside the demo seed: items with a demo-only value (a workflow named "(demo)", an
   * invented threshold, a setting tuned for the demo) take that value. A real site never sees one.
   */
  demo?: boolean;
  /**
   * Stable row id for `name` ('<module>:<thing>', e.g. 'leave:workflow:leave.cancellation:v1').
   * The demo seed passes today's demo ids (so the demo ends up identical); a real organisation
   * gets ids derived from its own id, so two organisations in one database never collide.
   */
  id(name: string): string;
  /**
   * Runs `apply` once for this organisation under `key`, then records the key. A key the ledger
   * already has is skipped, whatever happened to its row since (edited or deleted). `apply` returns
   * false when it found the item already there and inserted nothing (recorded as adopted).
   * Returns true when `apply` ran.
   */
  once(key: string, apply: () => Promise<boolean | void>): Promise<boolean>;
}

export interface ReferenceData {
  /** Module name, the first part of every key: 'leave'. */
  module: string;
  /** Declares the module's permissions, approval entities and template keys (its register function). */
  register?: () => void;
  apply(ctx: ReferenceContext): Promise<void>;
}

export function defineReferenceData(def: ReferenceData): ReferenceData {
  if (!/^[a-z][a-z0-9-]*$/.test(def.module)) {
    throw new Error(`Reference module name "${def.module}" must be lower case`);
  }
  return def;
}

/**
 * `demo`: the demo seed (its row ids and its demo-only values, unchanged). `real`: a real
 * organisation (ids derived from the org id, no demo-only value).
 */
export type ReferenceMode = 'demo' | 'real';

function uuidFromHash(input: string): string {
  const hex = createHash('sha1').update(input).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/** The id `name` gets in each mode (demo: the seeds' `solarhr-demo:<name>` ids). */
export function referenceId(mode: ReferenceMode, orgId: string, name: string): string {
  return mode === 'demo'
    ? uuidFromHash(`solarhr-demo:${name}`)
    : uuidFromHash(`solarhr-reference:${orgId}:${name}`);
}

/** What applying reference data did: the keys added and adopted, in order. Never a value. */
export interface ReferenceResult {
  applied: string[];
  adopted: string[];
}

/** The kind of a key: its second part (`grant`, `workflow`, `template`, …). */
export function referenceKind(key: string): string {
  return key.split(':')[1] ?? 'other';
}

/** Counts by kind, for a log line: `grant 412, workflow 31`. */
export function countByKind(keys: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const key of keys) {
    const kind = referenceKind(key);
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

/**
 * A context for one module, for callers that apply a module's items in pieces (the demo seed runs
 * them where its invented data needs them). `result` collects what `once` did.
 */
export async function createReferenceContext(
  db: Database,
  orgId: string,
  module: string,
  options: { mode: ReferenceMode; done?: Set<string>; result?: ReferenceResult },
): Promise<{ ctx: ReferenceContext; result: ReferenceResult }> {
  const done = options.done ?? (await ledgerKeys(db, orgId));
  const result = options.result ?? { applied: [], adopted: [] };
  const ctx: ReferenceContext = {
    db,
    orgId,
    demo: options.mode === 'demo',
    id: (name) => referenceId(options.mode, orgId, name),
    async once(key, apply) {
      if (!key.startsWith(`${module}:`)) {
        throw new Error(`Reference key "${key}" must start with "${module}:"`);
      }
      if (done.has(key)) return false;
      const outcome = (await apply()) === false ? 'adopted' : 'applied';
      // A `withScope` inside `apply` on an open transaction is a savepoint, and its
      // `set local role solarhr_app` outlives it: back to the owner's rights for what follows.
      await resetRole(db);
      await db
        .insert(referenceLedger)
        .values({ orgId, key, module, outcome })
        .onConflictDoNothing();
      done.add(key);
      result[outcome].push(key);
      return true;
    },
  };
  return { ctx, result };
}

/** Ends a role a nested `withScope` left behind on this transaction (harmless outside one). */
async function resetRole(db: Database): Promise<void> {
  await db.execute(sql`reset role`);
}

async function ledgerKeys(db: Database, orgId: string): Promise<Set<string>> {
  const stored = await db
    .select({ key: referenceLedger.key })
    .from(referenceLedger)
    .where(eq(referenceLedger.orgId, orgId));
  return new Set(stored.map((row) => row.key));
}

/**
 * Applies the reference data of `modules`, in order, to one organisation. Each module's keys must
 * start with its own name. Safe to repeat: the second time nothing is applied.
 */
export async function applyReferenceData(
  db: Database,
  orgId: string,
  modules: readonly ReferenceData[],
  options: { mode: ReferenceMode },
): Promise<ReferenceResult> {
  const done = await ledgerKeys(db, orgId);
  const result: ReferenceResult = { applied: [], adopted: [] };
  for (const module of modules) {
    module.register?.();
    const { ctx } = await createReferenceContext(db, orgId, module.module, {
      mode: options.mode,
      done,
      result,
    });
    await module.apply(ctx);
    await resetRole(db);
  }
  return result;
}

/**
 * A real site's application of reference data (release or setup screen): the same as
 * `applyReferenceData` in real mode, plus ONE audit entry naming every key it added (keys are not
 * secret, so an administrator can see that a release gave a starter role a new permission).
 * Run it inside one transaction so a failure changes nothing.
 */
export async function applyReferenceForRealSite(
  db: Database,
  orgId: string,
  modules: readonly ReferenceData[],
  reason: 'release' | 'setup',
): Promise<ReferenceResult> {
  const result = await applyReferenceData(db, orgId, modules, { mode: 'real' });
  if (result.applied.length > 0 || result.adopted.length > 0) {
    await writeAudit(db, systemActor(orgId), {
      action: 'reference.applied',
      entityType: 'core.org',
      entityId: orgId,
      metadata: { reason, added: result.applied, alreadyThere: result.adopted.length },
    });
  }
  return result;
}

/** One log line: counts by kind, never a value. */
export function describeReferenceResult(result: ReferenceResult): string {
  const counts = Object.entries(countByKind(result.applied))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, count]) => `${kind} ${count}`)
    .join(', ');
  return `reference data: ${result.applied.length} added${counts ? ` (${counts})` : ''}, ${result.adopted.length} already there`;
}

/* Template keys the code reads. A module wraps each constant:
 *   export const OFFER_LETTER_TEMPLATE = defineTemplateKey('document', 'offers_offer_letter');
 * and the completeness test checks that reference data supplies a row for every one. */

export type TemplateKeyKind = 'document' | 'message';

const templateKeys = new Map<string, TemplateKeyKind>();

export function defineTemplateKey<const K extends string>(kind: TemplateKeyKind, key: K): K {
  const existing = templateKeys.get(key);
  if (existing !== undefined && existing !== kind) {
    throw new Error(`Template key "${key}" is already defined as a ${existing} template`);
  }
  templateKeys.set(key, kind);
  return key;
}

export function listTemplateKeys(): { kind: TemplateKeyKind; key: string }[] {
  return [...templateKeys]
    .map(([key, kind]) => ({ key, kind }))
    .sort((a, b) => a.key.localeCompare(b.key));
}
