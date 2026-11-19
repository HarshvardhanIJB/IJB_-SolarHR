import {
  addDays,
  daysInclusive,
  fromEpochDay,
  parseDate,
  toEpochDay,
  type BusinessDate,
} from './dates';
import { RulesError, ownValue } from './errors';
import type { FormulaEnvInput, RuleAccess } from './formula/formula';
import {
  packDefinitionSchema,
  ruleVersionSchema,
  scopeSchema,
  type CalendarValue,
  type ComponentsValue,
  type FieldValue,
  type FormulaType,
  type FormulaValue,
  type LookupValue,
  type PackDefinition,
  type Pin,
  type Regime,
  type RuleVersion,
  type Scope,
  type SlabsValue,
  type VariableDeclaration,
} from './model';
import type { Rational } from './rational';
import { scopeMatches, scopeWeight } from './scope';
import { schemaParse } from './serialize';
import {
  assertNoOverlaps,
  isRegimeSelectorKey,
  regimeSelectorDefinition,
  regimeSelectorKey,
  versionShapeIssues,
} from './validate';
import { scalarFromField, type Value } from './values';

export interface ResolveQuery {
  readonly date: BusinessDate;
  readonly scope: Scope;
}

export interface PeriodQuery {
  readonly from: BusinessDate;
  /** Inclusive. */
  readonly to: BusinessDate;
  readonly scope: Scope;
}

/** The version that applies to one query, with typed accessors for its fields. */
export class Resolution {
  constructor(
    readonly packKey: string,
    readonly version: RuleVersion,
    /** Regime chosen by the selector (regime-aware packs only). */
    readonly regime: Regime | undefined,
    /** Version of `<pack>:regime` that chose the regime. */
    readonly selectorVersionId: string | undefined,
  ) {}

  get versionId(): string {
    return this.version.id;
  }

  /** Every version this answer depends on (the version and, if any, its regime selector). */
  get versionIds(): readonly string[] {
    return this.selectorVersionId ? [this.version.id, this.selectorVersionId] : [this.version.id];
  }

  field(name: string): FieldValue {
    const value = ownValue(this.version.values, name);
    if (!value)
      throw new RulesError('UNKNOWN_FIELD', `"${this.packKey}" has no field "${name}".`, {
        pack: this.packKey,
        field: name,
      });
    return value;
  }

  private kind<K extends FieldValue['kind']>(
    name: string,
    kind: K,
  ): Extract<FieldValue, { kind: K }> {
    const value = this.field(name);
    if (value.kind !== kind) {
      throw new RulesError(
        'FIELD_KIND',
        `"${this.packKey}.${name}" is ${value.kind}, not ${kind}.`,
        { pack: this.packKey, field: name },
      );
    }
    return value as Extract<FieldValue, { kind: K }>;
  }

  /** Runtime value of a scalar field. */
  value(name: string): Value {
    const v = scalarFromField(this.field(name));
    if (!v) throw new RulesError('FIELD_KIND', `"${this.packKey}.${name}" is not a single value.`);
    return v;
  }
  /** Paise. */
  money(name: string): bigint {
    return BigInt(this.kind(name, 'money').paise);
  }
  /** Exact fraction (12 % → 3/25). */
  rate(name: string): Rational {
    return (scalarFromField(this.kind(name, 'rate')) as { v: Rational }).v;
  }
  count(name: string): Rational {
    return (scalarFromField(this.kind(name, 'count')) as { v: Rational }).v;
  }
  text(name: string): string {
    return this.kind(name, 'text').value;
  }
  boolean(name: string): boolean {
    return this.kind(name, 'boolean').value;
  }
  date(name: string): BusinessDate {
    return this.kind(name, 'date').value;
  }
  slabs(name: string): SlabsValue {
    return this.kind(name, 'slabs');
  }
  lookup(name: string): LookupValue {
    return this.kind(name, 'lookup');
  }
  calendar(name: string): CalendarValue {
    return this.kind(name, 'calendar');
  }
  formula(name: string): FormulaValue {
    return this.kind(name, 'formula');
  }
  components(name: string): ComponentsValue {
    return this.kind(name, 'components');
  }
}

