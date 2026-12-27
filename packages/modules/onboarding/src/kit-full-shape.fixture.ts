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
ask('joiner', 'previousTan', 'Earlier employer tax account', 'text', { secret: 'pan' });
ask('joiner', 'previousFrom', 'Earlier employment from', 'date');
ask('joiner', 'previousTo', 'Earlier employment to', 'date');
ask('joiner', 'previousDeductions', 'Levy and fund already taken', 'money');
choice('joiner', 'wageCertificate', 'Earlier tax certificate', ['attached', 'later']);
ask('joiner', 'rentMonthly', 'Rent a month', 'money');
choice('joiner', 'cityKind', 'Kind of city', ['metro', 'other']);
ask('joiner', 'landlord', 'Landlord');
ask('joiner', 'landlordTax', 'Landlord tax number', 'text', { secret: 'pan' });
ask('joiner', 'rentedAddress', 'Rented home', 'multiline');
ask('joiner', 'loanInterest', 'Home loan interest', 'money');
ask('joiner', 'lender', 'Lender');
ask('joiner', 'lenderTax', 'Lender tax number', 'text', { secret: 'pan' });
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
const PAPER = (pages = 1, typeSize = 9, rowHeight = 5) => ({ pages, typeSize, rowHeight });
/**
 * The forms whose wording needs a tighter setting to stay on the paper's one page: for each, the
 * roomiest setting tried at which it does (7.5 pt and 4.5 mm are the floors).
 */
const TIGHT: Record<number, [typeSize: number, rowHeight: number]> = {
  6: [7.5, 4.5],
  8: [8.5, 5],
  10: [7.5, 4.5],
  13: [8, 4.8],
  14: [7.5, 4.5],
};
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
const who = fields(
  ['person.fullName', 'Name of employee'],
  ['job.employeeCode', 'Staff number'],
  ['job.designation', 'Role'],
  ['job.department', 'Team'],
  ['job.joiningDate', 'First day'],
);

/** Each form's second title line, as long as the paper's. */
const SUBTITLES = [
  'Record of papers on and before day one',
  'Confirming that work has begun here',
  'The company’s main record of each person',
  'For pay, site money and claims repaid',
  'Consent to checks and to holding your data',
  'Declaration under the provident fund and pension schemes, for a new member',
  'Nomination of those who receive the balance',
  'Nomination under the gratuity law, in the form the rules set out',
  'Only where monthly pay is within the ceiling the law sets',
  'Tax to be deducted and provisional savings',
  'Secrets, project records and ownership of what’s made',
  'Handbook and policies every starter signs',
  'Log of equipment, digital access and protective gear given out',
  'Declaration on safety, health and being posted',
];

const form = (
  n: number,
  title: string,
  blocks: Block[],
  extra: Partial<FormDefinition> = {},
): FormDefinition => ({
  code: `TQ-${String(n).padStart(2, '0')}`,
  title,
  subtitle: SUBTITLES[n - 1]!,
  revision: '3',
  departmentLabel: 'PEOPLE DESK',
  applicability: 'Everyone',
  blocks,
  layout: PAPER(1, ...(TIGHT[n] ?? [])),
  ...extra,
});

// ----------------------------------------------------------------------------------------- forms

