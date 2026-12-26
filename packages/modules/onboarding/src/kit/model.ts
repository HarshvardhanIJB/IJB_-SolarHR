import { z } from 'zod';
import { conditionSchema } from '../applicability';

/*
 * The company's joining kit as data: a cover sheet and numbered forms, each an ordered list of
 * blocks, with the company's own titles, codes, wording, tick boxes and signature blocks. Nothing
 * of any company's kit is written in code: it is entered on the designer screen or imported.
 * Pure: the browser and the server read the same schema.
 */

/** Who fills a part or signs a block. `witness` only signs. */
export const PARTIES = ['joiner', 'hr', 'manager', 'finance', 'safety', 'it', 'witness'] as const;
export type Party = (typeof PARTIES)[number];
export const FILLERS = ['joiner', 'hr', 'manager', 'finance', 'safety', 'it'] as const;
export type Filler = (typeof FILLERS)[number];

export const ANSWER_TYPES = [
  'text',
  'multiline',
  'date',
  'yesno',
  'choice',
  'money',
  'number',
  'phone',
] as const;
export type AnswerType = (typeof ANSWER_TYPES)[number];

const short = (max: number) => z.string().trim().min(1).max(max);
const wording = (max: number) => z.string().trim().max(max);
const ident = z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/);
/** A built-in answer (`person.fullName`) or one the company defined (`own.religion`). */
const answerRef = z.string().regex(/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+){1,2}$/);

const option = z.strictObject({ value: short(60), label: short(120) });

export const answerDef = z.strictObject({
  key: ident,
  label: short(200),
  type: z.enum(ANSWER_TYPES),
  options: z.array(option).max(30).optional(),
  by: z.enum(FILLERS),
  /** Asked once for each row of a table (last pay of each earlier employer). */
  perRow: z.boolean().optional(),
  required: z.boolean().optional(),
  hint: wording(300).optional(),
  /**
   * The kind of a sealed answer: masked on every screen and page, in full only where the built-in
   * values of that kind are. An amount of money is sealed as `amount` whether or not it says so.
   */
  secret: z.enum(['amount', 'pan', 'aadhaar', 'bank_account', 'none']).optional(),
});
export type AnswerDef = z.infer<typeof answerDef>;

export const ruleSchema = z.union([
  conditionSchema,
  /** A tick of the company's own answers (the employment category HR chose). */
  z.strictObject({
    fact: z.literal('answer'),
    answer: answerRef,
    op: z.enum(['in', 'not_in']),
    value: z.array(short(60)).min(1).max(20),
  }),
]);
export type Rule = z.infer<typeof ruleSchema>;
const rules = z.array(ruleSchema).max(8);

const tickOption = z.strictObject({
  label: short(120),
  /** The stored values that tick this box: one stored answer, each form says how it prints it. */
  values: z.array(short(60)).min(1).max(12),
});

const fieldRef = z.strictObject({
  answer: answerRef,
  label: wording(200),
  /** Print an identity or account number in full on this form. Masked everywhere else. */
  full: z.boolean().optional(),
  wide: z.boolean().optional(),
});
export type FieldRef = z.infer<typeof fieldRef>;

const column = z.strictObject({
  label: wording(120),
  /** A field of the table's source row. */
  field: ident.optional(),
  /** A company answer asked for each row. */
  answer: answerRef.optional(),
  /** Tick boxes instead of the value. */
  options: z.array(tickOption).max(8).optional(),
  full: z.boolean().optional(),
  /** Share of the table's width. */
  width: z.number().int().min(1).max(12).optional(),
});
export type Column = z.infer<typeof column>;

const fixedRow = z.strictObject({
  key: ident,
  /** Wording of the row's leading cells, by column (a row title, a coverage summary). */
  cells: z.array(wording(600)).max(8).optional(),
  /** Which row of the source belongs here (the secondary-school row of the education list). */
  match: z.strictObject({ field: ident, values: z.array(short(60)).min(1).max(8) }).optional(),
});
export type FixedRow = z.infer<typeof fixedRow>;