/** Part of a period during which the same versions apply. */
export interface Segment {
  readonly from: BusinessDate;
  readonly to: BusinessDate;
  readonly days: number;
  /** null only for gaps, and only when `allowGaps` was requested. */
  readonly resolution: Resolution | null;
}

export interface Resolver {
  resolve(packKey: string, query: ResolveQuery): Resolution;
  resolvePeriod(packKey: string, query: PeriodQuery, options?: { allowGaps?: boolean }): Segment[];
}

interface Candidate {
  readonly version: RuleVersion;
  /** Draft overlays (simulation) win over approved versions with the same specificity. */
  readonly priority: number;
}

export interface RuleBookInput {
  readonly packs: readonly PackDefinition[];
  readonly versions: readonly RuleVersion[];
}

function checkScope(scope: Scope): Scope {
  return schemaParse(scopeSchema, scope, 'INVALID_SCOPE', 'scope');
}

const covers = (v: RuleVersion, date: BusinessDate) =>
  v.effectiveFrom <= date && (v.effectiveTo === undefined || date <= v.effectiveTo);

/**
 * An immutable, in-memory set of packs and versions that answers rule questions synchronously.
 * Live books use approved versions; `pinned()` books replay exactly a pin's versions (any
 * status); `withDrafts()` books overlay draft versions for simulation.
 */
export class RuleBook implements Resolver {
  private constructor(
    private readonly packMap: ReadonlyMap<string, PackDefinition>,
    private readonly versionMap: ReadonlyMap<string, RuleVersion>,
    private readonly candidateMap: ReadonlyMap<string, readonly Candidate[]>,
    /** How this book picks versions: 'live', 'pinned' or 'simulation'. */
    readonly mode: 'live' | 'pinned' | 'simulation',
  ) {}

  /** Validate packs and versions (schema, shape, formulas, overlaps) and build a live book. */
  static create(input: RuleBookInput): RuleBook {
    const packs = new Map<string, PackDefinition>();
    for (const raw of input.packs) {
      const pack = schemaParse(packDefinitionSchema, raw, 'INVALID_PACK', 'pack');
      if (packs.has(pack.key))
        throw new RulesError('INVALID_PACK', `Pack "${pack.key}" is defined twice.`);
      packs.set(pack.key, pack);
      if (pack.regimeAware) {
        const selector = regimeSelectorDefinition(pack);
        packs.set(selector.key, selector);
      }
    }
    const versions = new Map<string, RuleVersion>();
    for (const raw of input.versions) {
      const version = RuleBook.validateVersion(packs, raw);
      if (versions.has(version.id))
        throw new RulesError('INVALID_VERSION', `Version id "${version.id}" is used twice.`);
      versions.set(version.id, version);
    }
    assertNoOverlaps([...versions.values()]);
    const candidates = RuleBook.group(
      [...versions.values()].filter((v) => v.status === 'approved'),
      0,
    );
    return new RuleBook(packs, versions, candidates, 'live');
  }

  private static validateVersion(
    packs: ReadonlyMap<string, PackDefinition>,
    raw: RuleVersion,
  ): RuleVersion {
    const version = schemaParse(ruleVersionSchema, raw, 'INVALID_VERSION', 'version');
    const pack = packs.get(version.packKey);
    if (!pack)
      throw new RulesError(
        'UNKNOWN_PACK',
        `Version "${version.id}" names unknown pack "${version.packKey}".`,
      );
    const issues = versionShapeIssues(pack, version, packs);
    if (issues.length > 0) {
      throw new RulesError(
        'INVALID_VERSION',
        `Version "${version.id}": ${issues.slice(0, 5).join(' ')}`,
        { issues },
      );
    }
    return version;
  }

  private static group(
    versions: readonly RuleVersion[],
    priority: number,
    base?: ReadonlyMap<string, readonly Candidate[]>,
  ) {
    const map = new Map<string, Candidate[]>();
    if (base) for (const [k, list] of base) map.set(k, [...list]);
    for (const version of versions) {
      const list = (map.get(version.packKey) ?? []).filter((c) => c.version.id !== version.id);
      list.push({ version, priority });
      map.set(version.packKey, list);
    }
    return map;
  }

