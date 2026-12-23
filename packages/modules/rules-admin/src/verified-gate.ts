import { and, eq, inArray } from '@solarhr/db/orm';
import { orgs, rulePacks, ruleVersions } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';

/*
 * The verified-rules gate of a real site (`orgs.require_verified_rules`, turned on by the setup
 * screen): money worked out from a rule version nobody has verified (two people, for a shipped
 * value; see signoff.ts) does not leave draft. Tests and the demo leave the setting off.
 */

/** Refused because rules the figures used are not verified; `packs` names them (labels only). */
export class UnverifiedRulesError extends ConflictError {
  constructor(readonly packs: string[]) {
    super('errors.rules.unverifiedInUse', `Rules not verified yet: ${packs.join(', ')}`);
  }
}

/** True when the organisation does not let money leave draft on unverified rules. */
export async function requiresVerifiedRules(s: ScopedSession): Promise<boolean> {
  const [org] = await s.tx
    .select({ strict: orgs.requireVerifiedRules })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return Boolean(org?.strict);
}

/** The labels of the packs whose versions among `versionKeys` are not verified, sorted. */
export async function unverifiedPackLabels(
  s: ScopedSession,
  versionKeys: readonly string[],
): Promise<string[]> {
  const keys = [...new Set(versionKeys)];
  if (keys.length === 0) return [];
  const rows = await s.tx
    .select({ packKey: ruleVersions.packKey, verified: ruleVersions.verified })
    .from(ruleVersions)
    .where(and(eq(ruleVersions.orgId, s.actor.orgId), inArray(ruleVersions.versionKey, keys)));
  const packKeys = [...new Set(rows.filter((r) => !r.verified).map((r) => r.packKey))];
  if (packKeys.length === 0) return [];
  const packs = await s.tx
    .select({ key: rulePacks.key, label: rulePacks.label })
    .from(rulePacks)
    .where(and(eq(rulePacks.orgId, s.actor.orgId), inArray(rulePacks.key, packKeys)));
  const labels = new Map(packs.map((p) => [p.key, p.label]));
  return packKeys.map((k) => labels.get(k) ?? k).sort();
}

/** Throws UnverifiedRulesError where the organisation requires verified rules and some are not. */
export async function assertRulesVerified(
  s: ScopedSession,
  versionKeys: readonly string[],
): Promise<void> {
  if (!(await requiresVerifiedRules(s))) return;
  const packs = await unverifiedPackLabels(s, versionKeys);
  if (packs.length > 0) throw new UnverifiedRulesError(packs);
}
