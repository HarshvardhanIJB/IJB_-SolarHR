import { z } from 'zod';
import { findSensitiveValue } from '@solarhr/core';

/*
 * What a resume extractor may return (REC-05), and how it is cleaned. The model's output is
 * untrusted: every field is validated on its own, lengths are capped, text is plain, and anything
 * the company must not hold (identity numbers, date of birth, religion, caste, marital status) is
 * dropped even if the model returns it. Results are suggestions; nothing reaches a profile until a
 * person accepts, edits or rejects each field.
 */

export const extractionFieldKeys = [
  'education',
  'experience',
  'totalYears',
  'solarExperience',
  'skills',
  'certifications',
  'location',
] as const;
export type ExtractionFieldKey = (typeof extractionFieldKeys)[number];

const text = (max: number) =>
  z
    .string()

    .transform((value) => value.replace(/\p{Cc}/gu, ' ').trim())
    .pipe(z.string().min(1).max(max));
const optionalText = (max: number) =>
  z
    .string()
    .nullish()

    .transform((value) => value?.replace(/\p{Cc}/gu, ' ').trim() || null)
    .pipe(z.string().max(max).nullable());
const years = z.number().min(0).max(60);

/** The value of each field, as the profile would store it. */
export const fieldValueSchemas = {
  education: z
    .array(
      z.object({
        institution: text(160),
        degree: optionalText(120),
        fieldOfStudy: optionalText(120),
        year: optionalText(12),
      }),
    )
    .max(10),
  experience: z
    .array(
      z.object({
        employer: text(160),
        title: text(120),
        from: optionalText(20),
        to: optionalText(20),
      }),
    )
    .max(20),
  totalYears: years,
  solarExperience: z.object({
    has: z.boolean(),
    years: years.nullable(),
    projectKinds: z.array(text(80)).max(8),
    evidence: optionalText(300),
  }),
  skills: z.array(text(60)).max(40),
  certifications: z.array(text(120)).max(20),
  location: text(120),
} as const satisfies Record<ExtractionFieldKey, z.ZodType>;

export type ExtractionValues = {
  [K in ExtractionFieldKey]: z.infer<(typeof fieldValueSchemas)[K]>;
};

export interface SuggestedField<K extends ExtractionFieldKey = ExtractionFieldKey> {
  value: ExtractionValues[K];
  /** 0 to 1, as the model reported it. */
  confidence: number;
  /** A short plain-text excerpt of the resume that supports the value. */
  snippet: string;
}

export interface ExtractionResult {
  fields: { [K in ExtractionFieldKey]?: SuggestedField<K> };
  /** Keys the model returned that were dropped (not allowed, malformed or sensitive). */
  dropped: string[];
}

/** Keys that must never be kept, wherever they appear. */
const FORBIDDEN_KEY =
  /aadhaar|aadhar|\bpan\b|pancard|bank|account|ifsc|dob|birth|religion|caste|marital|married|passport|nationality|gender|salary|ctc|photo/i;
/** Snippets that quote these topics are blanked. */
const FORBIDDEN_TEXT =
  /(date of birth|d\.?o\.?b\b|born on|religion|caste|marital status|married|unmarried|passport|aadhaar|aadhar|\bpan\b)/i;

/** Removes forbidden keys at any depth (arrays and objects). */
function stripForbidden(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripForbidden);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (!FORBIDDEN_KEY.test(key)) out[key] = stripForbidden(inner);
    }
    return out;
  }
  return value;
}

function containsSensitiveText(value: unknown): boolean {
  if (typeof value === 'string') {
    return findSensitiveValue(value) !== null || FORBIDDEN_TEXT.test(value);
  }
  if (Array.isArray(value)) return value.some(containsSensitiveText);
  if (value && typeof value === 'object') return Object.values(value).some(containsSensitiveText);
  return false;
}

const wrapper = z.object({
  value: z.unknown(),
  confidence: z.number().min(0).max(1).catch(0),
  snippet: z.string().catch(''),
});

/**
 * Cleans a model's raw output: parses JSON text, drops forbidden keys, validates each field on its
 * own and drops the ones that fail. Never throws; an unusable answer is an empty result.
 */
export function parseExtraction(raw: unknown): ExtractionResult {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return { fields: {}, dropped: ['all'] };
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { fields: {}, dropped: ['all'] };
  }
  const record = data as Record<string, unknown>;
  const fields: ExtractionResult['fields'] = {};
  const dropped: string[] = [];
  for (const key of Object.keys(record)) {
    if (!(extractionFieldKeys as readonly string[]).includes(key)) dropped.push(key);
  }
  for (const key of extractionFieldKeys) {
    const entry = record[key];
    if (entry === undefined || entry === null) continue;
    const parts = wrapper.safeParse(stripForbidden(entry));
    if (!parts.success) {
      dropped.push(key);
      continue;
    }
    const value = (fieldValueSchemas[key] as z.ZodType).safeParse(parts.data.value);
    if (!value.success || containsSensitiveText(value.data)) {
      dropped.push(key);
      continue;
    }
    // A snippet that quotes a forbidden topic is blanked rather than shown.
    const quoted = parts.data.snippet.replace(/\s+/g, ' ').trim().slice(0, 300);
    const snippet = containsSensitiveText(quoted) ? '' : quoted;
    (fields as Record<string, unknown>)[key] = {
      value: value.data,
      confidence: parts.data.confidence,
      snippet,
    };
  }
  return { fields, dropped };
}

/** Validates the value a person typed or edited for one field. */
export function parseFieldValue<K extends ExtractionFieldKey>(
  key: K,
  value: unknown,
): { ok: true; value: ExtractionValues[K] } | { ok: false } {
  const parsed = (fieldValueSchemas[key] as z.ZodType).safeParse(value);
  if (!parsed.success || containsSensitiveText(parsed.data)) return { ok: false };
  return { ok: true, value: parsed.data as ExtractionValues[K] };
}

/** The JSON Schema sent to the model (structure only; bounds are enforced by `parseExtraction`). */
export const extractionJsonSchema = (() => {
  const str = { type: 'string' } as const;
  const nullableStr = { type: ['string', 'null'] } as const;
  const wrap = (value: object) => ({
    type: 'object',
    additionalProperties: false,
    required: ['value', 'confidence', 'snippet'],
    properties: { value, confidence: { type: 'number' }, snippet: str },
  });
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      education: wrap({
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['institution', 'degree', 'fieldOfStudy', 'year'],
          properties: {
            institution: str,
            degree: nullableStr,
            fieldOfStudy: nullableStr,
            year: nullableStr,
          },
        },
      }),
      experience: wrap({
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['employer', 'title', 'from', 'to'],
          properties: { employer: str, title: str, from: nullableStr, to: nullableStr },
        },
      }),
      totalYears: wrap({ type: 'number' }),
      solarExperience: wrap({
        type: 'object',
        additionalProperties: false,
        required: ['has', 'years', 'projectKinds', 'evidence'],
        properties: {
          has: { type: 'boolean' },
          years: { type: ['number', 'null'] },
          projectKinds: { type: 'array', items: str },
          evidence: nullableStr,
        },
      }),
      skills: wrap({ type: 'array', items: str }),
      certifications: wrap({ type: 'array', items: str }),
      location: wrap(str),
    },
  } as const;
})();
