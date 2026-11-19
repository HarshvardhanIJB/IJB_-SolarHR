import type { z } from 'zod';
import { RulesError, type RulesErrorCode } from './errors';
import {
  BUNDLE_FORMAT,
  packDefinitionSchema,
  pinSchema,
  ruleBundleSchema,
  ruleVersionSchema,
  type PackDefinition,
  type Pin,
  type RuleBundle,
  type RuleVersion,
} from './model';

/**
 * Stable JSON: object keys sorted, two-space indent, no undefined members. Serialising the same
 * data always gives the same text, so files diff cleanly and round-trip exactly.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value), null, 2);
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  if (typeof value === 'bigint')
    throw new RulesError('INVALID_NUMBER', 'Encode bigints as strings before serialising.');
  return value;
}

/** Turn zod issues into a RulesError with path-qualified messages. */
export function schemaParse<T>(
  schema: z.ZodType<T>,
  input: unknown,
  code: RulesErrorCode,
  what: string,
): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issues = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  throw new RulesError(code, `Invalid ${what}: ${issues.slice(0, 5).join('; ')}`, { issues });
}

function parseJson(text: string, code: RulesErrorCode): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new RulesError(code, 'Not valid JSON.');
  }
}

export const serializePack = (pack: PackDefinition): string => stableStringify(pack);
export const parsePack = (json: string): PackDefinition =>
  schemaParse(packDefinitionSchema, parseJson(json, 'INVALID_PACK'), 'INVALID_PACK', 'pack');

export const serializeVersion = (version: RuleVersion): string => stableStringify(version);
export const parseVersion = (json: string): RuleVersion =>
  schemaParse(ruleVersionSchema, parseJson(json, 'INVALID_VERSION'), 'INVALID_VERSION', 'version');

export const serializePin = (pin: Pin): string => stableStringify(pin);
export const parsePin = (json: string): Pin =>
  schemaParse(pinSchema, parseJson(json, 'INVALID_VERSION'), 'INVALID_VERSION', 'pin');

/** Import/export file: packs sorted by key, versions by pack, start date and id. */
export function serializeBundle(
  packs: readonly PackDefinition[],
  versions: readonly RuleVersion[],
): string {
  const bundle: RuleBundle = {
    format: BUNDLE_FORMAT,
    packs: [...packs].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    versions: [...versions].sort((a, b) =>
      a.packKey !== b.packKey
        ? a.packKey < b.packKey
          ? -1
          : 1
        : a.effectiveFrom !== b.effectiveFrom
          ? a.effectiveFrom < b.effectiveFrom
            ? -1
            : 1
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0,
    ),
  };
  return stableStringify(bundle);
}

export const parseBundle = (json: string): RuleBundle =>
  schemaParse(
    ruleBundleSchema,
    parseJson(json, 'INVALID_VERSION'),
    'INVALID_VERSION',
    'rule bundle',
  );