  /** Book that resolves only with the pinned versions, whatever their status now. */
  pinned(pin: Pin): RuleBook {
    const versions: RuleVersion[] = [];
    for (const id of pin.versionIds) {
      const v = this.versionMap.get(id);
      if (!v)
        throw new RulesError('PIN_VERSION_MISSING', `Pinned version "${id}" is not available.`, {
          id,
        });
      versions.push(v);
    }
    return new RuleBook(this.packMap, this.versionMap, RuleBook.group(versions, 0), 'pinned');
  }

  /**
   * Book for simulation: these versions (normally drafts) are validated and used as if approved,
   * winning over existing versions of the same specificity on overlapping dates.
   */
  withDrafts(drafts: readonly RuleVersion[]): RuleBook {
    const validated = drafts.map((d) => RuleBook.validateVersion(this.packMap, d));
    const versionMap = new Map(this.versionMap);
    for (const v of validated) versionMap.set(v.id, v);
    return new RuleBook(
      this.packMap,
      versionMap,
      RuleBook.group(validated, 1, this.candidateMap),
      'simulation',
    );
  }

  pack(key: string): PackDefinition {
    const pack = this.packMap.get(key);
    if (!pack) throw new RulesError('UNKNOWN_PACK', `Unknown rule pack "${key}".`, { pack: key });
    return pack;
  }

  /** User-defined packs (regime selectors excluded). */
  packs(): PackDefinition[] {
    return [...this.packMap.values()].filter((p) => !isRegimeSelectorKey(p.key));
  }

  version(id: string): RuleVersion {
    const v = this.versionMap.get(id);
    if (!v) throw new RulesError('UNKNOWN_VERSION', `Unknown version "${id}".`, { id });
    return v;
  }

  /** All known versions (any status), optionally of one pack. */
  versions(packKey?: string): RuleVersion[] {
    return [...this.versionMap.values()].filter(
      (v) => packKey === undefined || v.packKey === packKey,
    );
  }

  private pick(
    packKey: string,
    date: BusinessDate,
    scope: Scope,
    regime: Regime | undefined,
  ): RuleVersion | undefined {
    let best: Candidate | undefined;
    let bestWeight = -1;
    let tie = false;
    for (const c of this.candidateMap.get(packKey) ?? []) {
      const v = c.version;
      if (
        !covers(v, date) ||
        !scopeMatches(v.scope, scope) ||
        (regime !== undefined && v.regime !== regime)
      )
        continue;
      const w = scopeWeight(v.scope);
      if (!best || w > bestWeight || (w === bestWeight && c.priority > best.priority)) {
        best = c;
        bestWeight = w;
        tie = false;
      } else if (w === bestWeight && c.priority === best.priority) tie = true;
    }
    if (tie && best) {
      throw new RulesError(
        'AMBIGUOUS_RULE',
        `More than one version of "${packKey}" applies on ${date}.`,
        { pack: packKey, date },
      );
    }
    return best?.version;
  }

  resolve(packKey: string, query: ResolveQuery): Resolution {
    parseDate(query.date);
    const scope = checkScope(query.scope);
    const pack = this.pack(packKey);
    let regime: Regime | undefined;
    let selectorVersionId: string | undefined;
    if (pack.regimeAware) {
      const selector = this.pick(regimeSelectorKey(packKey), query.date, scope, undefined);
      if (!selector) {
        throw new RulesError(
          'NO_REGIME',
          `No regime is selected for "${packKey}" on ${query.date}.`,
          { pack: packKey, date: query.date },
        );
      }
      const field = ownValue(selector.values, 'regime');
      regime = field?.kind === 'text' ? (field.value as Regime) : undefined;
      selectorVersionId = selector.id;
    }
    const version = this.pick(packKey, query.date, scope, regime);
    if (!version) {
      throw new RulesError(
        'NO_RULE',
        `No ${regime ? `${regime} ` : ''}version of "${packKey}" applies on ${query.date} for this scope.`,
        {
          pack: packKey,
          date: query.date,
          ...(regime ? { regime } : {}),
        },
      );
    }
    return new Resolution(packKey, version, regime, selectorVersionId);
  }

