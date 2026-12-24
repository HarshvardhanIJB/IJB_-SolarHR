import type { Block, FormDefinition, KitDefinition, KitFile, SignatureSlot } from './model';

/*
 * The demo company's joining kit: invented codes, titles and wording, with every kind of block the
 * product can print. A real company enters its own on the designer screen or imports it; nothing
 * here is any company's text.
 */

const GENDER = [
  { label: 'Woman', values: ['female'] },
  { label: 'Man', values: ['male'] },
  { label: 'Another', values: ['other', 'undisclosed'] },
];
const MARITAL = [
  { label: 'Single', values: ['single'] },
  { label: 'Married', values: ['married'] },
  { label: 'Widowed or divorced', values: ['widowed', 'divorced'] },
];
const YES_NO = [
  { label: 'Yes', values: ['yes'] },
  { label: 'No', values: ['no'] },
];

const sign = (
  id: string,
  party: SignatureSlot['party'],
  title: string,
  extra: Partial<SignatureSlot> = {},
): SignatureSlot => ({ id, party, title, how: 'either', lines: ['name', 'date'], ...extra });

const signatures = (...slots: SignatureSlot[]): Block => ({ kind: 'signatures', slots });
const heading = (text: string): Block => ({ kind: 'heading', text });
const text = (value: string, note = false): Block => ({
  kind: 'text',
  text: value,
  ...(note ? { note } : {}),
});

const answers: KitDefinition['answers'] = [
  {
    key: 'employmentCategory',
    label: 'Employment category',
    type: 'choice',
    options: [
      { value: 'office', label: 'Office staff' },
      { value: 'engineer', label: 'Field engineer' },
      { value: 'contract', label: 'On contract' },
    ],
    by: 'hr',
    required: true,
  },
  { key: 'siteName', label: 'Name of the site', type: 'text', by: 'hr' },
  { key: 'hrContact', label: 'Your HR contact', type: 'text', by: 'hr', required: true },
  { key: 'religion', label: 'Religion', type: 'text', by: 'joiner', required: true },
  {
    key: 'familyGender',
    label: 'Gender of the family member',
    type: 'text',
    by: 'joiner',
    perRow: true,
  },
  { key: 'contactCity', label: 'Town of the contact', type: 'text', by: 'joiner', perRow: true },
  {
    key: 'lastPay',
    label: 'Last yearly pay there',
    type: 'money',
    by: 'joiner',
    perRow: true,
    required: true,
  },
  {
    key: 'hasNoFamily',
    label: 'Do you have no family as the gratuity law describes it?',
    type: 'yesno',
    by: 'joiner',
    required: true,
  },
  {
    key: 'parentsNotDependent',
    label: 'Which of your parents does not depend on you?',
    type: 'choice',
    options: [
      { value: 'father', label: 'Father' },
      { value: 'mother', label: 'Mother' },
      { value: 'both', label: 'Both' },
    ],
    by: 'joiner',
    required: true,
  },
  { key: 'witnessName', label: 'Witness: full name', type: 'text', by: 'joiner', perRow: true },
  { key: 'witnessAddress', label: 'Witness: address', type: 'text', by: 'joiner', perRow: true },
];

