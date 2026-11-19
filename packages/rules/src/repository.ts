import { RuleBook } from './book';
import { RulesError } from './errors';
import {
  packDefinitionSchema,
  ruleVersionSchema,
  type PackDefinition,
  type Pin,
  type RuleVersion,
  type VersionStatus,
} from './model';
import { schemaParse } from './serialize';
import { assertTransition } from './validate';

/**
 * Storage for packs and versions. WP-06 implements this over the database (scoped by org);
 * InMemoryRuleRepository is the reference implementation for tests.
 *
 * Contract for implementations:
 *  - saveVersion must call `assertTransition(existing, next)` and must reject a save that makes
 *    two approved versions overlap (same pack, scope and regime): build a RuleBook from the
 *    approved set plus the new version, as below, or check `findOverlaps`.
 *  - Versions are never deleted; retire them. Pins refer to ids forever.
 */
export interface RuleRepository {
  listPacks(): Promise<readonly PackDefinition[]>;
  listVersions(filter?: {
    readonly packKeys?: readonly string[];
    readonly statuses?: readonly VersionStatus[];
  }): Promise<readonly RuleVersion[]>;
  /** Versions by id, any status; unknown ids are omitted. */
  getVersions(ids: readonly string[]): Promise<readonly RuleVersion[]>;
  savePack(pack: PackDefinition): Promise<void>;
  saveVersion(version: RuleVersion): Promise<void>;
}

export class InMemoryRuleRepository implements RuleRepository {
  private readonly packs = new Map<string, PackDefinition>();
  private readonly versions = new Map<string, RuleVersion>();

  constructor(
    initial: { packs?: readonly PackDefinition[]; versions?: readonly RuleVersion[] } = {},
  ) {
    for (const p of initial.packs ?? []) this.packs.set(p.key, clone(p));
    RuleBook.create({ packs: [...this.packs.values()], versions: initial.versions ?? [] });
    for (const v of initial.versions ?? []) this.versions.set(v.id, clone(v));
  }

  async listPacks(): Promise<readonly PackDefinition[]> {
    return [...this.packs.values()].map((p) => clone(p));
  }

  async listVersions(
    filter: { packKeys?: readonly string[]; statuses?: readonly VersionStatus[] } = {},
  ): Promise<readonly RuleVersion[]> {
    return [...this.versions.values()]
      .filter(
        (v) => !filter.packKeys || filter.packKeys.includes(v.packKey.replace(/:regime$/, '')),
      )
      .filter((v) => !filter.statuses || filter.statuses.includes(v.status))
      .map((v) => clone(v));
  }

  async getVersions(ids: readonly string[]): Promise<readonly RuleVersion[]> {
    return ids.flatMap((id) => {
      const v = this.versions.get(id);
      return v ? [clone(v)] : [];
    });
  }

  async savePack(pack: PackDefinition): Promise<void> {
    const parsed = schemaParse(packDefinitionSchema, pack, 'INVALID_PACK', 'pack');
    if (this.packs.has(parsed.key)) {
      // Changing a shape would invalidate stored versions; new shapes get a new pack key.
      throw new RulesError('INVALID_PACK', `Pack "${parsed.key}" already exists.`);
    }
    this.packs.set(parsed.key, parsed);
  }

  async saveVersion(version: RuleVersion): Promise<void> {
    const parsed = schemaParse(ruleVersionSchema, version, 'INVALID_VERSION', 'version');
    assertTransition(this.versions.get(parsed.id), parsed);
    const others = [...this.versions.values()].filter((v) => v.id !== parsed.id);
    // Validates shape and formulas and rejects approved overlaps.
    RuleBook.create({ packs: [...this.packs.values()], versions: [...others, parsed] });
    this.versions.set(parsed.id, clone(parsed));
  }
}

/** Live book of everything in the repository (approved versions resolve; others are kept for pins). */
export async function loadRuleBook(repository: RuleRepository): Promise<RuleBook> {
  const [packs, versions] = await Promise.all([repository.listPacks(), repository.listVersions()]);
  return RuleBook.create({ packs, versions });
}

/** Book that replays exactly a pin's versions. */
export async function loadPinnedBook(repository: RuleRepository, pin: Pin): Promise<RuleBook> {
  const [packs, versions] = await Promise.all([
    repository.listPacks(),
    repository.getVersions(pin.versionIds),
  ]);
  return RuleBook.create({ packs, versions }).pinned(pin);
}

/** Deep copy of plain JSON data (packs and versions contain no bigints or functions). */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