const signatureSlot = z.strictObject({
  id: ident,
  party: z.enum(PARTIES),
  title: short(120),
  /** `either`: online, or on paper with the scan recorded. */
  how: z.enum(['online', 'paper', 'either']),
  lines: z.array(z.enum(['name', 'date', 'place', 'designation', 'code'])).max(5),
  /** Wording printed above this signature. */
  statement: wording(1000).optional(),
  /**
   * Signed when the person leaves, once their exit clearance exists (equipment returned): printed
   * blank until then, and not part of the joining form's completion.
   */
  atExit: z.boolean().optional(),
});
export type SignatureSlot = z.infer<typeof signatureSlot>;

const checklistRow = z.strictObject({
  key: ident,
  /** The onboarding checklist document this line stands for, when there is one. */
  document: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,59}$/)
    .optional(),
  description: short(300),
  requirement: wording(60),
  appliesWhen: rules.optional(),
});
export type KitChecklistRow = z.infer<typeof checklistRow>;

/** What any block may say about where it goes: `newPage` starts it on a new page, as paper does. */
const placed = { newPage: z.boolean().optional() };

export const blockSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...placed, kind: z.literal('heading'), text: short(200) }),
  z.strictObject({
    ...placed,
    kind: z.literal('text'),
    text: short(6000),
    /** `note`: a boxed instruction. */
    note: z.boolean().optional(),
  }),
  z.strictObject({
    ...placed,
    kind: z.literal('fields'),
    columns: z.union([z.literal(1), z.literal(2)]).optional(),
    fields: z.array(fieldRef).min(1).max(30),
  }),
  z.strictObject({
    ...placed,
    kind: z.literal('ticks'),
    label: wording(200),
    answer: answerRef,
    options: z.array(tickOption).min(1).max(12),
    /** A box for anything the options do not cover, with the value written beside it. */
    other: z.strictObject({ label: short(120), answer: answerRef.optional() }).optional(),
  }),
  z.strictObject({
    ...placed,
    kind: z.literal('table'),
    /** The list in the record the rows come from; none for a table of fixed rows only. */
    source: z.string().max(30).optional(),
    columns: z.array(column).min(1).max(8),
    rows: z.array(fixedRow).max(30).optional(),
    /** Blank rows to print at least (for writing on paper). */
    minRows: z.number().int().min(0).max(20).optional(),
    numbered: z.boolean().optional(),
  }),
  z.strictObject({
    ...placed,
    kind: z.literal('strike'),
    /** Sentences; one is struck out when the answer is not among `keepWhen`. */
    lines: z
      .array(
        z.strictObject({
          text: short(1000),
          answer: answerRef.optional(),
          keepWhen: z.array(short(60)).max(12).optional(),
        }),
      )
      .min(1)
      .max(12),
  }),
  z.strictObject({
    ...placed,
    kind: z.literal('checklist'),
    rows: z.array(checklistRow).min(1).max(40),
    headings: z.strictObject({
      description: short(60),
      requirement: short(60),
      submitted: short(30),
      verified: short(30),
      remarks: short(60),
    }),
  }),
  z.strictObject({
    ...placed,
    kind: z.literal('index'),
    headings: z.strictObject({
      code: short(60),
      title: short(60),
      applicability: short(60),
      status: short(30),
    }),
  }),
  z.strictObject({ ...placed, kind: z.literal('photo'), label: short(120) }),
  z.strictObject({
    ...placed,
    kind: z.literal('signatures'),
    slots: z.array(signatureSlot).min(1).max(6),
  }),
]);
export type Block = z.infer<typeof blockSchema>;
export const BLOCK_KINDS = [
  'heading',
  'text',
  'fields',
  'ticks',
  'table',
  'strike',
  'checklist',
  'index',
  'photo',
  'signatures',
] as const satisfies readonly Block['kind'][];

export const formCode = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,29}$/);

/**
 * How densely a form prints, and how many pages it is meant to fill: the company's choice. Below the
 * floors a form can neither be read nor written on, so no setting goes under them.
 */
