import { z } from 'zod';
import { isBusinessDate } from './dates';
import { MAX_PAISE } from './rational';

/**
 * Rule packs and versions. These zod schemas ARE the stable JSON format (used for storage,
 * import/export and Excel upload); the TypeScript types are inferred from them.
 *
 * Number encoding in JSON (never floats):
 *  - money:  `paise`, a base-10 integer string ("1500000" = ₹15,000.00), within signed 64-bit;
 *  - rate:   `percent`, an exact decimal string ("12" = 12 %, "8.33" = 8.33 %, "0.75" = 0.75 %);
 *  - count:  `value`, an exact decimal string ("1.5" days).
 */

export const IDENT = /^[a-z][a-z0-9_]{0,63}$/;
const identSchema = z
  .string()
  .regex(IDENT, 'Use lowercase letters, digits and _, starting with a letter.');

export const packKeySchema = identSchema;
/** Version pack keys may also name the regime selector of a pack: `<key>:regime`. */
export const versionPackKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,63}(:regime)?$/, 'Invalid pack key.');
export const versionIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/, 'Invalid version id.');

export const PAISE = /^-?\d{1,19}$/;
export const PERCENT = /^-?\d{1,6}(\.\d{1,8})?$/;
export const DECIMAL = /^-?\d{1,18}(\.\d{1,8})?$/;

export const paiseSchema = z
  .string()
  .regex(PAISE, 'Money must be whole paise as an integer string.')
  .refine((s) => {
    if (!PAISE.test(s)) return true; // reported by the regex check
    const v = BigInt(s);
    return v <= MAX_PAISE && v >= -MAX_PAISE;
  }, 'Money is outside the supported range.');
export const percentSchema = z.string().regex(PERCENT, 'Rate must be a decimal percent string.');
export const decimalSchema = z.string().regex(DECIMAL, 'Count must be a decimal string.');
export const dateSchema = z.string().refine(isBusinessDate, 'Date must be a real YYYY-MM-DD date.');

export const regimeSchema = z.enum(['old_act', 'new_code']);
export type Regime = z.infer<typeof regimeSchema>;
export const REGIMES: readonly Regime[] = regimeSchema.options;

export const statusSchema = z.enum(['draft', 'approved', 'retired']);
export type VersionStatus = z.infer<typeof statusSchema>;

const codeSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid code.');

/** Scope: country is required; state, entity and grade are each optional and independent. */
export const scopeSchema = z.strictObject({
  country: z.string().regex(/^[A-Z]{2}$/, 'Country is an ISO 3166 alpha-2 code.'),
  state: z
    .string()
    .regex(/^[A-Z]{2,3}$/, 'State is an upper-case code.')
    .optional(),
  entity: codeSchema.optional(),
  grade: codeSchema.optional(),
});
export type Scope = z.infer<typeof scopeSchema>;

export const scalarKindSchema = z.enum(['money', 'rate', 'count', 'date', 'text', 'boolean']);
export type ScalarKind = z.infer<typeof scalarKindSchema>;

/** Types a formula can declare for its inputs and results. */
export const formulaTypeSchema = z.enum(['money', 'number', 'boolean', 'text', 'date']);
export type FormulaType = z.infer<typeof formulaTypeSchema>;

// ---------------------------------------------------------------- field values (version data)

export const moneyValueSchema = z.strictObject({ kind: z.literal('money'), paise: paiseSchema });
export const rateValueSchema = z.strictObject({ kind: z.literal('rate'), percent: percentSchema });
export const countValueSchema = z.strictObject({ kind: z.literal('count'), value: decimalSchema });
export const dateValueSchema = z.strictObject({ kind: z.literal('date'), value: dateSchema });
export const textValueSchema = z.strictObject({
  kind: z.literal('text'),
  value: z.string().max(500),
});
export const booleanValueSchema = z.strictObject({
  kind: z.literal('boolean'),
  value: z.boolean(),
});

const monthSchema = z.number().int().min(1).max(12);

