/*
 * A kit of the shape a real joining pack has, for tests only: a cover sheet and fourteen numbered
 * forms, block for block and field for field. Every code, title, place and sentence here is
 * invented. It exists to show that such a pack is configuration: nothing in the product knows it.
 */
import type { AnswerDef, Block, Column, FormDefinition, KitFile, SignatureSlot } from './kit/model';

type Filler = AnswerDef['by'];

const answers: AnswerDef[] = [];
const ask = (
  by: Filler,
  key: string,
  label: string,
  type: AnswerDef['type'] = 'text',
  extra: Partial<AnswerDef> = {},
) => answers.push({ key, label, type, by, ...extra });
const choice = (by: Filler, key: string, label: string, values: string[], perRow = false) =>
  ask(by, key, label, 'choice', {
    options: values.map((value) => ({ value, label: value })),
    ...(perRow ? { perRow } : {}),
  });
const row = { perRow: true };

// HR's own questions.
choice('hr', 'staffGroup', 'Staff group', ['field', 'engineer', 'agency']);
choice('hr', 'postingPlace', 'Posting', ['north', 'workshop', 'site']);
ask('hr', 'siteName', 'Name of the field site');
ask('hr', 'hrContact', 'HR partner');
ask('hr', 'verifierName', 'HR checker');
ask('hr', 'offerRef', 'Offer reference');
ask('hr', 'offerDate', 'Offer date', 'date');
ask('hr', 'siteCode', 'Project or site code');
choice('hr', 'engagement', 'Engagement', ['permanent', 'probation', 'fixed']);
choice('hr', 'probationPeriod', 'Probation period', ['three', 'six', 'none']);
choice('hr', 'mailStatus', 'Office mailbox', ['yes', 'progress']);
ask('hr', 'gateId', 'Gate reader number');
choice('hr', 'payrollStatus', 'Payroll and cover enrolment', ['done', 'pending']);
ask('hr', 'workplace', 'Desk or site camp');
ask('hr', 'inductionDate', 'Induction on', 'date');
ask('hr', 'taxYear', 'Tax year');
ask('hr', 'checkStartedOn', 'Screening started on', 'date');
choice('hr', 'checkResult', 'Screening result', ['clear', 'query']);
ask('hr', 'fundNumber', 'Fund member number');
ask('hr', 'kycUploaded', 'Identity records uploaded', 'yesno');
ask('hr', 'employerStateCode', 'Employer insurance code');
choice('hr', 'conductBriefing', 'Conduct briefing', ['shared', 'booked']);

// The joiner's own.
ask('joiner', 'religion', 'Religion');
ask('joiner', 'contactCity', 'Town of the contact', 'text', row);
ask('joiner', 'familyGender', 'Gender of the family member', 'text', row);
ask('joiner', 'lastPay', 'Last yearly pay there', 'money', row);
ask('joiner', 'bankMobile', 'Mobile the bank knows', 'phone');
choice('joiner', 'payAccountKind', 'Kind of account', ['savings', 'salary']);
ask('joiner', 'needsAccount', 'New salary account wanted', 'yesno');
ask('joiner', 'formerName', 'Earlier name');
ask('joiner', 'refPost', 'Post of the referee', 'text', row);
ask('joiner', 'pensionBefore', 'Earlier member of the pension scheme', 'yesno');
ask('joiner', 'hasNoFamily', 'Have you no family as the scheme means it?', 'yesno');
choice('joiner', 'dependentParents', 'Parents who depend on you', [
  'father',
  'mother',
  'both',
  'neither',
]);
ask('joiner', 'inLawsDependent', 'Do your partner’s parents depend on your partner?', 'yesno');
ask('joiner', 'nomineeAddress', 'Address of the nominee', 'text', row);
ask('joiner', 'familyAddress', 'Address of the family member', 'text', row);
ask('joiner', 'pensionNomineeName', 'Single pension nominee and address');
ask('joiner', 'pensionNomineeBorn', 'Pension nominee born on', 'date');
ask('joiner', 'pensionNomineeRelation', 'Pension nominee relationship');
ask('joiner', 'witnessName', 'Witness name', 'text', row);
ask('joiner', 'witnessAddress', 'Witness address', 'text', row);
ask('joiner', 'clinicSelf', 'Clinic for you');
ask('joiner', 'clinicFamily', 'Clinic for your family');
ask('joiner', 'insuranceNomineeName', 'Insurance nominee');
ask('joiner', 'insuranceNomineeRelation', 'Insurance nominee relationship');
ask('joiner', 'insuranceNomineeAddress', 'Insurance nominee address');
ask('joiner', 'previousTan', 'Earlier employer tax account');
ask('joiner', 'previousFrom', 'Earlier employment from', 'date');
ask('joiner', 'previousTo', 'Earlier employment to', 'date');
ask('joiner', 'previousDeductions', 'Levy and fund already taken', 'money');
choice('joiner', 'wageCertificate', 'Earlier tax certificate', ['attached', 'later']);
ask('joiner', 'rentMonthly', 'Rent a month', 'money');
choice('joiner', 'cityKind', 'Kind of city', ['metro', 'other']);
ask('joiner', 'landlord', 'Landlord');
ask('joiner', 'landlordTax', 'Landlord tax number');
ask('joiner', 'rentedAddress', 'Rented home', 'multiline');
ask('joiner', 'loanInterest', 'Home loan interest', 'money');
ask('joiner', 'lender', 'Lender');
ask('joiner', 'lenderTax', 'Lender tax number');
ask('joiner', 'travelClaim', 'Leave travel claim', 'money');
choice('joiner', 'propertyUse', 'Use of the property', ['self', 'let']);
ask('joiner', 'policyRead', 'Read and accepted', 'yesno', row);
ask('joiner', 'conflict', 'An outside interest or relative to declare?', 'yesno');
ask('joiner', 'gearSize', 'Size', 'text', row);
ask('joiner', 'safetyAgreed', 'Agreed', 'yesno', row);