export const TYPE_SIZE = { floor: 7.5, standard: 9.5, ceiling: 11 } as const; // points
export const ROW_HEIGHT = { floor: 4.5, standard: 5.8, ceiling: 9 } as const; // millimetres
export const pageLayout = z.strictObject({
  pages: z.number().int().min(1).max(6).optional(),
  typeSize: z.number().min(TYPE_SIZE.floor).max(TYPE_SIZE.ceiling).optional(),
  rowHeight: z.number().min(ROW_HEIGHT.floor).max(ROW_HEIGHT.ceiling).optional(),
});
export type PageLayout = z.infer<typeof pageLayout>;

export const formDefinition = z.strictObject({
  code: formCode,
  title: short(200),
  subtitle: wording(300).optional(),
  documentNumber: wording(60).optional(),
  revision: wording(30).optional(),
  departmentLabel: wording(80).optional(),
  /** The words the index prints for when the form applies. */
  applicability: wording(80),
  appliesWhen: rules.optional(),
  /** `paper`: the form is printed, signed in ink and its scan recorded; no box is signed online. */
  signing: z.enum(['either', 'paper']).optional(),
  /** The statutory declaration this form is the company's version of. */
  standsFor: z
    .enum(['pf_declaration', 'pf_nomination', 'gratuity_nomination', 'esi_declaration'])
    .optional(),
  blocks: z.array(blockSchema).min(1).max(60),
  layout: pageLayout.optional(),
});
export type FormDefinition = z.infer<typeof formDefinition>;

export const kitDefinition = z.strictObject({
  /** The strapline under the company name in every header. */
  strapline: wording(200).optional(),
  contactLine: wording(300).optional(),
  addresses: z.array(wording(300)).max(4).optional(),
  /** The confidentiality line in every footer, beside the page number. */
  footer: wording(200),
  cover: z.strictObject({
    title: short(200),
    subtitle: wording(300).optional(),
    blocks: z.array(blockSchema).max(30),
    layout: pageLayout.optional(),
  }),
  /** The questions the company's forms ask that the record does not hold. */
  answers: z.array(answerDef).max(150),
  /**
   * The server's own record of which questions are sealed, so that removing a question and adding
   * it again does not open what was stored. Whatever a file or a screen sends here is ignored.
   */
  seals: z.record(z.string(), z.enum(['amount', 'pan', 'aadhaar', 'bank_account'])).optional(),
});
export type KitDefinition = z.infer<typeof kitDefinition>;

/** A whole kit as imported or exported. */
export const kitFile = z.strictObject({
  kit: kitDefinition,
  forms: z.array(formDefinition).max(40),
});
export type KitFile = z.infer<typeof kitFile>;

export const signatureSlots = (form: Pick<FormDefinition, 'blocks'>): SignatureSlot[] =>
  form.blocks.flatMap((b) => (b.kind === 'signatures' ? b.slots : []));

/** `{{answer.key}}` blanks and `{{choose:answer.key|value=Label|…}}` alternatives in wording. */
export const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;

export type Placeholder =
  | { kind: 'blank'; answer: string }
  | { kind: 'choose'; answer: string; options: { value: string; label: string }[] };

export function parsePlaceholder(body: string): Placeholder | null {
  if (body.startsWith('choose:')) {
    const [ref, ...rest] = body.slice('choose:'.length).split('|');
    const options = rest.map((part) => {
      const [value, ...label] = part.split('=');
      return { value: value!.trim(), label: label.join('=').trim() };
    });
    if (!answerRef.safeParse(ref!.trim()).success || options.length < 2) return null;
    if (options.some((o) => !o.value || !o.label)) return null;
    return { kind: 'choose', answer: ref!.trim(), options };
  }
  return answerRef.safeParse(body).success ? { kind: 'blank', answer: body } : null;
}

export function placeholdersOf(text: string): { raw: string; parsed: Placeholder | null }[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => ({
    raw: m[0],
    parsed: parsePlaceholder(m[1]!),
  }));
}
