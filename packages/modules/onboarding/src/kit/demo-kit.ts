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
  { key: 'offerReference', label: 'Offer letter reference', type: 'text', by: 'hr' },
  { key: 'offerDate', label: 'Offer letter date', type: 'date', by: 'hr' },
  { key: 'biometricId', label: 'Gate reader number', type: 'text', by: 'hr' },
  { key: 'workEmailMade', label: 'Work email created', type: 'yesno', by: 'hr' },
  { key: 'payrollEnrolled', label: 'Added to payroll and insurance', type: 'yesno', by: 'hr' },
  { key: 'desk', label: 'Desk or site camp', type: 'text', by: 'hr' },
  { key: 'inductionOn', label: 'Induction date', type: 'date', by: 'hr' },
  {
    key: 'engagement',
    label: 'Kind of engagement',
    type: 'choice',
    options: [
      { value: 'permanent', label: 'Permanent' },
      { value: 'probation', label: 'On probation' },
      { value: 'contract', label: 'On contract' },
    ],
    by: 'hr',
  },
  { key: 'payslipName', label: 'Name as the bank has it', type: 'text', by: 'joiner' },
  {
    key: 'bankMobile',
    label: 'Mobile number the bank knows',
    type: 'phone',
    by: 'joiner',
    required: true,
  },
  {
    key: 'needsAccount',
    label: 'Do you need a new salary account?',
    type: 'yesno',
    by: 'joiner',
    required: true,
  },
  {
    key: 'chequeSeen',
    label: 'Cancelled cheque on file',
    type: 'yesno',
    by: 'finance',
    required: true,
  },
  { key: 'refPost', label: 'Post of the referee', type: 'text', by: 'joiner', perRow: true },
  {
    key: 'checkResult',
    label: 'Result of the background check',
    type: 'choice',
    options: [
      { value: 'clear', label: 'Clear' },
      { value: 'query', label: 'Query raised' },
    ],
    by: 'hr',
  },
  { key: 'checkStartedOn', label: 'Check started on', type: 'date', by: 'hr' },
  { key: 'fundNumber', label: 'Provident fund number given', type: 'text', by: 'hr' },
  {
    key: 'clinicSelf',
    label: 'Preferred dispensary for you',
    type: 'text',
    by: 'joiner',
    required: true,
  },
  {
    key: 'clinicFamily',
    label: 'Preferred dispensary for your family',
    type: 'text',
    by: 'joiner',
  },
  {
    key: 'previousTan',
    label: 'Tax account number of the earlier employer',
    type: 'text',
    by: 'joiner',
  },
  { key: 'rentMonthly', label: 'Rent a month', type: 'money', by: 'joiner' },
  { key: 'landlord', label: 'Name of the landlord', type: 'text', by: 'joiner' },
  { key: 'landlordTax', label: 'Landlord tax number', type: 'text', by: 'joiner' },
  { key: 'loanInterest', label: 'Home loan interest this year', type: 'money', by: 'joiner' },
  {
    key: 'taxNoted',
    label: 'Regime noted in payroll',
    type: 'yesno',
    by: 'finance',
    required: true,
  },
  {
    key: 'policyRead',
    label: 'I have read and agree',
    type: 'yesno',
    by: 'joiner',
    perRow: true,
    required: true,
  },
  {
    key: 'conductBriefing',
    label: 'Briefing on conduct at work',
    type: 'choice',
    options: [
      { value: 'shared', label: 'Policy shared' },
      { value: 'booked', label: 'Session booked' },
    ],
    by: 'hr',
    required: true,
  },
  {
    key: 'conflict',
    label: 'Do you have an outside interest or a relative here to declare?',
    type: 'yesno',
    by: 'joiner',
    required: true,
  },
  { key: 'itemSerial', label: 'Make and serial number', type: 'text', by: 'it', perRow: true },
  { key: 'gearSize', label: 'Size', type: 'text', by: 'joiner', perRow: true },
  { key: 'gearIssued', label: 'Issued', type: 'yesno', by: 'safety', perRow: true },
  { key: 'systemUser', label: 'User name or access', type: 'text', by: 'it', perRow: true },
  { key: 'systemBy', label: 'Set up by', type: 'text', by: 'it', perRow: true },
  {
    key: 'safetyAgreed',
    label: 'I agree',
    type: 'yesno',
    by: 'joiner',
    perRow: true,
    required: true,
  },
  {
    key: 'inductionDone',
    label: 'Site induction completed',
    type: 'yesno',
    by: 'safety',
    required: true,
  },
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