type Check = [key: string, description: string, requirement: string, document?: string];
const EXPERIENCED = [{ fact: 'firstJob' as const, op: 'eq' as const, value: false }];
const SITE = [{ fact: 'postingKind' as const, op: 'eq' as const, value: 'site' as const }];
const CHECKS: Check[] = [
  ['letters', 'Signed offer and appointment letters, both copies', 'Always'],
  ['pan', 'Tax card copy, signed, needed for payroll deductions', 'Always', 'pan_card'],
  ['uid', 'National identity card copy, signed, for the fund', 'Always', 'aadhaar_card'],
  ['photoId', 'Second photo identity, such as a driving licence', 'Site staff or optional'],
  ['address', 'Proof of both addresses, such as a bill', 'Always', 'address_proof'],
  ['photos', 'Recent colour photographs, four copies, plain background', 'Always', 'photograph'],
  ['school', 'School and trade certificates with all mark sheets', 'Always'],
  ['degree', 'Degree and marksheets for each study year', 'Always', 'highest_qualification'],
  ['skills', 'Trade or safety certificates, if you hold', 'Engineers'],
  ['cheque', 'Cancelled cheque or passbook page showing your name', 'Always', 'bank_proof'],
  ['relieving', 'Release letter of the last employer, signed', 'Experienced', 'relieving_letter'],
  ['resigned', 'Acceptance of resignation if the release is pending', 'Experienced'],
  [
    'slips',
    'Three recent salary slips and the last appointment letter',
    'Experienced',
    'recent_payslips',
  ],
  [
    'taxsheet',
    'Earlier income and tax sheet from the previous employer, signed',
    'Joined mid-year',
    'previous_income_statement',
  ],
  ['fundcard', 'Fund passbook and insurance card from earlier employment, if any', 'Experienced'],
  ['fitness', 'Fitness for work at height, certified by a doctor', 'Site staff', 'site_fitness'],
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
  text(
    'I say that every paper I have handed to the company is genuine and is my own. Anything still listed as pending above I will bring within three weeks of joining, and I know that any false paper may end my appointment.',
  ),
  signatures(
    sign('joiner', 'joiner', 'Handed in by'),
    sign('hr', 'hr', 'Checked for the company', ['name', 'code', 'date']),
  ),
]);

