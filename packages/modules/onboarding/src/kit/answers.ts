import type { AnswerDef, AnswerType, Filler, FormDefinition } from './model';

/*
 * The answers the product already holds, by the name a form uses for them. A form never stores a
 * copy: it reads the person's record, the case or the joining record. What a company asks that is
 * not here is one of its own answers (`own.<key>`), stored once and read by every form. Pure.
 */

export type SecretKind =
  'aadhaar' | 'pan' | 'uan' | 'esic' | 'bank_account' | 'document' | 'amount';

export interface BuiltinAnswer {
  key: string;
  label: string;
  type: AnswerType;
  /** `joiner`: the joiner's own answer. `company`: the company's own fact about the job. */
  by: 'joiner' | 'company';
  /** Sealed: masked unless a form prints it in full. */
  secret?: SecretKind;
  /** The onboarding section where the joiner answers it. */
  section?: string;
}

const a = (
  key: string,
  label: string,
  type: AnswerType,
  section: string | null,
  secret?: SecretKind,
): BuiltinAnswer => ({
  key,
  label,
  type,
  by: section ? 'joiner' : 'company',
  ...(section ? { section } : {}),
  ...(secret ? { secret } : {}),
});

export const BUILTIN_ANSWERS: readonly BuiltinAnswer[] = [
  a('person.fullName', 'Full name', 'text', 'personal'),
  a('person.preferredName', 'Preferred name', 'text', 'personal'),
  a('person.mobile', 'Mobile number', 'phone', 'personal'),
  a('person.alternatePhone', 'Other phone number', 'phone', 'personal'),
  a('person.email', 'Personal email', 'text', 'personal'),
  a('person.dateOfBirth', 'Date of birth', 'date', 'personal'),
  a('person.gender', 'Gender', 'choice', 'personal'),
  a('person.maritalStatus', 'Marital status', 'choice', 'personal'),
  a('person.dateOfMarriage', 'Date of marriage', 'date', 'personal'),
  a('person.bloodGroup', 'Blood group', 'text', 'personal'),
  a('person.nationality', 'Nationality', 'text', 'personal'),
  a('person.fatherName', "Father's name", 'text', 'family'),
  a('person.motherName', "Mother's name", 'text', 'family'),
  a('person.spouseName', "Spouse's name", 'text', 'family'),
  a('person.parentOrSpouseName', "Father's or spouse's name", 'text', 'family'),
  a('person.relativeRelation', 'Which of them that is', 'choice', 'family'),
  a('person.relationWord', 'Son, daughter or spouse', 'choice', 'family'),
  a('address.current', 'Current address', 'multiline', 'address'),
  a('address.currentPincode', 'Current PIN code', 'text', 'address'),
  a('address.permanent', 'Permanent address', 'multiline', 'address'),
  a('address.permanentPincode', 'Permanent PIN code', 'text', 'address'),
  a('address.permanentCity', 'Permanent town or city', 'text', 'address'),
  a('address.sameAsCurrent', 'Permanent address is the current one', 'yesno', 'address'),
  a('identity.aadhaar', 'Aadhaar number', 'text', 'identity', 'aadhaar'),
  a('identity.pan', 'PAN', 'text', 'identity', 'pan'),
  a('identity.uan', 'Universal account number', 'text', 'identity', 'uan'),
  a('identity.esic', 'Insurance (ESI) number', 'text', 'identity', 'esic'),
  a('identity.passport', 'Passport number', 'text', 'identity', 'document'),
  a('identity.passportExpiry', 'Passport valid until', 'date', 'identity'),
  a('identity.licence', 'Driving licence number', 'text', 'identity', 'document'),
  a('identity.licenceExpiry', 'Driving licence valid until', 'date', 'identity'),
  a('bank.holder', 'Account holder', 'text', 'bank'),
  a('bank.name', 'Bank', 'text', 'bank'),
  a('bank.branch', 'Branch', 'text', 'bank'),
  a('bank.account', 'Account number', 'text', 'bank', 'bank_account'),
  a('bank.ifsc', 'IFSC code', 'text', 'bank'),
  a('bank.micr', 'MICR code', 'text', 'bank'),
  a('bank.accountType', 'Account type', 'choice', 'bank'),
  a('pf.previousMember', 'Earlier member of the provident fund', 'yesno', 'pf_declaration'),
  a('pf.previousPensionMember', 'Earlier member of the pension scheme', 'yesno', 'pf_declaration'),
  a(
    'pf.previousAccount',
    'Earlier provident fund account',
    'text',
    'pf_declaration',
    'bank_account',
  ),
  a('pf.previousEstablishment', 'Earlier establishment', 'text', 'pf_declaration'),
  a('pf.dateOfLeaving', 'Date of leaving it', 'date', 'pf_declaration'),
  a('pf.schemeCertificateNo', 'Scheme certificate number', 'text', 'pf_declaration'),
  a('pf.internationalWorker', 'International worker', 'yesno', 'pf_declaration'),
  a('pf.country', 'Country of origin', 'text', 'pf_declaration'),
  a('health.hasConditions', 'Has health conditions', 'yesno', 'declarations'),
  a('health.details', 'Health conditions', 'multiline', 'declarations'),
  a('legal.hasRecord', 'Has a legal or disciplinary record', 'yesno', 'declarations'),
  a('legal.details', 'Legal or disciplinary record', 'multiline', 'declarations'),
  a('consent.background', 'Agreed to background verification', 'yesno', 'consents'),
  a('consent.data', 'Agreed to the processing of personal data', 'yesno', 'consents'),
  a('tax.regime', 'Tax regime', 'choice', 'tax'),
  a('tax.previousEmployer', 'Earlier employer this year', 'text', 'tax'),
  a('tax.previousIncome', 'Pay from the earlier employer this year', 'money', 'tax', 'amount'),
  a('tax.previousTaxDeducted', 'Tax the earlier employer deducted', 'money', 'tax', 'amount'),
  a('job.employeeCode', 'Employee code', 'text', null),
  a('job.designation', 'Designation', 'text', null),
  a('job.department', 'Department', 'text', null),
  a('job.location', 'Place of posting', 'text', null),
  a('job.postingKind', 'Office or site', 'choice', null),
  a('job.joiningDate', 'Date of joining', 'date', null),
  a('job.entity', 'Employer', 'text', null),
  a('job.managerName', 'Reporting manager', 'text', null),
  a('job.firstJob', 'First job', 'yesno', 'personal'),
  a('job.joinsMidYear', 'Joins part-way through the tax year', 'yesno', null),
  a('job.esiApplies', 'Covered by ESI', 'yesno', null),
  a('job.reportedDate', 'Date reported for duty', 'date', null),
  a('job.reportedTime', 'Time reported', 'text', null),
  a('job.reportedPlace', 'Place reported', 'text', null),
  a('exit.assetsReturned', 'All assets returned', 'yesno', null),
  a('exit.clearedBy', 'Return cleared by', 'text', null),
  a('exit.clearedOn', 'Return cleared on', 'date', null),
  a('kit.today', 'Today', 'date', null),
];