// Finance, safety and IT.
ask('finance', 'chequeSeen', 'Cheque on file', 'yesno');
ask('finance', 'taxNoted', 'Regime noted in payroll', 'yesno');
ask('safety', 'gearBatch', 'Batch number', 'text', row);
choice('safety', 'gearState', 'Gear condition', ['new', 'na'], true);
ask('safety', 'gearIssued', 'Gear issued', 'yesno', row);
choice('safety', 'inductionState', 'Safety induction', ['done', 'booked']);
ask('it', 'issueDate', 'Issued on', 'date');
ask('it', 'officialMail', 'Office mail address');
ask('it', 'systemUser', 'User name or level', 'text', row);
ask('it', 'systemBy', 'Set up by', 'text', row);
choice('it', 'systemState', 'Access state', ['active', 'pending', 'na'], true);

// --------------------------------------------------------------------------------- block helpers

const heading = (text: string): Block => ({ kind: 'heading', text });
const text = (body: string, note = false): Block => ({
  kind: 'text',
  text: body,
  ...(note ? { note } : {}),
});
type Field = [answer: string, label: string, full?: 'full'];
/** Two to a row, as the paper has them; an address takes the whole row. */
const fields = (...rows: Field[]): Block => ({
  kind: 'fields',
  columns: 2,
  fields: rows.map(([answer, label, full]) => ({
    answer,
    label,
    ...(full ? { full: true } : {}),
    ...(/^address\.(current|permanent)$/.test(answer) ? { wide: true } : {}),
  })),
});
/** What the paper fills, at a setting its type and rows read well at. */
const PAPER = (pages = 1) => ({ pages, typeSize: 9, rowHeight: 5 });
type Option = [label: string, ...values: string[]];
const options = (rows: Option[]) => rows.map(([label, ...values]) => ({ label, values }));
const ticks = (label: string, answer: string, rows: Option[]): Block => ({
  kind: 'ticks',
  label,
  answer,
  options: options(rows),
});
const table = (
  columns: Column[],
  extra: Omit<Extract<Block, { kind: 'table' }>, 'kind' | 'columns'> = {},
): Block => ({ kind: 'table', columns, ...extra });
const col = (label: string, extra: Partial<Column> = {}): Column => ({ label, ...extra });
const of = (label: string, field: string) => col(label, { field });
const asked = (label: string, answer: string, rows?: Option[]) =>
  col(label, { answer: `own.${answer}`, ...(rows ? { options: options(rows) } : {}) });
/** Each column's share of the width, so that a row of tick boxes stays on one line. */
const shares = (widths: number[], columns: Column[]) =>
  columns.map((column, i) => ({ ...column, width: widths[i]! }));
const fixed = (...rows: [key: string, ...cells: string[]][]) =>
  rows.map(([key, ...cells]) => ({ key, cells }));
const sign = (
  id: string,
  party: SignatureSlot['party'],
  title: string,
  lines: SignatureSlot['lines'] = ['name', 'date'],
  extra: Partial<SignatureSlot> = {},
): SignatureSlot => ({ id, party, title, how: 'either', lines, ...extra });
const signatures = (...slots: SignatureSlot[]): Block => ({ kind: 'signatures', slots });
const YES_NO: Option[] = [
  ['Yes', 'yes'],
  ['No', 'no'],
];
const GENDER: Option[] = [
  ['Male', 'male'],
  ['Female', 'female'],
  ['Another', 'other', 'undisclosed'],
];
const MARITAL: Option[] = [
  ['Single', 'single'],
  ['Married', 'married'],
  ['Other', 'widowed', 'divorced', 'undisclosed'],
];
const HONORIFIC = '{{choose:person.gender|male=Mr|female=Ms|other=Mx}}';
const RELATION =
  '{{choose:person.relationWord|son=son|daughter=daughter|spouse=spouse|child=child}}';

const who = fields(
  ['person.fullName', 'Name of employee'],
  ['job.employeeCode', 'Staff number'],
  ['job.designation', 'Role'],
  ['job.department', 'Team'],
  ['job.joiningDate', 'First day'],
);

const form = (
  n: number,
  title: string,
  blocks: Block[],
  extra: Partial<FormDefinition> = {},
): FormDefinition => ({
  code: `TQ-${String(n).padStart(2, '0')}`,
  title,
  revision: '3',
  departmentLabel: 'PEOPLE DESK',
  applicability: 'Everyone',
  blocks,
  layout: PAPER(),
  ...extra,
});

// ----------------------------------------------------------------------------------------- forms

type Check = [key: string, description: string, requirement: string, document?: string];
const EXPERIENCED = [{ fact: 'firstJob' as const, op: 'eq' as const, value: false }];
const SITE = [{ fact: 'postingKind' as const, op: 'eq' as const, value: 'site' as const }];
const CHECKS: Check[] = [
  ['letters', 'Signed offer and appointment letters', 'Always'],
  ['pan', 'Tax card copy', 'Always', 'pan_card'],
  ['uid', 'National identity card copy', 'Always', 'aadhaar_card'],
  ['photoId', 'Second photo identity', 'Site staff or optional'],
  ['address', 'Proof of both addresses', 'Always', 'address_proof'],
  ['photos', 'Recent colour photographs', 'Always', 'photograph'],
  ['school', 'School and trade certificates', 'Always'],
  ['degree', 'Degree and marksheets', 'Always', 'highest_qualification'],
  ['skills', 'Trade or safety certificates', 'Engineers'],
  ['cheque', 'Cancelled cheque or passbook page', 'Always', 'bank_proof'],
  ['relieving', 'Release letter of the last employer', 'Experienced', 'relieving_letter'],
  ['resigned', 'Acceptance of resignation', 'Experienced'],
  ['slips', 'Three recent salary slips', 'Experienced', 'recent_payslips'],
  ['taxsheet', 'Earlier income and tax sheet', 'Joined mid-year', 'previous_income_statement'],
  ['fundcard', 'Fund passbook and insurance card', 'Experienced'],
  ['fitness', 'Fitness for work at height', 'Site staff', 'site_fitness'],
];