const report = form(2, 'Report for duty', [
  text(
    'To the head of people, {{job.entity}}, at the North office, 1 Sample Road, Sample Nagar, Pune – 411001, India, by the tank.',
  ),
  text('Subject: reporting for the post of {{job.designation}}. Dear Sir or Madam,'),
  text(
    'Following your letter {{own.offerRef}} of {{own.offerDate}}, I, {{choose:person.gender|male=Mr|female=Ms|other=Mx}} {{person.fullName}}, {{choose:person.relationWord|son=son|daughter=daughter|spouse=spouse|child=child}} of {{person.parentOrSpouseName}}, report on {{job.joiningDate}} at {{job.reportedTime}} hours today for duty at {{job.entity}} and ask to be taken on.',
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
  text(
    'I accept every term of my appointment letter and will keep the company’s rules as they stand, together with its conduct code and its health and safety standards, as these may change from time to time. Please take this report on record, and enter me for my induction, the attendance record and the monthly salary run from today.',
  ),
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
    text(
      'Give every detail of yourself, your family, your study and your earlier work in full. Your name and birth date must match your identity papers. Blood group and two emergency contacts are needed for cover and site safety.',
      true,
    ),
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
    { ...heading('5. Qualifications'), newPage: true },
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
        { ...asked('Yearly pay', 'lastPay'), full: true },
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
    text(
      'I declare that these particulars are true and complete, so far as I know and believe them. I understand that if any fact is found to be wrong, hidden or left out, the company may end my employment at once and without any notice.',
    ),
    signatures(
      sign('joiner', 'joiner', 'Employee', ['name', 'place', 'date']),
      sign('hr', 'hr', 'Record checked and entered by'),
    ),
  ],
  { layout: PAPER(2) },
);

const bank = form(4, 'Salary account mandate', [
  text(
    'Attach a cancelled cheque or passbook page showing name, account and branch code, or a bank statement signed by the bank that shows the same. Pay, site money and travel claims are credited only to an account held in your own name, and never to anyone else’s account at all.',
    true,
  ),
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
  text(
    'I allow the company to send my net pay, travel and site claims, advances settled, bonus and the whole of my final dues straight into the account written above, which is mine.',
  ),
  text(
    '1. The details are mine and are right. The company need not answer for any pay that is late or goes astray because a figure I gave, or a code I copied, is wrong in any way.',
  ),
  text(
    '2. Lawful deductions for tax, fund, insurance and local levies may be taken before credit, as may just recoveries of salary advanced, site money not accounted for, short notice, or equipment and gear not handed back, as policy and law allow me to be charged.',
  ),
  text(
    '3. I will give payroll a written fortnight’s notice of any change to this account, before the monthly cut-off, so that no credit goes astray for me.',
  ),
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
  text(
    'Of my own free will I allow the company, and the screening agency it chooses, to make a full check of what I have told it, including the following:',
  ),
  text('Studies and certificates, including degrees and trade papers, with their issuers.'),
  text('Past posts, how long I held each, my pay, conduct and why I left, with referees.'),
  text('Identity papers and addresses, both the present one and the permanent one.'),
  text(
    'Court, police and regulatory records, and public lists of barred persons, as far as the work and sites require.',
  ),
  text(
    'Nobody who gives facts about me in good faith, whether the company, its agency, an old employer, a college or a referee, will face any claim from me for having done so.',
  ),
  heading('4. Personal data'),
  text(
    'Under the data protection law in force I give my clear and informed consent, freely and for the stated purposes only, to the company collecting, keeping, using and passing on my personal details, including the sensitive ones such as identity papers, bank particulars, health and insurance records, attendance by fingerprint and the results of screening, for running my employment, paying me, making filings the law asks, arranging group cover and my safety at work, issuing passes to client sites, keeping its systems safe and also answering audits.',
  ),
  ticks('', 'consent.data', [['I consent to the use of my data as set out above', 'yes']]),
  ticks('', 'consent.background', [['I consent to screening, too', 'yes']]),
  text(
    'I know that I may ask to see what is held about me, have mistakes put right, and take any complaint about it to the people desk.',
  ),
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
    text(
      'Every new member of a covered workplace completes this. Check that your name, birth date and identity numbers agree with the fund’s records.',
      true,
    ),
    fields(['person.fullName', '1. Name of member, as on identity card']),
    ticks('2. Relative named', 'person.relativeRelation', [
      ['Father', 'father'],
      ['Spouse', 'spouse', 'husband'],
    ]),
    fields(['person.parentOrSpouseName', 'Their name'], ['person.dateOfBirth', '3. Born on, date']),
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
    fields(['person.email', '5. Email address'], ['person.mobile', '5. Mobile number, India']),
    ticks(
      '6. Were you earlier a member of the provident fund scheme?',
      'pf.previousMember',
      YES_NO,
    ),
    ticks('7. Were you earlier a member of the pension scheme?', 'own.pensionBefore', YES_NO),
    heading('8. Details of earlier employment, where item 6 or 7 is yes'),
    fields(
      ['identity.uan', 'a) Universal account number, UAN', 'full'],
      ['pf.previousAccount', 'b) Earlier fund account number', 'full'],
      ['pf.dateOfLeaving', 'c) Date of leaving the earlier employer, day'],
      [
        'pf.schemeCertificateNo',
        'd) Scheme certificate or pension payment order number, if one issued',
      ],
    ),
    heading('9. International worker details'),
    ticks('a) Do you come from abroad?', 'pf.internationalWorker', YES_NO),
    fields(
      ['pf.country', 'b) If so, the country you come from, by its name'],
      ['identity.passport', 'c) Passport'],
      ['identity.passportExpiry', 'c) Valid to'],
    ),
    heading('10. Identity records, copies attached, signed'),
    fields(
      ['bank.account', 'a) Bank account', 'full'],
      ['bank.ifsc', 'a) Branch code'],
      ['identity.aadhaar', 'b) Identity number, 12 digits', 'full'],
      ['identity.pan', 'c) Tax card number', 'full'],
    ),
    heading('Undertaking'),
    text('1. I certify that every particular given above is true, as far as I know and believe.'),
    text('2. I allow the fund to use my identity number to verify me for any service.'),
    text(
      '3. Please move my earlier balance and service record, where there is one, from the old account shown above to the new one opened here, which can be done only after my earlier employer’s approved identity details have been checked and signed digitally by the present employer.',
    ),
    text(
      '4. If any of the details above should change, I will tell the employer of it without any delay whatever.',
    ),
    heading('Declaration of the employer'),
    text(
      'A. Member {{choose:person.gender|male=Mr|female=Ms|other=Mx}} {{person.fullName}}, of this company, joined on {{job.joiningDate}} with fund number {{own.fundNumber}}.',
    ),
    text(
      'B. If the person belonged to no fund or pension scheme before this, the number newly given is now:',
    ),
    fields(['identity.uan', 'B. Universal number allotted', 'full']),
    ticks(
      'C. Records verified on the portal: where the person was a member before, their identity details have been uploaded and checked',
      'own.kycUploaded',
      YES_NO,
    ),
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
    heading('Part A: nomination for provident fund money'),
    text(
      'I hereby name, or cancel any naming I made before and name afresh, the person or persons set out below to receive whatever stands to my credit in the provident fund if I should die at any time.',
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
          text: '1. I certify that I have no family in the sense the fund scheme gives that word, and that if I should come to have one later, this naming stands cancelled.',
          answer: 'own.hasNoFamily',
          keepWhen: ['yes'],
        },
        {
          text: '2. I certify that my {{choose:own.dependentParents|father=father|mother=mother|both=parents}} is or are reliant on me. (Cross out.)',
          answer: 'own.dependentParents',
          keepWhen: ['father', 'mother', 'both'],
        },
      ],
    },
    heading('Part B: family details for the employees’ pension scheme'),
    text(
      'Below are the members of my family, partner and children, who would be entitled to draw a widow’s, widower’s or child’s pension under the scheme on my death.',
    ),
    table(
      [
        of('Member of family', 'name'),
        asked('Address', 'familyAddress'),
        of('Born', 'dateOfBirth'),
        of('Relation', 'relation'),
      ],
      { source: 'pensionFamily', minRows: 4, numbered: true },
    ),
    heading(
      'Naming for a monthly pension, used only where there is no family as the scheme defines (one person)',
    ),
    fields(
      ['own.pensionNomineeName', 'Name and address'],
      ['own.pensionNomineeBorn', 'Born on'],
      ['own.pensionNomineeRelation', 'Relation'],
    ),
    signatures(
      sign('joiner', 'joiner', 'Subscriber'),
      sign('hr', 'hr', 'Employer certificate', ['date'], {
        statement:
          'Certified that the member signed the above declaration here in my presence today.',
      }),
    ),
  ],
  { signing: 'paper', standsFor: 'pf_nomination' },
);