const byKey = new Map(BUILTIN_ANSWERS.map((x) => [x.key, x]));

/**
 * What a form may print in full, once a second person has approved it: identity numbers, the bank
 * account and the declared tax amounts. Passport and licence numbers are not among them: no right
 * reveals them anywhere in the product. `tax.heads` stands for the amount column of the deductions
 * table.
 */
export const PRINTABLE_IN_FULL = [
  'identity.aadhaar',
  'identity.pan',
  'identity.uan',
  'identity.esic',
  'pf.previousAccount',
  'bank.account',
  'tax.previousIncome',
  'tax.previousTaxDeducted',
  'tax.heads',
] as const;
export type PrintableInFull = (typeof PRINTABLE_IN_FULL)[number];
export const isPrintableInFull = (ref: string): ref is PrintableInFull =>
  (PRINTABLE_IN_FULL as readonly string[]).includes(ref);

/**
 * The sealed value a table column shows, if it shows one. A company answer counts by its name:
 * whether it is sealed is the validator's to say, against the kit's own questions.
 */
export const sealedColumnRef = (
  source: string | undefined,
  column: { answer?: string | undefined; field?: string | undefined },
): string | null => {
  if (column.answer)
    return isPrintableInFull(column.answer) || column.answer.startsWith(OWN) ? column.answer : null;
  return source === 'taxHeads' && column.field === 'amount' ? 'tax.heads' : null;
};