/** A form of the demo kit, with what most of them share. */
const form = (
  code: string,
  title: string,
  applicability: string,
  blocks: Block[],
  extra: Partial<FormDefinition> = {},
): FormDefinition => ({
  code,
  title,
  revision: '1',
  departmentLabel: 'People team',
  applicability,
  blocks,
  ...extra,
});

const who: Block = {
  kind: 'fields',
  fields: [
    { answer: 'person.fullName', label: 'Name' },
    { answer: 'job.employeeCode', label: 'Employee code' },
    { answer: 'job.designation', label: 'Designation' },
    { answer: 'job.department', label: 'Department' },
    { answer: 'job.joiningDate', label: 'Joined on' },
    { answer: 'job.location', label: 'Posted at' },
  ],
};

const documents = form('SUN-F01', 'Papers you hand in', 'Everyone', [
  who,
  {
    kind: 'checklist',
    headings: {
      description: 'Paper',
      requirement: 'Needed from',
      submitted: 'In',
      verified: 'Seen',
      remarks: 'Notes and due date',
    },
    rows: [
      { key: 'offer', description: 'Signed offer letter', requirement: 'Everyone' },
      { key: 'pan', document: 'pan_card', description: 'PAN card copy', requirement: 'Everyone' },
      {
        key: 'aadhaar',
        document: 'aadhaar_card',
        description: 'Aadhaar card copy',
        requirement: 'Everyone',
      },
      {
        key: 'address',
        document: 'address_proof',
        description: 'Proof of address',
        requirement: 'Everyone',
      },
      { key: 'photo', document: 'photograph', description: 'Photographs', requirement: 'Everyone' },
      {
        key: 'study',
        document: 'highest_qualification',
        description: 'Highest qualification',
        requirement: 'Everyone',
      },
      {
        key: 'bank',
        document: 'bank_proof',
        description: 'Cancelled cheque or passbook page',
        requirement: 'Everyone',
      },
      {
        key: 'relieving',
        document: 'relieving_letter',
        description: 'Relieving letter from the last employer',
        requirement: 'Experienced',
        appliesWhen: [{ fact: 'firstJob', op: 'eq', value: false }],
      },
      {
        key: 'income',
        document: 'previous_income_statement',
        description: 'Earlier income and tax statement',
        requirement: 'Mid-year joiner',
        appliesWhen: [
          { fact: 'joinsMidYear', op: 'eq', value: true },
          { fact: 'firstJob', op: 'eq', value: false },
        ],
      },
      {
        key: 'fitness',
        document: 'site_fitness',
        description: 'Medical fitness for work at height',
        requirement: 'Site staff',
        appliesWhen: [{ fact: 'postingKind', op: 'eq', value: 'site' }],
      },
      {
        key: 'allowance',
        description: 'Meal allowance request slip',
        requirement: 'Optional',
        appliesWhen: [{ fact: 'payAtMost', value: '100' }],
      },
    ],
  },
  text(
    'These papers are genuine. I will hand in whatever is still pending within two weeks of joining.',
  ),
  signatures(sign('joiner', 'joiner', 'Handed in by'), sign('hr', 'hr', 'Seen by HR')),
]);