const gratuity = form(
  8,
  'Gratuity nomination (Form F)',
  [
    text(
      'To {{job.entity}}, at its corporate office, North office, 1 Sample Road, Sample Nagar, Pune – 411001, India, by the tank.',
    ),
    text(
      '1. I, {{choose:person.gender|male=Mr|female=Ms|other=Mx}} {{person.fullName}}, whose particulars appear in the statement below, name by this paper the person or persons set out below to receive any gratuity that becomes due after my death, and also any that stands to my credit if I die before it falls due or before it has been paid, and I direct that the whole of it be paid to them in the shares shown against their names.',
    ),
    text(
      '2. I certify that each person named here is a member of my family as the gratuity law defines that word in the section which sets out who counts.',
    ),
    {
      kind: 'strike',
      lines: [
        {
          text: '3. I have no family in the sense the gratuity law gives to that word in its definitions. (Strike line out where it does not apply.)',
          answer: 'own.hasNoFamily',
          keepWhen: ['yes'],
        },
        {
          text: '4a. My {{choose:own.dependentParents|neither=parents|mother=father|father=mother}} does not depend on me.',
          answer: 'own.dependentParents',
          keepWhen: ['father', 'mother', 'neither'],
        },
        {
          text: '4b. My husband’s parents do not depend on my husband. (Strike out whatever does not apply.)',
          answer: 'own.inLawsDependent',
          keepWhen: ['no'],
        },
        { text: '5. This naming replaces any earlier one made.' },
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
        statement: 'Certified that particulars were verified and recorded. Copy handed over: yes.',
      }),
    ),
  ],
  { signing: 'paper', standsFor: 'gratuity_nomination' },
);