const documents = form(1, 'Papers handed in', [
  who,
  fields(['job.location', 'Place or project'], ['own.verifierName', 'Checked by']),
  {
    kind: 'checklist',
    headings: {
      description: 'Paper',
      requirement: 'Needed from',
      submitted: 'In',
      verified: 'Seen',
      remarks: 'Remarks and due date',
    },
    rows: CHECKS.map(([key, description, requirement, document]) => ({
      key,
      description,
      requirement,
      ...(document ? { document } : {}),
      ...(requirement === 'Experienced' ? { appliesWhen: EXPERIENCED } : {}),
      ...(requirement === 'Joined mid-year'
        ? {
            appliesWhen: [
              { fact: 'joinsMidYear' as const, op: 'eq' as const, value: true },
              ...EXPERIENCED,
            ],
          }
        : {}),
      ...(requirement === 'Site staff' ? { appliesWhen: SITE } : {}),
    })),
  },
  text('What I hand in is genuine. Whatever is still owed will follow within three weeks.'),
  signatures(
    sign('joiner', 'joiner', 'Handed in by'),
    sign('hr', 'hr', 'Checked for the company', ['name', 'code', 'date']),
  ),
]);

const report = form(2, 'Report for duty', [
  text('To the head of people, {{job.entity}}.'),
  text('Subject: reporting for the post of {{job.designation}}. Dear Sir or Madam,'),
  text(
    `Following your letter {{own.offerRef}} of {{own.offerDate}}, I, ${HONORIFIC} {{person.fullName}}, ${RELATION} of {{person.parentOrSpouseName}}, report on {{job.joiningDate}} at {{job.reportedTime}} hours.`,
  ),
  {
    kind: 'ticks',
    label: 'Reporting at',
    answer: 'own.postingPlace',
    options: options([
      ['North office', 'north'],
      ['Workshop unit', 'workshop'],
      ['Field site', 'site'],
    ]),
    other: { label: 'Site name', answer: 'own.siteName' },
  },
  text('I accept the terms of my appointment and will keep the company’s rules as they stand.'),
  heading('Posting particulars'),
  fields(
    ['person.fullName', 'Name in capitals'],
    ['job.joiningDate', 'Day of joining'],
    ['job.designation', 'Post'],
    ['job.department', 'Vertical'],
    ['job.reportedTime', 'Hour of reporting'],
    ['own.siteCode', 'Project code'],
    ['job.managerName', 'Reports to'],
  ),
  ticks('Kind of employment', 'own.engagement', [
    ['Permanent', 'permanent'],
    ['On probation', 'probation'],
    ['Fixed term', 'fixed'],
  ]),
  fields(
    ['person.email', 'Own email'],
    ['person.mobile', 'Mobile'],
    ['own.offerRef', 'Letter reference'],
  ),
  ticks('Probation', 'own.probationPeriod', [
    ['3 months', 'three'],
    ['6 months', 'six'],
    ['None', 'none'],
  ]),
  heading('For office use'),
  fields(['job.employeeCode', 'Number given']),
  ticks('Office mailbox made', 'own.mailStatus', [
    ['Made', 'yes'],
    ['Under way', 'progress'],
  ]),
  fields(['own.gateId', 'Reader number']),
  ticks('Payroll and cover', 'own.payrollStatus', [
    ['Completed', 'done'],
    ['Pending', 'pending'],
  ]),
  fields(['own.workplace', 'Seat or camp'], ['own.inductionDate', 'Induction date']),
  signatures(
    sign('joiner', 'joiner', 'Employee'),
    sign('manager', 'manager', 'Manager or project lead'),
    sign('hr', 'hr', 'Accepted for the company'),
  ),
]);