/** The sealed values a form asks to print in full: built-in ones and the company's own. */
export const fullAskedBy = (form: Pick<FormDefinition, 'blocks'>): string[] => [
  ...new Set(
    form.blocks.flatMap((b): string[] => {
      if (b.kind === 'fields')
        return b.fields.flatMap((f) =>
          f.full && (isPrintableInFull(f.answer) || f.answer.startsWith(OWN)) ? [f.answer] : [],
        );
      if (b.kind !== 'table') return [];
      return b.columns.flatMap((c) => {
        const ref = c.full ? sealedColumnRef(b.source, c) : null;
        return ref ? [ref] : [];
      });
    }),
  ),
];

/** The last part of every built-in name (`dateOfBirth`): a company question may not copy one. */
const BUILTIN_NAMES: ReadonlySet<string> = new Set(
  BUILTIN_ANSWERS.map((x) => x.key.slice(x.key.indexOf('.') + 1).toLowerCase()),
);
/** Other names a second, unmasked copy of a sealed number of the record would go by. */
const NUMBERS_OF_THE_RECORD =
  /aadhaar|aadhar|^pan(no|num|number|card|cardnumber)?$|^(bank)?account(no|num|number)$|^bankaccount$|^uan(no|number)?$|^(esic|esi|passport|licence|license)(no|num|number)$/;
export const copiesBuiltin = (ownName: string): boolean =>
  BUILTIN_NAMES.has(ownName.toLowerCase()) || NUMBERS_OF_THE_RECORD.test(ownName.toLowerCase());
export const builtinAnswer = (key: string): BuiltinAnswer | undefined => byKey.get(key);

/** Lists of the record a table can print, with the columns each row has. */
export const ROW_SOURCES: Record<string, { label: string; fields: readonly string[] }> = {
  emergency: {
    label: 'Emergency contacts',
    fields: ['name', 'relation', 'phone', 'alternatePhone'],
  },
  family: {
    label: 'Family',
    fields: ['name', 'relation', 'dateOfBirth', 'age', 'dependent', 'occupation'],
  },
  education: {
    label: 'Education',
    fields: ['level', 'qualification', 'institution', 'board', 'year', 'result'],
  },
  experience: {
    label: 'Earlier employment',
    fields: ['employer', 'designation', 'from', 'to', 'reason'],
  },
  references: {
    label: 'References',
    fields: ['name', 'organisation', 'relation', 'phone', 'email'],
  },
  pfNominees: {
    label: 'Provident fund nominees',
    fields: ['name', 'relation', 'dateOfBirth', 'age', 'share', 'guardian', 'guardianAddress'],
  },
  gratuityNominees: {
    label: 'Gratuity nominees',
    fields: ['name', 'relation', 'dateOfBirth', 'age', 'share', 'guardian', 'guardianAddress'],
  },
  pensionFamily: {
    label: 'Family for the pension',
    fields: ['name', 'relation', 'dateOfBirth', 'age'],
  },
  esiFamily: {
    label: 'Family for ESI',
    fields: ['name', 'relation', 'dateOfBirth', 'age', 'residing', 'residence'],
  },
  taxHeads: { label: 'Declared deductions', fields: ['head', 'key', 'amount'] },
  assets: {
    label: 'Assets handed over',
    fields: ['category', 'item', 'serial', 'condition', 'issuedOn', 'returned', 'returnedOn'],
  },
};
export type RowSource = keyof typeof ROW_SOURCES;

export const OWN = 'own.';
export const ownKey = (ref: string): string | null =>
  ref.startsWith(OWN) ? ref.slice(OWN.length) : null;

/** What a form needs to know about any answer it names, built in or the company's own. */
export interface AnswerInfo {
  ref: string;
  label: string;
  type: AnswerType;
  by: Filler | 'company';
  perRow: boolean;
  required: boolean;
  secret: SecretKind | null;
  section: string | null;
  options: { value: string; label: string }[];
}

export type Sealing = 'amount' | 'pan' | 'aadhaar' | 'bank_account';

const WRITTEN: readonly string[] = ['text', 'multiline', 'number'];