const insurance = form(
  9,
  'State insurance particulars',
  [
    text(
      'If your monthly gross pay is above the ceiling now in force for state insurance, tick that cover does not apply and sign below here.',
      true,
    ),
    ticks('Insurance cover status', 'job.esiApplies', [
      ['Applies, fill in below', 'yes'],
      ['Does not apply, pay above ceiling', 'no'],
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
  text(
    'New regime: the default, with lower rates and the standard deduction only; claims for rent, travel and the listed savings and expenses are not allowed.',
  ),
  text(
    'Old regime: the usual slab rates, under which rent relief, travel, home loan interest and the listed savings and expenses may be claimed below.',
  ),
  heading('2. Earlier employer this year'),
  fields(
    ['tax.previousEmployer', 'Employer'],
    ['own.previousTan', 'Their tax account', 'full'],
    ['own.previousFrom', 'From'],
    ['own.previousTo', 'To'],
    ['tax.previousIncome', 'Pay taxed', 'full'],
    ['tax.previousTaxDeducted', 'Tax taken', 'full'],
    ['own.previousDeductions', 'Levy and fund taken', 'full'],
  ),
  ticks('Certificate', 'own.wageCertificate', [
    ['Attached', 'attached'],
    ['Will follow', 'later'],
  ]),
  heading('3. Rent'),
  fields(['own.rentMonthly', 'Monthly rent', 'full']),
  ticks('City', 'own.cityKind', [
    ['Metro', 'metro'],
    ['Elsewhere', 'other'],
  ]),
  fields(
    ['own.landlord', 'Landlord'],
    ['own.landlordTax', 'Landlord tax number', 'full'],
    ['own.rentedAddress', 'Home rented'],
  ),
  heading('4. Home loan and travel'),
  fields(
    ['own.loanInterest', 'Interest payable', 'full'],
    ['own.lender', 'Lender'],
    ['own.lenderTax', 'Lender tax number', 'full'],
    ['own.travelClaim', 'Travel claim', 'full'],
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
        head(
          'savings',
          '80C',
          'Savings such as fund, policies, children’s fees and home loan principal',
          '1.5 lakh',
        ),
        head(
          'pension_contribution',
          '80CCD',
          'Extra payment into the national pension scheme account',
          '50 thousand',
        ),
        head('medical_insurance', '80D', 'Health insurance premium for self and family', 'By age'),
        head('education_loan_interest', '80E', 'Interest on a study loan', 'Actual'),
        head(
          'donations',
          '80G',
          'Gifts to approved funds and other reliefs for disability',
          'As the law says',
        ),
      ],
    },
  ),
  text(
    'I, {{person.fullName}}, {{choose:person.relationWord|son=son|daughter=daughter|spouse=spouse|child=child}} of {{person.parentOrSpouseName}}, certify that what is stated above is full and correct. I understand that proof of every sum declared must reach payroll before the year’s last cut-off, failing which the tax will be worked out again and taken from later pay.',
  ),
  ticks('Noted in payroll', 'own.taxNoted', YES_NO),
  signatures(
    sign('joiner', 'joiner', 'Declared by', ['place', 'date']),
    sign('finance', 'finance', 'Received by accounts', ['date']),
  ),
]);

const secrecy = form(11, 'Confidence and ownership undertaking', [
  text(
    'This undertaking on secrecy, ownership of work and return of property is made on {{kit.today}} by {{choose:person.gender|male=Mr|female=Ms|other=Mx}} {{person.fullName}}, living at {{address.current}}, hereafter called the employee, in favour of {{job.entity}}, whose registered corporate office is at 1 Sample Road, Sample Nagar, Pune, called the company.',
  ),
  text(
    '1. What is confidential. Confidential information means every fact about the company that is not public, whether a technical, commercial, money or working matter, that I am told or come across in my job, among them plant layouts, wiring drawings, yield studies, monitoring data, land and access papers, tenders, power sale contracts, prices of panels and parts, partner and client details, factory methods and staff records.',
  ),
  text(
    '2. Keeping it secret. I will keep all of it strictly to myself, use it only to do the work given to me, and will not show, photograph, copy, send or pass it to anyone without the right to have it, whether a rival, a supplier or a private account.',
  ),
  text(
    '3. Ownership of what I make. Every design, drawing, procedure, tracker, piece of code, method, report, invention, mark or other work that I think of, make or improve, alone or with others, while employed or with the company’s means, belongs to the company alone, as work made for it, and I hand over to it for good all rights and interest in that work anywhere in the world, without further payment.',
  ),
  text(
    '4. Nothing from before. I say that I have carried in nothing, and shall neither carry nor use, any private drawing, supplier price list, bid form, client list or trade secret that belongs to an old employer or any other person while I work here.',
  ),
  text(
    '5. Giving things back. As soon as my employment ends, or sooner if asked, I will return every paper and file, drawing, computer, storage device, pass and copy of confidential matter in any form that I hold, and will erase for good any work files on a device of my own.',
  ),
  text(
    '6. Lasting effect and law. These duties carry on after my employment ends. I accept that breaking them may do the company harm that money cannot mend, so that it may ask a court to stop me as well as claim damages and take action at work, under Indian law, where its head office sits.',
  ),
  signatures(
    sign('joiner', 'joiner', 'Accepted by', ['name', 'code', 'date']),
    sign('witness', 'witness', 'Witness', ['name', 'designation', 'place', 'date']),
  ),
]);