const report = form('SUN-F02', 'Reporting for work', 'Everyone', [
  text('To the head of people, {{job.entity}}.'),
  text(
    'With your offer {{own.offerReference}} of {{own.offerDate}}, I, {{choose:person.gender|male=Mr|female=Ms|other=Mx}} {{person.fullName}}, {{choose:person.relativeRelation|father=child|husband=spouse|spouse=spouse}} of {{person.parentOrSpouseName}}, report for work on {{job.joiningDate}} at {{job.reportedTime}} at {{job.location}}. I accept the terms of my appointment.',
  ),
  {
    kind: 'fields',
    fields: [
      { answer: 'person.fullName', label: 'Name in capitals' },
      { answer: 'job.designation', label: 'Designation' },
      { answer: 'job.department', label: 'Team' },
      { answer: 'job.managerName', label: 'Reporting to' },
      { answer: 'person.email', label: 'Personal email' },
      { answer: 'person.mobile', label: 'Mobile' },
    ],
  },
  {
    kind: 'ticks',
    label: 'Engagement',
    answer: 'own.engagement',
    options: [
      { label: 'Permanent', values: ['permanent'] },
      { label: 'Probation', values: ['probation'] },
      { label: 'Contract', values: ['contract'] },
    ],
  },
  heading('For the office'),
  {
    kind: 'fields',
    fields: [
      { answer: 'job.employeeCode', label: 'Code given' },
      { answer: 'own.biometricId', label: 'Gate reader number' },
      { answer: 'own.desk', label: 'Desk or camp' },
      { answer: 'own.inductionOn', label: 'Induction on' },
    ],
  },
  { kind: 'ticks', label: 'Work email', answer: 'own.workEmailMade', options: YES_NO },
  { kind: 'ticks', label: 'Payroll and insurance', answer: 'own.payrollEnrolled', options: YES_NO },
  signatures(
    sign('joiner', 'joiner', 'The joiner'),
    sign('manager', 'manager', 'Reporting manager'),
    sign('hr', 'hr', 'Accepted by HR'),
  ),
]);

const bankForm = form('SUN-F04', 'Where your pay goes', 'Everyone', [
  text(
    'Attach a cancelled cheque or the first page of your passbook. Pay goes only to an account in your own name.',
    true,
  ),
  who,
  {
    kind: 'fields',
    columns: 1,
    fields: [
      { answer: 'identity.pan', label: 'PAN', full: true },
      { answer: 'own.bankMobile', label: 'Mobile the bank knows' },
      { answer: 'bank.holder', label: 'Account holder' },
      { answer: 'bank.name', label: 'Bank' },
      { answer: 'bank.branch', label: 'Branch' },
      { answer: 'bank.account', label: 'Account number', full: true },
      { answer: 'bank.account', label: 'Account number again', full: true },
      { answer: 'bank.ifsc', label: 'IFSC' },
      { answer: 'bank.micr', label: 'MICR' },
    ],
  },
  {
    kind: 'ticks',
    label: 'Account type',
    answer: 'bank.accountType',
    options: [
      { label: 'Savings', values: ['savings'] },
      { label: 'Current', values: ['current'] },
    ],
  },
  {
    kind: 'ticks',
    label: 'Open a new salary account?',
    answer: 'own.needsAccount',
    options: YES_NO,
  },
  text(
    'I authorise the company to pay my salary, claims and final dues into this account, to make the deductions the law requires, and I will say a fortnight ahead if it changes.',
  ),
  { kind: 'ticks', label: 'Cheque on file', answer: 'own.chequeSeen', options: YES_NO },
  signatures(
    sign('joiner', 'joiner', 'Authorised by'),
    sign('finance', 'finance', 'Checked by finance'),
  ),
]);

const background = form('SUN-F05', 'Background check and your data', 'Everyone', [
  who,
  {
    kind: 'fields',
    fields: [
      { answer: 'person.dateOfBirth', label: 'Born on' },
      { answer: 'person.parentOrSpouseName', label: 'Parent or spouse' },
      { answer: 'identity.aadhaar', label: 'Aadhaar' },
      { answer: 'identity.pan', label: 'PAN' },
    ],
  },
  heading('People we may ask about you'),
  {
    kind: 'table',
    source: 'references',
    minRows: 3,
    numbered: true,
    columns: [
      { label: 'Name', field: 'name', width: 3 },
      { label: 'Post', answer: 'own.refPost', width: 2 },
      { label: 'Organisation', field: 'organisation', width: 2 },
      { label: 'Relationship', field: 'relation', width: 2 },
      { label: 'Contact', field: 'phone', width: 2 },
    ],
  },
  text(
    'I allow the company and its agency to check my studies, earlier work, identity, address and court records, and to keep and use my details for employment purposes only. I may see and correct them.',
  ),
  {
    kind: 'ticks',
    label: '',
    answer: 'consent.background',
    options: [{ label: 'I have read this and I consent', values: ['yes'] }],
  },
  heading('For HR'),
  { kind: 'fields', fields: [{ answer: 'own.checkStartedOn', label: 'Check started on' }] },
  {
    kind: 'ticks',
    label: 'Result',
    answer: 'own.checkResult',
    options: [
      { label: 'Clear', values: ['clear'] },
      { label: 'Query', values: ['query'] },
    ],
  },
  signatures(sign('joiner', 'joiner', 'Consent of'), sign('hr', 'hr', 'Check coordinator')),
]);