const personal = form(
  3,
  'Personal particulars',
  [
    { kind: 'photo', label: 'Photograph here' },
    text('Give name and birth date as your identity papers have them.', true),
    heading('1. Identity'),
    fields(
      ['person.fullName', 'Name as on identity card'],
      ['job.employeeCode', 'Number (office)'],
      ['person.fatherName', 'Father'],
      ['person.motherName', 'Mother'],
      ['person.spouseName', 'Spouse'],
      ['person.dateOfBirth', 'Born on'],
    ),
    ticks('Gender', 'person.gender', GENDER),
    ticks('Marital state', 'person.maritalStatus', MARITAL),
    fields(
      ['person.dateOfMarriage', 'Married on'],
      ['person.bloodGroup', 'Blood group'],
      ['person.nationality', 'Nationality'],
      ['identity.pan', 'Tax card number', 'full'],
      ['identity.aadhaar', 'Identity number', 'full'],
      ['identity.licence', 'Driving licence'],
      ['identity.licenceExpiry', 'Licence valid to'],
      ['identity.passport', 'Passport'],
      ['identity.passportExpiry', 'Passport valid to'],
      ['identity.uan', 'Fund account number', 'full'],
      ['identity.esic', 'State insurance number', 'full'],
      ['person.mobile', 'First mobile'],
      ['person.email', 'Own email'],
    ),
    heading('2. Homes'),
    fields(['address.current', 'Present home'], ['address.currentPincode', 'Present PIN']),
    ticks('Permanent home is the present one', 'address.sameAsCurrent', YES_NO),
    fields(['address.permanent', 'Permanent home'], ['address.permanentPincode', 'Permanent PIN']),
    heading('3. Emergency'),
    table(
      [
        of('Person', 'name'),
        of('Relation', 'relation'),
        of('Phone', 'phone'),
        asked('Town', 'contactCity'),
      ],
      { source: 'emergency', minRows: 2, numbered: true },
    ),
    heading('4. Family and dependants'),
    table(
      [
        of('Full name', 'name'),
        of('Relation', 'relation'),
        of('Born', 'dateOfBirth'),
        asked('Gender', 'familyGender'),
        of('Dependent', 'dependent'),
      ],
      { source: 'family', minRows: 4, numbered: true },
    ),
    heading('5. Qualifications'),
    table(
      [
        col('Level'),
        of('Course or trade', 'qualification'),
        of('Institution', 'institution'),
        of('Year', 'year'),
        of('Marks', 'result'),
      ],
      {
        source: 'education',
        rows: [
          ['school', 'Tenth standard', 'secondary'],
          ['senior', 'Twelfth or trade', 'higher_secondary'],
          ['degree', 'First degree', 'graduate'],
          ['higher', 'Higher degree', 'post_graduate'],
          ['other', 'Trade certificates', 'other'],
        ].map(([key, cell, level]) => ({
          key: key!,
          cells: [cell!],
          match: { field: 'level', values: [level!] },
        })),
      },
    ),
    heading('6. Earlier posts, latest first'),
    table(
      [
        of('Employer', 'employer'),
        of('Last post', 'designation'),
        of('From', 'from'),
        of('To', 'to'),
        asked('Yearly pay', 'lastPay'),
        of('Why left', 'reason'),
      ],
      { source: 'experience', minRows: 3 },
    ),
    heading('7. Health and record'),
    ticks('Allergy, long illness or giddiness', 'health.hasConditions', [
      ['None', 'no'],
      ['Some', 'yes'],
    ]),
    fields(['health.details', 'Which illness']),
    ticks('Past legal or disciplinary matter', 'legal.hasRecord', [
      ['None', 'no'],
      ['Some', 'yes'],
    ]),
    fields(['legal.details', 'Which matter']),
    text('These particulars are true and complete; a false one may end my employment.'),
    signatures(
      sign('joiner', 'joiner', 'Employee', ['name', 'place', 'date']),
      sign('hr', 'hr', 'Record checked and entered by'),
    ),
  ],
  { layout: PAPER(2) },
);

const bank = form(4, 'Salary account mandate', [
  text('Attach a cancelled cheque or passbook page showing name, account and branch code.', true),
  heading('1. Employee'),
  who,
  fields(['identity.pan', 'Tax card number', 'full'], ['own.bankMobile', 'Mobile the bank knows']),
  heading('2. Account'),
  fields(
    ['bank.holder', 'Holder as the bank writes it'],
    ['bank.name', 'Bank'],
    ['bank.branch', 'Branch and town'],
    ['bank.account', 'Account number', 'full'],
    ['bank.account', 'Account number once more', 'full'],
    ['bank.ifsc', 'Branch code'],
    ['bank.micr', 'Cheque code'],
  ),
  ticks('Account kind', 'own.payAccountKind', [
    ['Savings', 'savings'],
    ['Salary account', 'salary'],
  ]),
  ticks('Open a new one', 'own.needsAccount', YES_NO),
  heading('3. Mandate'),
  text('Pay, claims and final dues may be credited to the account above.'),
  text('1. The details are mine; a wrong figure is at my risk.'),
  text('2. Lawful deductions and recoveries may be taken before credit.'),
  text('3. I will give a fortnight’s notice of any change.'),
  ticks('Cheque attached', 'own.chequeSeen', YES_NO),
  signatures(
    sign('joiner', 'joiner', 'Mandate of'),
    sign('finance', 'finance', 'Checked by accounts', ['date']),
  ),
]);

const screening = form(5, 'Screening and data consent', [
  heading('1. About you'),
  fields(
    ['person.fullName', 'Full name'],
    ['own.formerName', 'Maiden or earlier name'],
    ['person.dateOfBirth', 'Born on'],
    ['person.parentOrSpouseName', 'Father or guardian'],
  ),
  ticks('Gender', 'person.gender', GENDER),
  fields(
    ['identity.aadhaar', 'Identity number'],
    ['identity.pan', 'Tax card number'],
    ['person.mobile', 'Mobile'],
    ['person.email', 'Email'],
    ['job.designation', 'Post offered'],
  ),
  heading('2. Referees (no relatives)'),
  table(
    [
      of('Referee', 'name'),
      asked('Their post', 'refPost'),
      of('Organisation', 'organisation'),
      of('Known as', 'relation'),
      of('Phone', 'phone'),
      of('Work email', 'email'),
    ],
    { source: 'references', minRows: 3, numbered: true },
  ),
  heading('3. Screening'),
  text('I allow the company and its agency to check the following about me:'),
  text('Studies and certificates; past posts, pay and reason for leaving.'),
  text('Identity papers and addresses; court and public records.'),
  text('Those who answer in good faith are free of claims from me.'),
  heading('4. Personal data'),
  text('I consent to my data being held and used for employment, payroll and safety only.'),
  ticks('', 'consent.data', [['I consent to the use of my data', 'yes']]),
  ticks('', 'consent.background', [['I consent to screening', 'yes']]),
  text('I may see and correct what is held, and may complain to the people desk.'),
  heading('For the screening desk'),
  fields(['own.checkStartedOn', 'Started on']),
  ticks('Outcome', 'own.checkResult', [
    ['Clear', 'clear'],
    ['Query', 'query'],
  ]),
  signatures(sign('joiner', 'joiner', 'Consent of'), sign('hr', 'hr', 'Screening desk')),
]);