  /**
   * Split a period into segments with constant versions (for proration and arrears). A gap
   * throws NO_RULE / NO_REGIME unless `allowGaps`, which returns it as a segment with no resolution.
   */
  resolvePeriod(
    packKey: string,
    query: PeriodQuery,
    options: { allowGaps?: boolean } = {},
  ): Segment[] {
    const start = toEpochDay(query.from);
    const end = toEpochDay(query.to);
    if (end < start) throw new RulesError('INVALID_PERIOD', 'Period ends before it starts.');
    const scope = checkScope(query.scope);
    const pack = this.pack(packKey);
    const keys = pack.regimeAware ? [packKey, regimeSelectorKey(packKey)] : [packKey];
    const boundaries = new Set<number>([start]);
    for (const key of keys) {
      for (const { version } of this.candidateMap.get(key) ?? []) {
        if (!scopeMatches(version.scope, scope)) continue;
        const from = toEpochDay(version.effectiveFrom);
        if (from > start && from <= end) boundaries.add(from);
        if (version.effectiveTo !== undefined) {
          const after = toEpochDay(version.effectiveTo) + 1;
          if (after > start && after <= end) boundaries.add(after);
        }
      }
    }
    const points = [...boundaries].sort((a, b) => a - b);
    const segments: Segment[] = [];
    points.forEach((p, i) => {
      const from = fromEpochDay(p);
      const to = fromEpochDay((points[i + 1] ?? end + 1) - 1);
      let resolution: Resolution | null;
      try {
        resolution = this.resolve(packKey, { date: from, scope });
      } catch (error) {
        if (
          options.allowGaps &&
          error instanceof RulesError &&
          (error.code === 'NO_RULE' || error.code === 'NO_REGIME')
        ) {
          resolution = null;
        } else throw error;
      }
      const last = segments[segments.length - 1];
      const same =
        last &&
        (last.resolution?.versionIds.join() ?? null) === (resolution?.versionIds.join() ?? null);
      if (last && same) {
        segments[segments.length - 1] = { ...last, to, days: daysInclusive(last.from, to) };
      } else {
        segments.push({ from, to, days: daysInclusive(from, to), resolution });
      }
    });
    return segments;
  }

  /** Recording wrapper: everything resolved through it can be captured as a pin. */
  session(): RuleSession {
    return new RuleSession(this);
  }

  /** Environment for compiling formulas against this book's packs. */
  formulaEnv(
    variables: Readonly<Record<string, FormulaType>> | readonly VariableDeclaration[] = {},
    components: Readonly<Record<string, FormulaType>> = {},
  ): FormulaEnvInput {
    return { variables, components, packs: this.packMap };
  }
}

/** Records the versions used so a calculation can be pinned and replayed. */
export class RuleSession implements Resolver {
  private readonly used = new Set<string>();
  constructor(readonly book: RuleBook) {}

  resolve(packKey: string, query: ResolveQuery): Resolution {
    const r = this.book.resolve(packKey, query);
    r.versionIds.forEach((id) => this.used.add(id));
    return r;
  }

  resolvePeriod(packKey: string, query: PeriodQuery, options?: { allowGaps?: boolean }): Segment[] {
    const segments = this.book.resolvePeriod(packKey, query, options);
    segments.forEach((s) => s.resolution?.versionIds.forEach((id) => this.used.add(id)));
    return segments;
  }

  /** Rule access for formulas at one date and scope, recorded in this session. */
  rules(query: ResolveQuery): RuleAccess {
    return ruleAccess(this, query);
  }

  /** The sorted, de-duplicated version ids used so far. */
  pin(): Pin {
    return { versionIds: [...this.used].sort() };
  }
}

/** Bind `pack.field` references in formulas to a resolver at one date and scope. */
export function ruleAccess(resolver: Resolver, query: ResolveQuery): RuleAccess {
  const cache = new Map<string, Resolution>();
  return {
    field(pack: string, field: string) {
      let r = cache.get(pack);
      if (!r) {
        r = resolver.resolve(pack, query);
        cache.set(pack, r);
      }
      return { value: r.field(field), versionId: r.versionId };
    },
  };
}

/** Last day of the version before `date` closes, for building a successor version. */
export function dayBefore(date: BusinessDate): BusinessDate {
  return addDays(date, -1);
}