const fundDeclaration = form(
  'SUN-F06',
  'Provident fund declaration (Form 11)',
  'By law, provident fund',
  [
    {
      kind: 'fields',
      columns: 1,
      fields: [
        { answer: 'person.fullName', label: '1. Name of the member' },
        { answer: 'person.parentOrSpouseName', label: "2. Father's or husband's name" },
        { answer: 'person.dateOfBirth', label: '3. Date of birth' },
        { answer: 'person.email', label: '5. Email' },
        { answer: 'person.mobile', label: '5. Mobile' },
      ],
    },
    {
      kind: 'ticks',
      label: '2. That name is of your',
      answer: 'person.relativeRelation',
      options: [
        { label: 'Father', values: ['father'] },
        { label: 'Husband or spouse', values: ['husband', 'spouse'] },
      ],
    },
    { kind: 'ticks', label: '3. Gender', answer: 'person.gender', options: GENDER },
    { kind: 'ticks', label: '4. Marital state', answer: 'person.maritalStatus', options: MARITAL },
    {
      kind: 'ticks',
      label: '6. Earlier member of the fund?',
      answer: 'pf.previousMember',
      options: YES_NO,
    },
    {
      kind: 'ticks',
      label: '7. Earlier member of the pension scheme?',
      answer: 'pf.previousPensionMember',
      options: YES_NO,
    },
    {
      kind: 'fields',
      columns: 1,
      fields: [
        { answer: 'identity.uan', label: '8a. Universal account number', full: true },
        { answer: 'pf.previousAccount', label: '8b. Earlier account number', full: true },
        { answer: 'pf.dateOfLeaving', label: '8c. Left the earlier employer on' },
        { answer: 'pf.schemeCertificateNo', label: '8d. Scheme certificate number' },
        { answer: 'pf.country', label: '9b. Country of origin' },
        { answer: 'identity.passport', label: '9c. Passport', full: true },
        { answer: 'bank.account', label: '10a. Bank account', full: true },
        { answer: 'bank.ifsc', label: '10a. IFSC' },
        { answer: 'identity.aadhaar', label: '10b. Aadhaar', full: true },
        { answer: 'identity.pan', label: '10c. PAN', full: true },
      ],
    },
    {
      kind: 'ticks',
      label: '9a. International worker?',
      answer: 'pf.internationalWorker',
      options: YES_NO,
    },
    text(
      'These particulars are true. I allow my Aadhaar to be used to verify them and my earlier fund balance to be moved to this account.',
    ),
    heading('Declaration by the employer'),
    text(
      '{{person.fullName}} joined on {{job.joiningDate}} and has been given fund number {{own.fundNumber}}.',
    ),
    signatures(
      sign('joiner', 'joiner', 'Member', { lines: ['place', 'date'] }),
      sign('hr', 'hr', 'For the employer', { lines: ['name', 'designation', 'date'] }),
    ),
  ],
  { standsFor: 'pf_declaration' },
);