/** Text encoding of a scalar inside a slab or lookup cell, interpreted by the table's kind. */
export function scalarTextIssue(kind: ScalarKind, text: string): string | undefined {
  switch (kind) {
    case 'money':
      return paiseSchema.safeParse(text).success ? undefined : 'expected integer paise';
    case 'rate':
      return PERCENT.test(text) ? undefined : 'expected decimal percent';
    case 'count':
      return DECIMAL.test(text) ? undefined : 'expected decimal';
    case 'date':
      return isBusinessDate(text) ? undefined : 'expected YYYY-MM-DD';
    case 'boolean':
      return text === 'true' || text === 'false' ? undefined : 'expected true or false';
    case 'text':
      return text.length <= 500 ? undefined : 'text too long';
  }
}

export const slabRowSchema = z.strictObject({
  /** Inclusive upper bound of this row (paise or decimal by basis); `null` = no upper bound. */
  upTo: z.string().nullable(),
  /** Value for this row (paise or percent by result). */
  value: z.string(),
  /** Different value in particular calendar months (for example a higher amount in February). */
  monthOverrides: z
    .array(z.strictObject({ month: monthSchema, value: z.string() }))
    .max(12)
    .optional(),
});
export type SlabRow = z.infer<typeof slabRowSchema>;

export const slabsValueSchema = z
  .strictObject({
    kind: z.literal('slabs'),
    /** flat: the matching row's value. progressive: each row's rate on the part of the basis inside it. */
    mode: z.enum(['flat', 'progressive']),
    basis: z.enum(['money', 'count']),
    result: z.enum(['money', 'rate']),
    rows: z.array(slabRowSchema).min(1).max(100),
  })
  .superRefine((table, ctx) => {
    const basisKind: ScalarKind = table.basis;
    const resultKind: ScalarKind = table.result;
    if (table.mode === 'progressive' && table.result !== 'rate') {
      ctx.addIssue({ code: 'custom', message: 'Progressive slabs must have rate results.' });
    }
    let previous: string | null | undefined;
    table.rows.forEach((row, i) => {
      if (row.upTo === null && i !== table.rows.length - 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['rows', i, 'upTo'],
          message: 'Only the last row may be open-ended.',
        });
      }
      if (row.upTo !== null) {
        const issue = scalarTextIssue(basisKind, row.upTo);
        if (issue) ctx.addIssue({ code: 'custom', path: ['rows', i, 'upTo'], message: issue });
        else if (typeof previous === 'string' && !decimalLess(previous, row.upTo)) {
          ctx.addIssue({
            code: 'custom',
            path: ['rows', i, 'upTo'],
            message: 'Upper bounds must increase.',
          });
        }
      }
      const valueIssue = scalarTextIssue(resultKind, row.value);
      if (valueIssue)
        ctx.addIssue({ code: 'custom', path: ['rows', i, 'value'], message: valueIssue });
      const months = new Set<number>();
      row.monthOverrides?.forEach((o, j) => {
        if (months.has(o.month)) {
          ctx.addIssue({
            code: 'custom',
            path: ['rows', i, 'monthOverrides', j],
            message: 'Duplicate month.',
          });
        }
        months.add(o.month);
        const issue = scalarTextIssue(resultKind, o.value);
        if (issue)
          ctx.addIssue({
            code: 'custom',
            path: ['rows', i, 'monthOverrides', j, 'value'],
            message: issue,
          });
      });
      if (row.upTo === null || !scalarTextIssue(basisKind, row.upTo)) previous = row.upTo;
    });
    if (table.mode === 'progressive' && table.rows[table.rows.length - 1]?.upTo !== null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Progressive slabs must end with an open-ended row.',
      });
    }
  });
export type SlabsValue = z.infer<typeof slabsValueSchema>;

const lookupResultSchema = z.enum(['money', 'rate', 'count', 'text', 'boolean']);

