/* The fields a person can ask to change, section by section. Labels are `records.field.<name>`. */

export interface FieldDef {
  name: string;
  type: 'text' | 'date' | 'number' | 'select' | 'check';
  options?: readonly string[];
  required?: boolean;
}

const text = (name: string, required = false): FieldDef => ({ name, type: 'text', required });
const date = (name: string, required = false): FieldDef => ({ name, type: 'date', required });
const select = (name: string, options: readonly string[], required = false): FieldDef => ({
  name,
  type: 'select',
  options,
  required,
});

export const DETAIL_FIELDS: readonly FieldDef[] = [
  text('preferredName'),
  text('phone'),
  text('alternatePhone'),
  text('personalEmail'),
  select('maritalStatus', ['single', 'married', 'divorced', 'widowed', 'undisclosed']),
  date('dateOfMarriage'),
  select('bloodGroup', ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']),
  text('nationality'),
  date('dateOfBirth'),
  select('gender', ['female', 'male', 'other', 'undisclosed']),
];

export const ADDRESS_FIELDS: readonly FieldDef[] = [
  text('line1', true),
  text('line2'),
  text('city', true),
  text('stateCode', true),
  text('pincode', true),
];

export const LIST_FIELDS = {
  family: [
    text('fullName', true),
    text('relation', true),
    date('dateOfBirth'),
    { name: 'isDependent', type: 'check' },
    text('occupation'),
  ],
  emergency: [
    text('fullName', true),
    text('relation', true),
    text('phone', true),
    text('alternatePhone'),
  ],
  education: [
    select(
      'level',
      [
        'secondary',
        'higher_secondary',
        'diploma',
        'graduate',
        'post_graduate',
        'doctorate',
        'other',
      ],
      true,
    ),
    text('qualification', true),
    text('institution', true),
    text('boardOrUniversity'),
    { name: 'yearOfPassing', type: 'number' },
    text('result'),
  ],
  experience: [
    text('employer', true),
    text('designation', true),
    date('fromDate', true),
    date('toDate'),
    text('reasonForLeaving'),
  ],
} as const satisfies Record<string, readonly FieldDef[]>;

export const BANK_FIELDS: readonly FieldDef[] = [
  text('accountHolderName', true),
  text('bankName', true),
  text('branch'),
  text('ifsc', true),
  text('accountNumber', true),
];

export const NOMINATION_TYPES = ['pf', 'gratuity', 'insurance'] as const;
export const IDENTIFIER_KINDS = ['aadhaar', 'pan', 'uan', 'esic'] as const;
export const SECTIONS = [
  'details',
  'address',
  'emergency',
  'family',
  'nomination',
  'education',
  'experience',
  'bank',
  'identifier',
] as const;
export type Section = (typeof SECTIONS)[number];