const fundNomination = form(
  'SUN-F07',
  'Provident fund and pension nomination (Form 2)',
  'By law, provident fund',
  [
    {
      kind: 'fields',
      columns: 1,
      fields: [
        { answer: 'person.fullName', label: 'Member' },
        { answer: 'person.parentOrSpouseName', label: "Father's or husband's name" },
        { answer: 'person.dateOfBirth', label: 'Born on' },
        { answer: 'identity.uan', label: 'Account number', full: true },
        { answer: 'job.joiningDate', label: 'Joined on' },
        { answer: 'address.permanent', label: 'Permanent address' },
      ],
    },
    heading('Part A: provident fund'),
    text('I name these people to receive my fund balance if I die.'),
    {
      kind: 'table',
      source: 'pfNominees',
      minRows: 2,
      columns: [
        { label: 'Nominee', field: 'name', width: 3 },
        { label: 'Relation', field: 'relation', width: 2 },
        { label: 'Born on', field: 'dateOfBirth', width: 2 },
        { label: 'Share (%)', field: 'share', width: 1 },
        { label: 'Guardian of a minor', field: 'guardian', width: 3 },
      ],
    },
    heading('Part B: family for the pension'),
    {
      kind: 'table',
      source: 'pensionFamily',
      minRows: 4,
      numbered: true,
      columns: [
        { label: 'Name', field: 'name', width: 4 },
        { label: 'Born on', field: 'dateOfBirth', width: 2 },
        { label: 'Relation', field: 'relation', width: 2 },
      ],
    },
    signatures(
      sign('joiner', 'joiner', 'Subscriber'),
      sign('hr', 'hr', 'Certificate of the employer'),
    ),
  ],
  { standsFor: 'pf_nomination' },
);

const esi = form(
  'SUN-F09',
  'State insurance particulars',
  'Pay within the ESI limit',
  [
    {
      kind: 'ticks',
      label: 'Cover',
      answer: 'job.esiApplies',
      options: [
        { label: 'Applies', values: ['yes'] },
        { label: 'Does not apply', values: ['no'] },
      ],
    },
    {
      kind: 'fields',
      columns: 1,
      fields: [
        { answer: 'person.fullName', label: 'Insured person' },
        { answer: 'identity.esic', label: 'Insurance number', full: true },
        { answer: 'person.parentOrSpouseName', label: "Father's or husband's name" },
        { answer: 'person.dateOfBirth', label: 'Born on' },
        { answer: 'job.joiningDate', label: 'Appointed on' },
        { answer: 'person.mobile', label: 'Mobile' },
        { answer: 'identity.aadhaar', label: 'Aadhaar', full: true },
        { answer: 'address.current', label: 'Present address' },
        { answer: 'address.permanent', label: 'Permanent address' },
        { answer: 'own.clinicSelf', label: 'Dispensary for you' },
        { answer: 'own.clinicFamily', label: 'Dispensary for your family' },
      ],
    },
    heading('Family'),
    {
      kind: 'table',
      source: 'esiFamily',
      minRows: 4,
      numbered: true,
      columns: [
        { label: 'Name', field: 'name', width: 3 },
        { label: 'Born on', field: 'dateOfBirth', width: 2 },
        { label: 'Relation', field: 'relation', width: 2 },
        { label: 'Lives with you', field: 'residing', width: 1 },
        { label: 'Town', field: 'residence', width: 2 },
      ],
    },
    signatures(sign('joiner', 'joiner', 'Insured person'), sign('hr', 'hr', 'Checked by HR')),
  ],
  { standsFor: 'esi_declaration', appliesWhen: [{ fact: 'esiApplies', op: 'eq', value: true }] },
);

const taxForm = form('SUN-F10', 'Your tax choice and declaration', 'By law, income tax', [
  who,
  { kind: 'fields', fields: [{ answer: 'identity.pan', label: 'PAN', full: true }] },
  {
    kind: 'ticks',
    label: 'Regime',
    answer: 'tax.regime',
    options: [
      { label: 'New', values: ['new'] },
      { label: 'Old', values: ['old'] },
    ],
  },
  heading('Earlier employer this year'),
  {
    kind: 'fields',
    columns: 1,
    fields: [
      { answer: 'tax.previousEmployer', label: 'Name' },
      { answer: 'own.previousTan', label: 'Tax account number' },
      { answer: 'tax.previousIncome', label: 'Pay earned', full: true },
      { answer: 'tax.previousTaxDeducted', label: 'Tax deducted', full: true },
    ],
  },
  heading('Rent and home loan'),
  {
    kind: 'fields',
    fields: [
      { answer: 'own.rentMonthly', label: 'Rent a month' },
      { answer: 'own.landlord', label: 'Landlord' },
      { answer: 'own.landlordTax', label: 'Landlord tax number' },
      { answer: 'own.loanInterest', label: 'Loan interest' },
    ],
  },
  heading('Investments and expenses'),
  {
    kind: 'table',
    source: 'taxHeads',
    columns: [
      { label: 'Section', width: 1 },
      { label: 'What counts', width: 4 },
      { label: 'Amount a year', field: 'amount', width: 2, full: true },
    ],
    rows: [
      {
        key: 'savings',
        cells: ['80C', 'Savings, insurance and tuition'],
        match: { field: 'head', values: ['savings'] },
      },
      {
        key: 'medical',
        cells: ['80D', 'Medical insurance'],
        match: { field: 'head', values: ['medical_insurance'] },
      },
      {
        key: 'education',
        cells: ['80E', 'Education loan interest'],
        match: { field: 'head', values: ['education_loan_interest'] },
      },
      {
        key: 'pension',
        cells: ['80CCD', 'National pension'],
        match: { field: 'head', values: ['pension_contribution'] },
      },
    ],
  },
  text(
    'I, {{person.fullName}}, say this is complete and correct, and will give proof before the year closes.',
  ),
  { kind: 'ticks', label: 'Noted in payroll', answer: 'own.taxNoted', options: YES_NO },
  signatures(
    sign('joiner', 'joiner', 'Declared by'),
    sign('finance', 'finance', 'Received by payroll'),
  ),
]);