export const lookupValueSchema = z
  .strictObject({
    kind: z.literal('lookup'),
    dimensions: z.array(identSchema).min(1).max(4),
    result: lookupResultSchema,
    rows: z
      .array(
        z.strictObject({
          keys: z.array(z.string().min(1).max(64)).min(1).max(4),
          value: z.string(),
        }),
      )
      .max(5000),
    /** Used when no row matches; without it a missing key is an error. */
    default: z.string().optional(),
  })
  .superRefine((table, ctx) => {
    const seen = new Set<string>();
    if (new Set(table.dimensions).size !== table.dimensions.length) {
      ctx.addIssue({ code: 'custom', path: ['dimensions'], message: 'Duplicate dimension.' });
    }
    table.rows.forEach((row, i) => {
      if (row.keys.length !== table.dimensions.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['rows', i, 'keys'],
          message: 'Key count must match dimensions.',
        });
      }
      const key = JSON.stringify(row.keys);
      if (seen.has(key))
        ctx.addIssue({ code: 'custom', path: ['rows', i, 'keys'], message: 'Duplicate key.' });
      seen.add(key);
      const issue = scalarTextIssue(table.result, row.value);
      if (issue) ctx.addIssue({ code: 'custom', path: ['rows', i, 'value'], message: issue });
    });
    if (table.default !== undefined) {
      const issue = scalarTextIssue(table.result, table.default);
      if (issue) ctx.addIssue({ code: 'custom', path: ['default'], message: issue });
    }
  });
export type LookupValue = z.infer<typeof lookupValueSchema>;

const daySchema = z.union([z.number().int().min(1).max(31), z.literal('last')]);
const offsetSchema = z.number().int().min(-12).max(12);

export const calendarEntrySchema = z.strictObject({
  id: identSchema,
  label: z.string().max(200),
  /** Period months (1–12) the obligation exists for; omitted = every month. */
  months: z.array(monthSchema).min(1).max(12).optional(),
  /** Due day in the target month; clamped to the month's last day. */
  day: daySchema,
  /** Target month relative to the period month (1 = following month). */
  monthOffset: offsetSchema,
  overrides: z
    .array(z.strictObject({ month: monthSchema, day: daySchema, monthOffset: offsetSchema }))
    .max(12)
    .optional(),
});
export const calendarValueSchema = z
  .strictObject({ kind: z.literal('calendar'), entries: z.array(calendarEntrySchema).max(200) })
  .refine(
    (c) => new Set(c.entries.map((e) => e.id)).size === c.entries.length,
    'Duplicate entry id.',
  );
export type CalendarValue = z.infer<typeof calendarValueSchema>;

export const formulaValueSchema = z.strictObject({
  kind: z.literal('formula'),
  source: z.string().max(4000),
});
export type FormulaValue = z.infer<typeof formulaValueSchema>;

export const componentResultSchema = z.enum(['money', 'number', 'boolean']);
export const componentSchema = z.strictObject({
  name: identSchema,
  label: z.string().max(200).optional(),
  formula: z.string().max(4000),
  /** Boolean formula; when false the component is 0 (money/number) or false. */
  eligibility: z.string().max(4000).optional(),
  /** Result type, money when omitted. */
  result: componentResultSchema.optional(),
});
export type ComponentDefinition = z.infer<typeof componentSchema>;
export const componentsValueSchema = z.strictObject({
  kind: z.literal('components'),
  components: z.array(componentSchema).max(200),
});
export type ComponentsValue = z.infer<typeof componentsValueSchema>;

export const fieldValueSchema = z.discriminatedUnion('kind', [
  moneyValueSchema,
  rateValueSchema,
  countValueSchema,
  dateValueSchema,
  textValueSchema,
  booleanValueSchema,
  slabsValueSchema,
  lookupValueSchema,
  calendarValueSchema,
  formulaValueSchema,
  componentsValueSchema,
]);
export type FieldValue = z.infer<typeof fieldValueSchema>;
export type FieldKind = FieldValue['kind'];

// ---------------------------------------------------------------- pack definitions (shape)