const fund = form(
  6,
  'Provident fund declaration (Form 11)',
  [
    text('Every new member of a covered workplace completes this.', true),
    fields(['person.fullName', '1. Name of member']),
    ticks('2. The relative named is', 'person.relativeRelation', [
      ['Father', 'father'],
      ['Spouse', 'spouse', 'husband'],
    ]),
    fields(
      ['person.parentOrSpouseName', 'Name of that relative'],
      ['person.dateOfBirth', '3. Born on'],
    ),
    ticks('3. Gender', 'person.gender', [
      ['Male', 'male'],
      ['Female', 'female'],
      ['Transgender', 'other', 'undisclosed'],
    ]),
    ticks('4. Marital state', 'person.maritalStatus', [
      ['Married', 'married'],
      ['Unmarried', 'single'],
      ['Widowed', 'widowed'],
      ['Divorced', 'divorced'],
    ]),
    fields(['person.email', '5. Email'], ['person.mobile', '5. Mobile']),
    ticks('6. In the fund before', 'pf.previousMember', YES_NO),
    ticks('7. In the pension scheme before', 'own.pensionBefore', YES_NO),
    heading('8. Earlier employment'),
    fields(
      ['identity.uan', 'a) Universal number', 'full'],
      ['pf.previousAccount', 'b) Earlier account', 'full'],
      ['pf.dateOfLeaving', 'c) Left on'],
      ['pf.schemeCertificateNo', 'd) Certificate or order number'],
    ),
    heading('9. Worker from abroad'),
    ticks('a) From abroad', 'pf.internationalWorker', YES_NO),
    fields(
      ['pf.country', 'b) Country'],
      ['identity.passport', 'c) Passport'],
      ['identity.passportExpiry', 'c) Valid to'],
    ),
    heading('10. Records'),
    fields(
      ['bank.account', 'a) Bank account', 'full'],
      ['bank.ifsc', 'a) Branch code'],
      ['identity.aadhaar', 'b) Identity number', 'full'],
      ['identity.pan', 'c) Tax card number', 'full'],
    ),
    heading('Undertaking'),
    text('1. What I state is true. 2. My identity number may be verified.'),
    text('3. Move my earlier balance to this account. 4. I will report changes.'),
    heading('Declaration of the employer'),
    text(
      `A. ${HONORIFIC} {{person.fullName}} joined on {{job.joiningDate}} with number {{own.fundNumber}}.`,
    ),
    fields(['identity.uan', 'B. Universal number allotted', 'full']),
    ticks('C. Records verified on the portal', 'own.kycUploaded', YES_NO),
    signatures(
      sign('joiner', 'joiner', 'Member', ['place', 'date']),
      sign('hr', 'hr', 'Signatory and seal', ['name', 'designation', 'date']),
    ),
  ],
  { signing: 'paper', standsFor: 'pf_declaration' },
);

const nomination = form(
  7,
  'Fund and pension nomination (Form 2)',
  [
    fields(
      ['person.fullName', 'Member in capitals'],
      ['person.parentOrSpouseName', 'Father or husband'],
      ['person.dateOfBirth', 'Born on'],
    ),
    ticks('Gender', 'person.gender', [
      ['M', 'male'],
      ['F', 'female'],
    ]),
    ticks('Marital', 'person.maritalStatus', [
      ['Single', 'single'],
      ['Married', 'married'],
    ]),
    fields(
      ['identity.uan', 'Account number', 'full'],
      ['job.joiningDate', 'Joined on'],
      ['address.permanent', 'Permanent home'],
    ),
    heading('Part A: fund'),
    text(
      'I name the persons below to receive my balance on my death, replacing any earlier naming.',
    ),
    table(
      [
        of('Nominee', 'name'),
        asked('Address', 'nomineeAddress'),
        of('Relation', 'relation'),
        of('Born', 'dateOfBirth'),
        of('Age', 'age'),
        of('Share %', 'share'),
        of('Guardian', 'guardian'),
        of('Guardian address', 'guardianAddress'),
      ],
      { source: 'pfNominees', minRows: 2 },
    ),
    {
      kind: 'strike',
      lines: [
        {
          text: 'I have no family as the scheme means it; if I gain one this naming lapses.',
          answer: 'own.hasNoFamily',
          keepWhen: ['yes'],
        },
        {
          text: 'My {{choose:own.dependentParents|father=father|mother=mother|both=parents}} depends on me.',
          answer: 'own.dependentParents',
          keepWhen: ['father', 'mother', 'both'],
        },
      ],
    },
    heading('Part B: family for pension'),
    table(
      [
        of('Member of family', 'name'),
        asked('Address', 'familyAddress'),
        of('Born', 'dateOfBirth'),
        of('Relation', 'relation'),
      ],
      { source: 'pensionFamily', minRows: 4, numbered: true },
    ),
    heading('Single pension nominee (only with no family)'),
    fields(
      ['own.pensionNomineeName', 'Name and address'],
      ['own.pensionNomineeBorn', 'Born on'],
      ['own.pensionNomineeRelation', 'Relation'],
    ),
    signatures(
      sign('joiner', 'joiner', 'Subscriber'),
      sign('hr', 'hr', 'Employer certificate', ['date'], {
        statement: 'This declaration was signed before me.',
      }),
    ),
  ],
  { signing: 'paper', standsFor: 'pf_nomination' },
);