const secrecy = form('SUN-F11', 'Keeping confidences and ownership of work', 'Everyone', [
  text(
    'Made on {{kit.today}} by {{person.fullName}}, living at {{address.current}}, in favour of {{job.entity}}.',
  ),
  text(
    '1. Confidential information means anything about the company, its projects, clients, designs, prices or people that is not public.',
  ),
  text(
    '2. I will use it only for my work and will not copy, photograph or pass it to anyone outside, during or after my employment.',
  ),
  text(
    '3. What I make in the course of my work belongs to the company, and I assign it to the company.',
  ),
  text(
    '4. I bring nothing confidential from an earlier employer, and will return everything of this company when I leave.',
  ),
  signatures(
    sign('joiner', 'joiner', 'Accepted by', { lines: ['name', 'code', 'date'] }),
    sign('witness', 'hr', 'Witnessed for the company', {
      lines: ['name', 'designation', 'place', 'date'],
    }),
  ),
]);

const policies = form('SUN-F12', 'Policies you have read', 'Everyone', [
  who,
  text('I have been given these, have read them and will follow them.'),
  {
    kind: 'table',
    numbered: true,
    columns: [
      { label: 'Policy', width: 3 },
      { label: 'What it covers', width: 5 },
      {
        label: 'Read and agreed',
        answer: 'own.policyRead',
        width: 2,
        options: [{ label: 'Yes', values: ['yes'] }],
      },
    ],
    rows: [
      { key: 'handbook', cells: ['Staff handbook', 'Hours, probation, conduct and leaving'] },
      { key: 'ethics', cells: ['Ethics and gifts', 'Honest dealing with vendors and clients'] },
      { key: 'respect', cells: ['Respect at work', 'Prevention of harassment and the committee'] },
      { key: 'safety', cells: ['Health and safety', 'Protective gear and reporting'] },
      { key: 'leave', cells: ['Leave and attendance', 'Entitlements and how days are recorded'] },
      { key: 'systems', cells: ['Using our systems', 'Passwords, devices and data'] },
    ],
  },
  {
    kind: 'ticks',
    label: 'Conduct briefing',
    answer: 'own.conductBriefing',
    options: [
      { label: 'Policy shared', values: ['shared'] },
      { label: 'Session booked', values: ['booked'] },
    ],
  },
  { kind: 'ticks', label: 'Anything to declare?', answer: 'own.conflict', options: YES_NO },
  signatures(sign('joiner', 'joiner', 'Acknowledged by'), sign('hr', 'hr', 'Briefed by')),
]);