const variableSchema = z.strictObject({ name: identSchema, type: formulaTypeSchema });
export type VariableDeclaration = z.infer<typeof variableSchema>;
const variablesSchema = z
  .array(variableSchema)
  .max(100)
  .refine((vs) => new Set(vs.map((v) => v.name)).size === vs.length, 'Duplicate variable.');

const specBase = { name: identSchema, label: z.string().max(200).optional() };

export const fieldSpecSchema = z.union([
  z.strictObject({
    ...specBase,
    kind: scalarKindSchema,
    /** Allowed values for a text field. */
    options: z.array(z.string().max(64)).min(1).max(50).optional(),
  }),
  z.strictObject({
    ...specBase,
    kind: z.literal('slabs'),
    mode: z.enum(['flat', 'progressive']),
    basis: z.enum(['money', 'count']),
    result: z.enum(['money', 'rate']),
  }),
  z.strictObject({
    ...specBase,
    kind: z.literal('lookup'),
    dimensions: z.array(identSchema).min(1).max(4),
    result: lookupResultSchema,
  }),
  z.strictObject({ ...specBase, kind: z.literal('calendar') }),
  z.strictObject({
    ...specBase,
    kind: z.literal('formula'),
    result: formulaTypeSchema,
    variables: variablesSchema,
  }),
  z.strictObject({ ...specBase, kind: z.literal('components'), variables: variablesSchema }),
]);
export type FieldSpec = z.infer<typeof fieldSpecSchema>;

export const packDefinitionSchema = z
  .strictObject({
    key: packKeySchema,
    label: z.string().max(200),
    description: z.string().max(2000).optional(),
    /** When true, every version carries a regime tag and a `<key>:regime` selector picks one. */
    regimeAware: z.boolean(),
    fields: z.array(fieldSpecSchema).min(1).max(100),
  })
  .refine(
    (p) => new Set(p.fields.map((f) => f.name)).size === p.fields.length,
    'Duplicate field name.',
  );
export type PackDefinition = z.infer<typeof packDefinitionSchema>;

// ---------------------------------------------------------------- versions

export const ruleVersionSchema = z
  .strictObject({
    id: versionIdSchema,
    packKey: versionPackKeySchema,
    /** First day the version applies (inclusive). */
    effectiveFrom: dateSchema,
    /** Last day the version applies (inclusive); omitted = open-ended. */
    effectiveTo: dateSchema.optional(),
    scope: scopeSchema,
    regime: regimeSchema.optional(),
    status: statusSchema,
    verified: z.boolean(),
    /** Where the value comes from: notification, circular, policy document. */
    source: z.string().max(1000),
    changeNote: z.string().max(2000),
    values: z.record(identSchema, fieldValueSchema),
  })
  .refine((v) => v.effectiveTo === undefined || v.effectiveTo >= v.effectiveFrom, {
    message: 'effectiveTo must not be before effectiveFrom.',
    path: ['effectiveTo'],
  });
export type RuleVersion = z.infer<typeof ruleVersionSchema>;

/** A captured resolution set: the exact version ids a calculation used. */
export const pinSchema = z.strictObject({ versionIds: z.array(versionIdSchema).max(10000) });
export type Pin = z.infer<typeof pinSchema>;

export const BUNDLE_FORMAT = 'solarhr.rules/1';
export const ruleBundleSchema = z.strictObject({
  format: z.literal(BUNDLE_FORMAT),
  packs: z.array(packDefinitionSchema),
  versions: z.array(ruleVersionSchema),
});
export type RuleBundle = z.infer<typeof ruleBundleSchema>;

function decimalLess(a: string, b: string): boolean {
  // Exact comparison of two decimal strings without floats.
  const scale = (s: string) => {
    const [i = '0', f = ''] = s.replace('-', '').split('.');
    const v = BigInt(i + f.padEnd(8, '0'));
    return s.startsWith('-') ? -v : v;
  };
  return scale(a) < scale(b);
}