const personalSheet: FormDefinition = {
  code: 'SUN-F03',
  title: 'Your details sheet',
  subtitle: 'The record we keep about you',
  documentNumber: 'SUN/PEOPLE/03',
  revision: '2',
  departmentLabel: 'People team',
  applicability: 'Everyone',
  blocks: [
    { kind: 'photo', label: 'Paste a recent photograph' },
    text('Write names exactly as your identity documents show them.', true),
    heading('1. About you'),
    {
      kind: 'fields',
      columns: 1,
      fields: [
        { answer: 'person.fullName', label: 'Name in full' },
        { answer: 'job.employeeCode', label: 'Employee code' },
        { answer: 'person.fatherName', label: 'Father' },
        { answer: 'person.motherName', label: 'Mother' },
        { answer: 'person.spouseName', label: 'Spouse' },
        { answer: 'person.dateOfBirth', label: 'Born on' },
      ],
    },
    { kind: 'ticks', label: 'Gender', answer: 'person.gender', options: GENDER },
    { kind: 'ticks', label: 'Marital state', answer: 'person.maritalStatus', options: MARITAL },
    {
      kind: 'fields',
      fields: [
        { answer: 'person.dateOfMarriage', label: 'Married on' },
        { answer: 'person.bloodGroup', label: 'Blood group' },
        { answer: 'person.nationality', label: 'Nationality' },
        { answer: 'identity.pan', label: 'PAN', full: true },
        { answer: 'identity.aadhaar', label: 'Aadhaar', full: true },
        { answer: 'identity.uan', label: 'Provident fund number', full: true },
        { answer: 'identity.licence', label: 'Driving licence' },
        { answer: 'identity.licenceExpiry', label: 'Licence valid to' },
        { answer: 'person.mobile', label: 'Mobile' },
        { answer: 'person.email', label: 'Email' },
      ],
    },
    heading('2. Where you live'),
    {
      kind: 'fields',
      columns: 1,
      fields: [
        { answer: 'address.current', label: 'Where you live now' },
        { answer: 'address.currentPincode', label: 'PIN' },
        { answer: 'address.permanent', label: 'Permanent address' },
        { answer: 'address.permanentPincode', label: 'Permanent PIN' },
      ],
    },
    {
      kind: 'ticks',
      label: 'Is the permanent address the one you live at?',
      answer: 'address.sameAsCurrent',
      options: YES_NO,
    },
    heading('3. Whom to call'),
    {
      kind: 'table',
      source: 'emergency',
      minRows: 2,
      numbered: true,
      columns: [
        { label: 'Name', field: 'name', width: 3 },
        { label: 'Relation', field: 'relation' },
        { label: 'Phone', field: 'phone' },
        { label: 'Town', answer: 'own.contactCity' },
      ],
    },
    heading('4. Family'),
    {
      kind: 'table',
      source: 'family',
      minRows: 4,
      numbered: true,
      columns: [
        { label: 'Name', field: 'name', width: 3 },
        { label: 'Relation', field: 'relation' },
        { label: 'Born on', field: 'dateOfBirth' },
        { label: 'Gender', answer: 'own.familyGender' },
        { label: 'Depends on you', field: 'dependent' },
      ],
    },
    heading('5. Studies'),
    {
      kind: 'table',
      source: 'education',
      columns: [
        { label: 'Level', width: 2 },
        { label: 'Course', field: 'qualification', width: 3 },
        { label: 'Institution', field: 'institution', width: 3 },
        { label: 'Year', field: 'year', width: 1 },
        { label: 'Result', field: 'result', width: 1 },
      ],
      rows: [
        { key: 'school', cells: ['School'], match: { field: 'level', values: ['secondary'] } },
        {
          key: 'senior',
          cells: ['Senior school or trade'],
          match: { field: 'level', values: ['higher_secondary', 'diploma'] },
        },
        { key: 'degree', cells: ['Degree'], match: { field: 'level', values: ['graduate'] } },
        {
          key: 'higher',
          cells: ['Higher degree'],
          match: { field: 'level', values: ['post_graduate', 'doctorate'] },
        },
        { key: 'other', cells: ['Certificates'], match: { field: 'level', values: ['other'] } },
      ],
    },
    heading('6. Earlier work, latest first'),
    {
      kind: 'table',
      source: 'experience',
      minRows: 3,
      columns: [
        { label: 'Employer', field: 'employer', width: 3 },
        { label: 'Last post', field: 'designation', width: 2 },
        { label: 'From', field: 'from' },
        { label: 'To', field: 'to' },
        { label: 'Last yearly pay', answer: 'own.lastPay' },
        { label: 'Why you left', field: 'reason', width: 3 },
      ],
    },
    heading('7. Health and legal'),
    {
      kind: 'ticks',
      label: 'Any allergy, long illness or fear of heights?',
      answer: 'health.hasConditions',
      options: YES_NO,
      other: { label: 'Which', answer: 'health.details' },
    },
    {
      kind: 'ticks',
      label: 'Any legal or disciplinary matter against you?',
      answer: 'legal.hasRecord',
      options: YES_NO,
      other: { label: 'Which', answer: 'legal.details' },
    },
    text(
      'I have given these details myself and they are correct. I will tell the company if any of them changes.',
    ),
    signatures(sign('joiner', 'joiner', 'Signed by the joiner'), sign('hr', 'hr', 'Checked by HR')),
  ],
};

