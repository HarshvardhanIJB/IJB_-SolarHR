import { createHmac } from 'node:crypto';
import { getEnv } from '../env';
import { escapeHtml, PLACEHOLDER_PATTERN, validateTemplateHtml } from './html';
import {
  FIELD_KEY,
  formatValue,
  mergeFieldSchema,
  systemFieldKeys,
  TemplateError,
  validateValue,
  type MergeData,
  type MergeField,
  type MergeValue,
  type SystemFieldKey,
} from './fields';

/*
 * Safe merge: only declared fields, values escaped, no code evaluated, nothing fetched. The body
 * is validated markup; placeholders sit in text positions only, so an escaped value cannot become
 * a tag. Values are inserted in one pass and never re-scanned, so a value containing `{{x}}`
 * stays literal text.
 */

export interface MergeTemplateInput {
  subject?: string | null | undefined;
  bodyHtml: string;
  fields: MergeField[];
}

export type SystemValues = Partial<Record<SystemFieldKey, string>>;

export interface MergeOptions {
  /** Print sensitive fields unmasked. The caller decides from the reveal permission. */
  reveal?: boolean;
  system?: SystemValues;
}

/** Parses and checks the declared field list (unique keys, valid shapes, no clash with system names). */
export function parseFields(raw: unknown): MergeField[] {
  if (!Array.isArray(raw)) throw new TemplateError('errors.templates.badFields');
  const fields = raw.map((item) => {
    const parsed = mergeFieldSchema.safeParse(item);
    if (!parsed.success) throw new TemplateError('errors.templates.badFields');
    return parsed.data;
  });
  const keys = fields.map((field) => field.key);
  if (new Set(keys).size !== keys.length)
    throw new TemplateError('errors.templates.duplicateField');
  return fields;
}

/**
 * Publish-time check: the body is valid, every placeholder is a declared field or a system field,
 * and every declared field is used (an unused field would be asked for in vain).
 */
export function validateTemplateDefinition(input: MergeTemplateInput): void {
  const fields = parseFields(input.fields);
  const declared = new Set(fields.map((field) => field.key));
  const used = new Set<string>();
  for (const source of [input.bodyHtml, input.subject ?? '']) {
    const { placeholders } = validateTemplateHtml(source);
    for (const name of placeholders) {
      if (name.startsWith('@')) {
        if (!(systemFieldKeys as readonly string[]).includes(name.slice(1))) {
          throw new TemplateError('errors.templates.undeclaredField', [name]);
        }
      } else if (!FIELD_KEY.test(name) || !declared.has(name)) {
        throw new TemplateError('errors.templates.undeclaredField', [name]);
      } else {
        used.add(name);
      }
    }
  }
  const unused = [...declared].filter((key) => !used.has(key));
  if (unused.length > 0) throw new TemplateError('errors.templates.unusedField', unused);
}

/** Checks `data` against the declared fields: missing, extra and badly typed values are errors. */
export function checkMergeData(fields: MergeField[], data: MergeData): void {
  const declared = new Map(fields.map((field) => [field.key, field]));
  const extra = Object.keys(data).filter((key) => !declared.has(key));
  if (extra.length > 0) throw new TemplateError('errors.templates.extraField', extra);
  const missing = fields.filter(
    (field) =>
      field.required &&
      (data[field.key] === undefined || data[field.key] === null || data[field.key] === ''),
  );
  if (missing.length > 0)
    throw new TemplateError(
      'errors.templates.missingField',
      missing.map((f) => f.key),
    );
  for (const field of fields) {
    const value = data[field.key];
    if (value === undefined || value === null || value === '') continue;
    validateValue(field, value);
  }
}

function render(
  source: string,
  fields: Map<string, MergeField>,
  data: MergeData,
  options: MergeOptions,
  multilineBreaks: boolean,
) {
  return source.replace(PLACEHOLDER_PATTERN, (_match, name: string) => {
    if (name.startsWith('@')) {
      return escapeHtml(options.system?.[name.slice(1) as SystemFieldKey] ?? '');
    }
    const field = fields.get(name)!;
    const value: MergeValue = data[name];
    if (value === undefined || value === null || value === '') return '';
    const text = escapeHtml(formatValue(field, value, options.reveal ?? false));
    return multilineBreaks && field.type === 'multiline' ? text.replace(/\r?\n/g, '<br>') : text;
  });
}

export interface MergedTemplate {
  /** Subject with merge fields filled (plain text, escaped for HTML). */
  subject: string;
  bodyHtml: string;
}

export function mergeTemplate(
  template: MergeTemplateInput,
  data: MergeData,
  options: MergeOptions = {},
): MergedTemplate {
  const fields = parseFields(template.fields);
  validateTemplateDefinition({ ...template, fields });
  checkMergeData(fields, data);
  const byKey = new Map(fields.map((field) => [field.key, field]));
  return {
    subject: render(template.subject ?? '', byKey, data, options, false),
    bodyHtml: render(template.bodyHtml, byKey, data, options, true),
  };
}

/** Canonical JSON of merge data: sorted keys, bigint as strings. */
export function canonicalMergeData(data: MergeData): string {
  const sorted: Record<string, string | number | boolean | null> = {};
  for (const key of Object.keys(data).sort()) {
    const value = data[key];
    sorted[key] = typeof value === 'bigint' ? `${value}n` : (value ?? null);
  }
  return JSON.stringify(sorted);
}

/**
 * Keyed hash of the merge data recorded with a generated document. Keyed (HMAC with the blind-index
 * key) so low-entropy values such as a salary cannot be recovered from it.
 */
export function hashMergeData(data: MergeData, key = getEnv().BLIND_INDEX_KEY): string {
  return createHmac('sha256', key).update(canonicalMergeData(data)).digest('hex');
}