const gratuity = form(
  8,
  'Gratuity nomination (Form F)',
  [
    text('To {{job.entity}}.'),
    text(
      `1. I, ${HONORIFIC} {{person.fullName}}, name the persons below for my gratuity, in the shares shown.`,
    ),
    text('2. Each person named belongs to my family as the gratuity law means it.'),
    {
      kind: 'strike',
      lines: [
        {
          text: '3. I have no family as that law means it.',
          answer: 'own.hasNoFamily',
          keepWhen: ['yes'],
        },
        {
          text: '4a. My {{choose:own.dependentParents|neither=parents|mother=father|father=mother}} does not depend on me.',
          answer: 'own.dependentParents',
          keepWhen: ['father', 'mother', 'neither'],
        },
        {
          text: '4b. My husband’s parents do not depend on my husband.',
          answer: 'own.inLawsDependent',
          keepWhen: ['no'],
        },
        { text: '5. This naming replaces any earlier one.' },
      ],
    },
    heading('Nominees'),
    table(
      [
        of('Name', 'name'),
        asked('Full address', 'nomineeAddress'),
        of('Relation', 'relation'),
        of('Age', 'age'),
        of('Share %', 'share'),
      ],
      { source: 'gratuityNominees', minRows: 3, numbered: true },
    ),
    heading('Statement of the employee'),
    fields(['person.fullName', '1. Name in full']),
    ticks('2. Gender', 'person.gender', GENDER),
    fields(['own.religion', '3. Religion']),
    ticks('4. Marital state', 'person.maritalStatus', [
      ['Unmarried', 'single'],
      ['Married', 'married'],
      ['Widowed', 'widowed'],
    ]),
    fields(
      ['job.department', '5. Department or site'],
      ['job.designation', '6. Post held'],
      ['job.employeeCode', '6. Number'],
      ['job.joiningDate', '7. Appointed on'],
      ['address.permanentCity', '8. Home town'],
      ['address.permanent', '9. Permanent address'],
    ),
    heading('Witnesses'),
    table([col('Witness'), asked('Name', 'witnessName'), asked('Address', 'witnessAddress')], {
      rows: fixed(['first', 'First'], ['second', 'Second']),
    }),
    signatures(
      sign('witnessOne', 'witness', 'Witness one', ['date']),
      sign('witnessTwo', 'witness', 'Witness two', ['date']),
    ),
    signatures(
      sign('joiner', 'joiner', 'Signature or thumb mark', ['place', 'date']),
      sign('hr', 'hr', 'Employer: verified and recorded', ['date'], {
        statement: 'A copy was handed to the employee.',
      }),
    ),
  ],
  { signing: 'paper', standsFor: 'gratuity_nomination' },
);

const insurance = form(
  9,
  'State insurance particulars',
  [
    text('Only for pay within the insurance ceiling.', true),
    ticks('Cover', 'job.esiApplies', [
      ['Applies', 'yes'],
      ['Does not apply', 'no'],
    ]),
    heading('1. Insured person'),
    fields(
      ['person.fullName', 'Name'],
      ['identity.esic', 'Insurance number', 'full'],
      ['person.parentOrSpouseName', 'Father or husband'],
      ['person.dateOfBirth', 'Born on'],
    ),
    ticks('Gender', 'person.gender', GENDER),
    ticks('Marital', 'person.maritalStatus', MARITAL),
    fields(
      ['job.joiningDate', 'Appointed on'],
      ['person.mobile', 'Mobile'],
      ['identity.aadhaar', 'Identity number', 'full'],
      ['address.current', 'Present home'],
      ['address.permanent', 'Permanent home'],
      ['own.clinicSelf', 'Clinic for self'],
      ['own.clinicFamily', 'Clinic for family'],
    ),
    heading('2. Nominee'),
    fields(
      ['own.insuranceNomineeName', 'Nominee name'],
      ['own.insuranceNomineeRelation', 'Nominee relation'],
      ['own.insuranceNomineeAddress', 'Nominee address'],
    ),
    heading('3. Family for medical benefit'),
    table(
      [
        of('Member', 'name'),
        of('Born', 'dateOfBirth'),
        of('Age', 'age'),
        of('Relation', 'relation'),
        of('Lives with you', 'residing'),
        of('Town', 'residence'),
      ],
      { source: 'esiFamily', minRows: 4, numbered: true },
    ),
    fields(['own.employerStateCode', 'Employer’s insurance code']),
    signatures(
      sign('joiner', 'joiner', 'Insured person'),
      sign('hr', 'hr', 'Authorised for the employer'),
    ),
  ],
  {
    signing: 'paper',
    standsFor: 'esi_declaration',
    applicability: 'Pay within the ceiling',
    appliesWhen: [{ fact: 'esiApplies', op: 'eq', value: true }],
  },
);

const head = (key: string, ...cells: string[]) => ({
  key: key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()),
  cells,
  match: { field: 'key', values: [key] },
});