const gratuity: FormDefinition = {
  code: 'SUN-F08',
  title: 'Gratuity: who receives it (Form F)',
  subtitle: 'Nomination under the gratuity law',
  standsFor: 'gratuity_nomination',
  documentNumber: 'SUN/PEOPLE/08',
  revision: '1',
  departmentLabel: 'People team',
  applicability: 'Everyone, by law',
  blocks: [
    text('To {{job.entity}}.'),
    text(
      'I, {{choose:person.gender|male=Mr|female=Ms|other=Mx}} {{person.fullName}}, name the people below to receive the gratuity due to me if I die, in the shares shown.',
    ),
    {
      kind: 'strike',
      lines: [
        {
          text: 'I have no family as the law describes it.',
          answer: 'own.hasNoFamily',
          keepWhen: ['yes'],
        },
        {
          text: 'The people named are members of my family.',
          answer: 'own.hasNoFamily',
          keepWhen: ['no'],
        },
        {
          text: 'My {{choose:own.parentsNotDependent|father=father|mother=mother|both=parents}} does not depend on me.',
        },
        { text: 'This nomination replaces any I made before.' },
      ],
    },
    heading('Nominees'),
    {
      kind: 'table',
      source: 'gratuityNominees',
      minRows: 3,
      numbered: true,
      columns: [
        { label: 'Name', field: 'name', width: 4 },
        { label: 'Relation', field: 'relation', width: 2 },
        { label: 'Age', field: 'age', width: 1 },
        { label: 'Share (%)', field: 'share', width: 1 },
      ],
    },
    heading('About the employee'),
    {
      kind: 'fields',
      columns: 1,
      fields: [
        { answer: 'person.fullName', label: 'Name of the employee' },
        { answer: 'own.religion', label: 'Religion' },
        { answer: 'job.department', label: 'Department' },
        { answer: 'job.designation', label: 'Post held' },
        { answer: 'job.employeeCode', label: 'Employee code' },
        { answer: 'job.joiningDate', label: 'Appointed on' },
        { answer: 'address.permanentCity', label: 'Home town' },
        { answer: 'address.permanent', label: 'Permanent address' },
      ],
    },
    { kind: 'ticks', label: 'Gender', answer: 'person.gender', options: GENDER },
    { kind: 'ticks', label: 'Marital state', answer: 'person.maritalStatus', options: MARITAL },
    heading('Witnesses: the nomination was signed before us'),
    {
      kind: 'table',
      columns: [
        { label: 'Witness', width: 1 },
        { label: 'Full name', answer: 'own.witnessName', width: 2 },
        { label: 'Address', answer: 'own.witnessAddress', width: 3 },
      ],
      rows: [
        { key: 'first', cells: ['First'] },
        { key: 'second', cells: ['Second'] },
      ],
    },
    signatures(
      sign('joiner', 'joiner', 'Employee', { lines: ['name', 'place', 'date'] }),
      sign('witnessOne', 'witness', 'First witness'),
      sign('witnessTwo', 'witness', 'Second witness'),
      sign('hr', 'hr', 'Recorded for the employer', { lines: ['name', 'designation', 'date'] }),
    ),
  ],
};

const cover: KitDefinition['cover'] = {
  title: 'Your joining forms',
  subtitle: 'Filled by HR: who is joining, and which forms are enclosed',
  blocks: [
    {
      kind: 'fields',
      columns: 1,
      fields: [
        { answer: 'person.fullName', label: 'New colleague' },
        { answer: 'job.employeeCode', label: 'Employee code' },
        { answer: 'job.designation', label: 'Designation' },
        { answer: 'job.department', label: 'Department' },
        { answer: 'job.joiningDate', label: 'Joining on' },
        { answer: 'job.managerName', label: 'Reports to' },
        { answer: 'own.hrContact', label: 'HR contact' },
      ],
    },
    {
      kind: 'ticks',
      label: 'Category',
      answer: 'own.employmentCategory',
      options: [
        { label: 'Office staff', values: ['office'] },
        { label: 'Field engineer', values: ['engineer'] },
        { label: 'On contract', values: ['contract'] },
      ],
    },
    {
      kind: 'ticks',
      label: 'Posted to',
      answer: 'job.postingKind',
      options: [
        { label: 'An office', values: ['office'] },
        { label: 'A site', values: ['site'] },
      ],
      other: { label: 'Site', answer: 'own.siteName' },
    },
    heading('Enclosed forms'),
    {
      kind: 'index',
      headings: {
        code: 'Code',
        title: 'Form',
        applicability: 'Applies to',
        status: 'Done',
      },
    },
  ],
};

export const demoKitDefinition: KitDefinition = {
  strapline: 'Invented demonstration company, solar engineering',
  contactLine: 'people@example.test',
  footer: 'Demonstration kit. Confidential.',
  cover,
  answers,
};

export const demoKitForms: FormDefinition[] = [personalSheet, gratuity];

export const demoKitFile = (): KitFile =>
  structuredClone({ kit: demoKitDefinition, forms: demoKitForms });