const POLICIES: [string, string, string][] = [
  [
    'handbook',
    'Staff handbook',
    'Main working rules: hours, probation, conduct at sites, discipline, and how employment ends here',
  ],
  [
    'ethics',
    'Ethics and gifts',
    'Honest dealing with vendors and contractors, no bribes or favours whatever',
  ],
  [
    'respect',
    'Respect at work',
    'No tolerance of sexual harassment, the law behind it, and the committee process',
  ],
  [
    'safety',
    'Health and safety',
    'Safety steps on sites and in the factory, protective gear and reporting',
  ],
  ['leave', 'Leave and attendance', 'Leave due, how attendance is recorded, and holiday list'],
  [
    'systems',
    'Use of systems',
    'Passwords, care of devices, email and cloud use, and data protection',
  ],
  [
    'interest',
    'Conflicts and second jobs',
    'No unapproved side work, rival solar business or vendor link that is hidden',
  ],
  [
    'travel',
    'Travel and expenses',
    'Approval limits, how site money is settled and the papers needed',
  ],
];

const policies = form(12, 'Policies read', [
  who,
  text(
    'I confirm that I have been given, or shown where to find, the policies, handbooks and legal frameworks listed below, that I have read and understood each of them, and that I will keep to them and to later changes announced.',
  ),
  table([col('Policy'), col('Covers'), asked('Agreed', 'policyRead', [['Yes', 'yes']])], {
    numbered: true,
    rows: fixed(...POLICIES),
  }),
  heading('Induction and interests'),
  ticks('Harassment awareness induction status', 'own.conductBriefing', [
    ['Policy handed over or sent digitally', 'shared'],
    ['Awareness session booked', 'booked'],
  ]),
  ticks('Outside directorships, vendor ties or relatives working here', 'own.conflict', [
    ['Nothing to declare', 'no'],
    ['Yes, separate written disclosure attached here', 'yes'],
  ]),
  text(
    'I understand that breaking any of these, and above all the rules on bribes, harassment, safety, second jobs or the use of information, may lead to strict action at work, which can go as far as ending my employment without notice.',
  ),
  signatures(sign('joiner', 'joiner', 'Acknowledged by'), sign('hr', 'hr', 'Briefed by')),
]);

const HARDWARE: [string, string, string][] = [
  ['computer', 'Computer and charger', 'Computer'],
  ['extras', 'Bag and accessories, mouse', 'Accessory'],
  ['phone', 'Phone and number card, official', 'Phone'],
  ['card', 'Staff card and cord', 'Staff card'],
  ['pass', 'Office or site pass or badge', 'Gate pass'],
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
        ['helmet', 'Hard hat to the national standard'],
        ['vest', 'Bright vest, high visibility'],
        ['shoes', 'Insulated shoes for electrical work, rated'],
        ['gloves', 'Goggles and insulating gloves'],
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
        ['attendance', 'Attendance portal and time record system'],
        ['drive', 'Project drive, drawing tools'],
        ['plant', 'Plant and purchase portals'],
      ),
    },
  ),
  heading('4. Custody'),
  text(
    '1. I confirm that I have received the equipment and gear listed above in good working order, and take full charge of keeping it safe.',
  ),
  text(
    '2. I will not put unapproved software on them, get round their security, or share my passwords or site pass.',
  ),
  text(
    '3. A missing, stolen or damaged company item, or a security event, I will report at once to the desk.',
  ),
  text(
    '4. All returns on leaving or transfer: I will give back every item, card and returnable gear in working order, else the company may take its reduced replacement value from my final settlement and other dues.',
  ),
  signatures(sign('joiner', 'joiner', 'Received by'), sign('it', 'it', 'Issued by')),
  heading('Return clearance (at exit)'),
  ticks('Everything returned', 'exit.assetsReturned', YES_NO),
  fields(['exit.clearedBy', 'Cleared by'], ['exit.clearedOn', 'Cleared on']),
  signatures(sign('itReturn', 'it', 'Stores sign on return', ['name', 'date'], { atExit: true })),
]);