const tax = form(10, 'Tax choice and declaration', [
  who,
  fields(
    ['identity.pan', 'Tax card number', 'full'],
    ['own.taxYear', 'Tax year'],
    ['person.email', 'Own email'],
  ),
  heading('1. Regime'),
  ticks('Chosen', 'tax.regime', [
    ['New regime', 'new'],
    ['Old regime', 'old'],
  ]),
  text('Only the old regime uses sections 3 to 5.'),
  heading('2. Earlier employer this year'),
  fields(
    ['tax.previousEmployer', 'Employer'],
    ['own.previousTan', 'Their tax account'],
    ['own.previousFrom', 'From'],
    ['own.previousTo', 'To'],
    ['tax.previousIncome', 'Pay taxed', 'full'],
    ['tax.previousTaxDeducted', 'Tax taken', 'full'],
    ['own.previousDeductions', 'Levy and fund taken'],
  ),
  ticks('Certificate', 'own.wageCertificate', [
    ['Attached', 'attached'],
    ['Will follow', 'later'],
  ]),
  heading('3. Rent'),
  fields(['own.rentMonthly', 'Monthly rent']),
  ticks('City', 'own.cityKind', [
    ['Metro', 'metro'],
    ['Elsewhere', 'other'],
  ]),
  fields(
    ['own.landlord', 'Landlord'],
    ['own.landlordTax', 'Landlord tax number'],
    ['own.rentedAddress', 'Home rented'],
  ),
  heading('4. Home loan and travel'),
  fields(
    ['own.loanInterest', 'Interest payable'],
    ['own.lender', 'Lender'],
    ['own.lenderTax', 'Lender tax number'],
    ['own.travelClaim', 'Travel claim'],
  ),
  ticks('Property', 'own.propertyUse', [
    ['Lived in', 'self'],
    ['Let', 'let'],
  ]),
  heading('5. Deductions'),
  table(
    [
      col('Section'),
      col('What counts'),
      col('Ceiling'),
      col('Amount a year', { field: 'amount', full: true }),
    ],
    {
      source: 'taxHeads',
      rows: [
        head('savings', '80C', 'Savings and tuition', '1.5 lakh'),
        head('pension_contribution', '80CCD', 'Pension account', '50 thousand'),
        head('medical_insurance', '80D', 'Health cover', 'By age'),
        head('education_loan_interest', '80E', 'Study loan interest', 'Actual'),
        head('donations', '80G', 'Gifts and others', 'As the law says'),
      ],
    },
  ),
  text(
    `I, {{person.fullName}}, ${RELATION} of {{person.parentOrSpouseName}}, certify this, and will prove it in time.`,
  ),
  ticks('Noted in payroll', 'own.taxNoted', YES_NO),
  signatures(
    sign('joiner', 'joiner', 'Declared by', ['place', 'date']),
    sign('finance', 'finance', 'Received by accounts', ['date']),
  ),
]);

const secrecy = form(11, 'Confidence and ownership undertaking', [
  text('Made on {{kit.today}} by {{person.fullName}}, of {{address.current}}, for {{job.entity}}.'),
  text(
    '1. Meaning: anything of the company’s work, clients, designs, prices or people not made public.',
  ),
  text(
    '2. Use: for my duties only; nothing copied, pictured or passed to an outsider or a private account.',
  ),
  text('3. Ownership: what I make at work is the company’s, and I assign it.'),
  text('4. Others’ secrets: I bring none from an earlier employer.'),
  text('5. Return: on leaving I hand back every file, device and card, and wipe copies.'),
  text('6. These duties outlast my employment; the courts of the head office decide disputes.'),
  signatures(
    sign('joiner', 'joiner', 'Accepted by', ['name', 'code', 'date']),
    sign('witness', 'witness', 'Witness', ['name', 'designation', 'place', 'date']),
  ),
]);

const POLICIES: [string, string, string][] = [
  ['handbook', 'Staff handbook', 'Hours, probation, conduct and leaving'],
  ['ethics', 'Ethics and gifts', 'Honest dealing and no bribes'],
  ['respect', 'Respect at work', 'Harassment and the committee'],
  ['safety', 'Health and safety', 'Gear, site rules and reporting'],
  ['leave', 'Leave and attendance', 'Entitlements, records and rotation'],
  ['systems', 'Use of systems', 'Passwords, devices and data'],
  ['interest', 'Conflicts and second jobs', 'No rival work or hidden vendor ties'],
  ['travel', 'Travel and expenses', 'Limits, advances and papers'],
];

const policies = form(12, 'Policies read', [
  who,
  text('I have had these, read them and will follow them and their later changes.'),
  table([col('Policy'), col('Covers'), asked('Agreed', 'policyRead', [['Yes', 'yes']])], {
    numbered: true,
    rows: fixed(...POLICIES),
  }),
  heading('Induction and interests'),
  ticks('Conduct briefing', 'own.conductBriefing', [
    ['Policy shared', 'shared'],
    ['Session booked', 'booked'],
  ]),
  ticks('Outside interest or relative here', 'own.conflict', [
    ['Nothing to declare', 'no'],
    ['Yes, written note attached', 'yes'],
  ]),
  text('A breach of these may end my employment.'),
  signatures(sign('joiner', 'joiner', 'Acknowledged by'), sign('hr', 'hr', 'Briefed by')),
]);

const HARDWARE: [string, string, string][] = [
  ['computer', 'Computer and charger', 'Computer'],
  ['extras', 'Bag and accessories', 'Accessory'],
  ['phone', 'Phone and number card', 'Phone'],
  ['card', 'Staff card and cord', 'Staff card'],
  ['pass', 'Office or site pass', 'Gate pass'],
];
const CATEGORIES = HARDWARE.map((h) => h[2]);