const wordsOf = (text: string) =>
  text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);

/** What a question looks like by its name: money, or an identity, tax or bank number. */
export function looksSealed(def: Pick<AnswerDef, 'key' | 'label' | 'type'>): Sealing | null {
  if (def.type === 'money') return 'amount';
  if (!WRITTEN.includes(def.type)) return null;
  const words = new Set([...wordsOf(def.key), ...wordsOf(def.label)]);
  const has = (...any: string[]) => any.some((word) => words.has(word));
  if (has('aadhaar', 'aadhar')) return 'aadhaar';
  if (has('account', 'acct', 'iban')) return 'bank_account';
  if (has('pan', 'tan', 'gstin', 'uan', 'esic', 'passport', 'licence', 'license', 'voter'))
    return 'pan';
  return has('tax', 'gst') && has('number', 'no', 'num', 'id') ? 'pan' : null;
}

/** Ways a date or an international phone number is written: digits that are not a sealed number. */
const NOT_A_NUMBER =
  /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\+\d{1,3}[ -]?\d{5}[ -]?\d{5}\b/g;
/** A PAN, TAN or GSTIN, run together or spaced in capitals. */
const CARD_NUMBERS = [
  /\b[A-Z]{5}[ ./-]?\d{4}[ ./-]?[A-Z]\b/,
  /\b[A-Z]{4}[ ./-]?\d{5}[ ./-]?[A-Z]\b/,
  /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]{3}\b/,
];
/** Ten digits are a mobile number. */
const byLength = (digits: string): Sealing | null =>
  digits.length === 12
    ? 'aadhaar'
    : /^(\d{9}|\d{11}|\d{13,18})$/.test(digits)
      ? 'bank_account'
      : null;

/**
 * What the numbers in a written value look like, whatever its question is called and however they
 * are separated, inside a sentence or several to a field.
 */
export function shapeKinds(type: string, value: string): Sealing[] {
  if (!WRITTEN.includes(type)) return [];
  const kinds = new Set<Sealing>();
  const text = value.replace(NOT_A_NUMBER, ' | ');
  if (
    CARD_NUMBERS.some((pattern) => pattern.test(text)) ||
    CARD_NUMBERS.some((pattern) => pattern.test(value.replace(/[^A-Za-z0-9]/g, '').toUpperCase()))
  )
    kinds.add('pan');
  if (/(?<!\d)\d{4}[ .-]\d{4}[ .-]\d{4}(?!\d)/.test(text)) kinds.add('aadhaar');
  // Each run of digits on its own, and each written in groups with something between them.
  const runs = text.match(/\d+/g) ?? [];
  const grouped = text.split(/[,;|\n]|[A-Za-z]+/).map((part) => part.replace(/\D/g, ''));
  for (const digits of [...runs, ...grouped]) {
    const kind = byLength(digits);
    if (kind) kinds.add(kind);
  }
  return [...kinds];
}

export const shapeSealed = (type: string, value: string): Sealing | null =>
  shapeKinds(type, value)[0] ?? null;

/**
 * What a company's own answer is sealed as, if it is. Sealed is the default for anything that looks
 * like money or a number of the kind the record seals; `none` is in force only once a second person
 * has approved it (`writeKit` keeps the seal until then).
 */
export const sealedAs = (
  def: Pick<AnswerDef, 'key' | 'label' | 'type' | 'secret'>,
): Sealing | null => (def.secret === 'none' ? null : (def.secret ?? looksSealed(def)));

export function answerInfo(ref: string, own: readonly AnswerDef[]): AnswerInfo | null {
  const key = ownKey(ref);
  if (key !== null) {
    const def = own.find((d) => d.key === key);
    return def
      ? {
          ref,
          label: def.label,
          type: def.type,
          by: def.by,
          perRow: def.perRow ?? false,
          required: def.required ?? false,
          secret: sealedAs(def),
          section: null,
          options: def.options ?? [],
        }
      : null;
  }
  const def = builtinAnswer(ref);
  return def
    ? {
        ref,
        label: def.label,
        type: def.type,
        by: def.by,
        perRow: false,
        required: false,
        secret: def.secret ?? null,
        section: def.section ?? null,
        options: [],
      }
    : null;
}