const handover = form('SUN-F13', 'Equipment, access and protective gear', 'Everyone', [
  who,
  heading('Company equipment recorded to you'),
  {
    kind: 'table',
    source: 'assets',
    minRows: 3,
    numbered: true,
    columns: [
      { label: 'Kind', field: 'category', width: 2 },
      { label: 'Item', field: 'item', width: 3 },
      { label: 'Tag', field: 'serial', width: 2 },
      { label: 'Condition', field: 'condition', width: 1 },
      { label: 'Issued on', field: 'issuedOn', width: 2 },
    ],
  },
  heading('Protective gear'),
  {
    kind: 'table',
    columns: [
      { label: 'Gear', width: 3 },
      { label: 'Size', answer: 'own.gearSize', width: 1 },
      {
        label: 'Issued',
        answer: 'own.gearIssued',
        width: 1,
        options: [{ label: 'Yes', values: ['yes'] }],
      },
    ],
    rows: [
      { key: 'helmet', cells: ['Safety helmet'] },
      { key: 'vest', cells: ['Bright vest'] },
      { key: 'shoes', cells: ['Safety shoes'] },
      { key: 'gloves', cells: ['Goggles and gloves'] },
    ],
  },
  heading('Systems'),
  {
    kind: 'table',
    columns: [
      { label: 'System', width: 3 },
      { label: 'User name or access', answer: 'own.systemUser', width: 3 },
      { label: 'Set up by', answer: 'own.systemBy', width: 2 },
    ],
    rows: [
      { key: 'mail', cells: ['Email and office tools'] },
      { key: 'attendance', cells: ['Attendance portal'] },
      { key: 'drive', cells: ['Project drive and drawing tools'] },
    ],
  },
  text(
    'I will look after what I am given, share no password or pass, report any loss at once and return everything when I leave.',
  ),
  heading('At exit only'),
  {
    kind: 'ticks',
    label: 'All equipment returned',
    answer: 'exit.assetsReturned',
    options: YES_NO,
  },
  {
    kind: 'fields',
    fields: [
      { answer: 'exit.clearedBy', label: 'Cleared by' },
      { answer: 'exit.clearedOn', label: 'On' },
    ],
  },
  signatures(sign('joiner', 'joiner', 'Received by'), sign('it', 'it', 'Issued by')),
]);

const siteSafety = form(
  'SUN-F14',
  'Safety on site',
  'Site staff',
  [
    who,
    {
      kind: 'fields',
      fields: [
        { answer: 'person.bloodGroup', label: 'Blood group' },
        { answer: 'person.alternatePhone', label: 'Number in an emergency' },
      ],
    },
    text(
      'Our sites have high voltage, heavy loads, trenches and heat. Everyone on them keeps these rules.',
    ),
    {
      kind: 'table',
      numbered: true,
      columns: [
        { label: 'Rule', width: 2 },
        { label: 'What I will do', width: 6 },
        {
          label: 'Agreed',
          answer: 'own.safetyAgreed',
          width: 1,
          options: [{ label: 'Yes', values: ['yes'] }],
        },
      ],
      rows: [
        { key: 'gear', cells: ['Gear', 'Wear helmet, vest, shoes and gloves in every work area.'] },
        {
          key: 'power',
          cells: ['Live circuits', 'Never work on a live circuit without a permit and a lock-out.'],
        },
        {
          key: 'height',
          cells: ['Height', 'Use a harness above head height and keep clear of lifted loads.'],
        },
        {
          key: 'sober',
          cells: ['Fit for duty', 'Never come to work under the influence of drink or drugs.'],
        },
        {
          key: 'driving',
          cells: ['Driving', 'Keep to site speed limits and drive only with a licence.'],
        },
        {
          key: 'report',
          cells: ['Reporting', 'Report every injury, near miss and unsafe condition at once.'],
        },
      ],
    },
    text(
      'I am fit for my work, will go where the work needs me and will attend the induction before entering a live area.',
    ),
    { kind: 'ticks', label: 'Induction completed', answer: 'own.inductionDone', options: YES_NO },
    signatures(
      sign('joiner', 'joiner', 'My undertaking'),
      sign('safety', 'safety', 'Safety officer'),
      sign('hr', 'hr', 'HR or project head'),
    ),
  ],
  { appliesWhen: [{ fact: 'postingKind', op: 'eq', value: 'site' }] },
);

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

export const demoKitForms: FormDefinition[] = [
  documents,
  report,
  personalSheet,
  bankForm,
  background,
  fundDeclaration,
  fundNomination,
  gratuity,
  esi,
  taxForm,
  secrecy,
  policies,
  handover,
  siteSafety,
];

export const demoKitFile = (): KitFile =>
  structuredClone({ kit: demoKitDefinition, forms: demoKitForms });