const handover = form(13, 'Equipment, access and gear', [
  // The six the paper asks at the top, no more.
  fields(
    ['person.fullName', 'Name of employee'],
    ['job.employeeCode', 'Staff number'],
    ['job.department', 'Team'],
    ['own.issueDate', 'Issued on'],
    ['own.officialMail', 'Office mail'],
    ['job.managerName', 'Reports to'],
  ),
  heading('1. Hardware and cards'),
  table(
    shares(
      [4, 4, 4, 4, 2],
      [
        col('Kind'),
        of('Make and model', 'item'),
        of('Serial or tag', 'serial'),
        col('Condition', {
          field: 'condition',
          options: options([
            ['New', 'new'],
            ['Good', 'good'],
          ]),
        }),
        col('Issued', { field: 'category', options: options([['Yes', ...CATEGORIES]]) }),
      ],
    ),
    {
      source: 'assets',
      rows: HARDWARE.map(([key, cell, category]) => ({
        key,
        cells: [cell],
        match: { field: 'category', values: [category] },
      })),
    },
  ),
  heading('2. Protective gear'),
  table(
    shares(
      [4, 3, 3, 5, 2],
      [
        col('Item'),
        asked('Size', 'gearSize'),
        asked('Batch', 'gearBatch'),
        asked('Condition', 'gearState', [
          ['New', 'new'],
          ['Not needed', 'na'],
        ]),
        asked('Issued', 'gearIssued', [['Yes', 'yes']]),
      ],
    ),
    {
      rows: fixed(
        ['helmet', 'Hard hat'],
        ['vest', 'Bright vest'],
        ['shoes', 'Insulated shoes'],
        ['gloves', 'Goggles and gloves'],
        ['other', 'Meter, harness or tablet'],
      ),
    },
  ),
  heading('3. Systems'),
  table(
    shares(
      [5, 4, 3, 7],
      [
        col('System'),
        asked('User or level', 'systemUser'),
        asked('Set up by', 'systemBy'),
        asked('State', 'systemState', [
          ['Active', 'active'],
          ['Pending', 'pending'],
          ['Not needed', 'na'],
        ]),
      ],
    ),
    {
      rows: fixed(
        ['mail', 'Mail and office suite'],
        ['attendance', 'Attendance portal'],
        ['drive', 'Project drive and drawing tools'],
        ['plant', 'Plant and purchase portals'],
      ),
    },
  ),
  heading('4. Custody'),
  text('1. I have received the above in good order and will look after it.'),
  text('2. No unapproved software, no shared password or pass.'),
  text('3. Loss or damage is reported at once.'),
  text('4. All returns on leaving, else its worth may be taken from my dues.'),
  signatures(sign('joiner', 'joiner', 'Received by'), sign('it', 'it', 'Issued by')),
  heading('Return clearance (at exit)'),
  ticks('Everything returned', 'exit.assetsReturned', YES_NO),
  fields(['exit.clearedBy', 'Cleared by'], ['exit.clearedOn', 'Cleared on']),
  signatures(sign('itReturn', 'it', 'Stores sign on return', ['name', 'date'], { atExit: true })),
]);

const RULES: [string, string, string][] = [
  ['gear', 'Protective gear', 'I wear hat, vest, shoes and task gloves in every work area.'],
  ['live', 'Live circuits', 'I never touch a live circuit without permit and lock.'],
  ['height', 'Height and lifting', 'I use a harness aloft and keep clear of loads.'],
  ['sober', 'Fit for duty', 'I never report under drink or drugs, and smoke only where allowed.'],
  ['road', 'Driving', 'I keep site speed limits and drive only with a licence.'],
  ['report', 'Reporting', 'I report injury, near miss and heat strain at once.'],
];

const safety = form(14, 'Site safety undertaking', [
  who,
  fields(['own.siteName', 'Project or unit'], ['person.bloodGroup', 'Blood group']),
  table([of('Emergency contact', 'name'), of('Emergency mobile', 'phone')], {
    source: 'emergency',
    minRows: 1,
  }),
  text('Our work has high voltage, heavy loads, trenches and heat; nobody is to be hurt.'),
  heading('1. Safety rules'),
  table([col('Pillar'), col('My commitment'), asked('Agreed', 'safetyAgreed', [['Yes', 'yes']])], {
    numbered: true,
    rows: fixed(...RULES),
  }),
  heading('2. Fitness and movement'),
  text('1. I am fit for my duties and have disclosed any fit, giddiness or heart trouble.'),
  text('2. I may be visiting, deputed or moved between office, workshop and sites.'),
  text('3. I attend the safety induction before entering a live area.'),
  ticks('Induction', 'own.inductionState', [
    ['Completed', 'done'],
    ['Booked', 'booked'],
  ]),
  signatures(
    sign('joiner', 'joiner', 'Undertaking of'),
    sign('safety', 'safety', 'Safety officer'),
    sign('hr', 'hr', 'People desk or project head'),
  ),
]);

export const fullShapeForms: FormDefinition[] = [
  documents,
  report,
  personal,
  bank,
  screening,
  fund,
  nomination,
  gratuity,
  insurance,
  tax,
  secrecy,
  policies,
  handover,
  safety,
];

export const fullShapeKit = (): KitFile =>
  structuredClone({
    kit: {
      strapline: 'Invented test company, field engineering',
      addresses: ['North office, 1 Sample Road, Pune', 'Workshop unit, Plot 2 Sample Estate, Pune'],
      contactLine: 'people@example.test',
      footer: 'Confidential: people desk. Invented test kit.',
      cover: {
        title: 'Joining pack',
        subtitle: 'New starter sheet, completed by the people desk',
        layout: PAPER(),
        blocks: [
          text('Complete every form that applies. Attach copies and bring the originals.', true),
          fields(
            ['person.fullName', 'Employee name'],
            ['job.employeeCode', 'Number'],
            ['job.designation', 'Post'],
            ['job.department', 'Function'],
            ['job.joiningDate', 'Joining on'],
            ['job.managerName', 'Manager'],
            ['own.hrContact', 'People desk partner'],
          ),
          ticks('Staff group', 'own.staffGroup', [
            ['Field staff', 'field'],
            ['Site engineer', 'engineer'],
            ['Agency', 'agency'],
          ]),
          {
            kind: 'ticks',
            label: 'Posted to',
            answer: 'own.postingPlace',
            options: options([
              ['North office', 'north'],
              ['Workshop unit', 'workshop'],
              ['Field site', 'site'],
            ]),
            other: { label: 'Site', answer: 'own.siteName' },
          },
          heading('Forms enclosed'),
          {
            kind: 'index',
            headings: { code: 'Code', title: 'Form', applicability: 'Applies to', status: 'Done' },
          },
        ],
      },
      answers,
    },
    forms: fullShapeForms,
  });