const RULES: [string, string, string][] = [
  [
    'gear',
    'Protective gear',
    'I will wear a hard hat, bright vest and safety shoes, and the gloves or goggles my task needs, at every moment inside an active site or factory.',
  ],
  [
    'live',
    'Live circuits',
    'I will never touch live AC or DC wiring, inverters, transformers or a substation without a work permit, a lock and tag check and the competence required for it.',
  ],
  [
    'height',
    'Height and lifting',
    'I will clip on a full harness above head height, respect fenced trenches and stay out from under any load a crane is lifting during panel work.',
  ],
  [
    'sober',
    'Fit for duty',
    'I know that turning up under the influence of drink or drugs, or smoking outside marked places, leads to removal from site at once and end of employment.',
  ],
  [
    'road',
    'Driving',
    'I will keep within the speed limits inside a solar park, wear a belt or helmet, and never drive a company or site vehicle without a valid licence and permission.',
  ],
  [
    'report',
    'Reporting',
    'I will report at once any unsafe state, near miss, injury, snake seen, or sign of heat strain, to the site safety officer and manager.',
  ],
];

const safety = form(14, 'Site safety undertaking', [
  who,
  fields(['own.siteName', 'Project or unit'], ['person.bloodGroup', 'Blood group']),
  table([of('Emergency contact', 'name'), of('Emergency mobile', 'phone')], {
    source: 'emergency',
    minRows: 1,
  }),
  text(
    'Our promise of no harm: the company builds large solar plants, with high voltage electrical work, heavy loads, trenching and long days outdoors. Every person who visits or is posted to a site or the workshop must keep to each one of its safety standards at all times, without any exception.',
  ),
  heading('1. Safety rules'),
  table([col('Pillar'), col('My commitment'), asked('Agreed', 'safetyAgreed', [['Yes', 'yes']])], {
    numbered: true,
    rows: fixed(...RULES),
  }),
  heading('2. Fitness and movement'),
  text(
    '1. Fitness. I say that I am fit in body and mind to do the duties given to me, and have no condition that I have not told the company, such as uncontrolled fits, bad giddiness at height or a serious heart ailment, that could put me or others at risk.',
  ),
  text(
    '2. Moving with the work. I accept that, as the company’s projects lie across the state and the rest of the country, my job may call for site visits, long postings or a move between the office, the workshop and any project, at short notice if need be, as the business needs, under its travel and site allowance rules.',
  ),
  text(
    '3. Induction. I will first complete the safety induction before going into any live work area of a project.',
  ),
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
        subtitle: 'New starter sheet, completed by the people desk before the first day',
        layout: PAPER(),
        blocks: [
          text(
            'Complete every form that applies to you, in capital letters or on your screen. The name, birth date and father’s or partner’s name you give should be written exactly as your identity card, tax card and bank records show them, so that nothing is held up at the fund or in the first salary run. Attach signed copies and bring the originals.',
            true,
          ),
          heading('New starter details, filled in by the people desk'),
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
          heading('Forms enclosed with this pack, in order'),
          {
            kind: 'index',
            headings: { code: 'Code', title: 'Form', applicability: 'Applies to', status: 'Done' },
          },
          text(
            'North office: 1 Sample Road, Sample Nagar, near the old water tank, Pune – 411001, India. Workshop unit: Plot 2, Sample Estate, behind the Sample Depot, Sample Village Road, Pune – 411045, India.',
          ),
        ],
      },
      answers,
    },
    forms: fullShapeForms,
  });
