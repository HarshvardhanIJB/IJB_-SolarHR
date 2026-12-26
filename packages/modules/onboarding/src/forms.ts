import { createHash } from 'node:crypto';
import type { MergeData, MergeField } from '@solarhr/core/templates';
import { FORM_TEMPLATES } from './permissions';
import { shareText } from './nominations';
import type { FormKind } from '@solarhr/db';

/*
 * The four statutory declarations (ONB-04): template bodies, merge fields and the pure builders that
 * turn the person's record into merge data. The statutory fields are the ones the forms carry (name,
 * relative, dates, numbers, nominees with shares, family particulars). Layouts here are a draft: the
 * company's consultant signs off the final wording and layout; HR edits the templates through the
 * template service without a release. Nothing here knows a rate or a ceiling.
 */

export type { FormKind };

export const FORM_ITEM_KEYS: Record<FormKind, string> = {
  pf_declaration: 'pf_declaration',
  pf_nomination: 'pf_nomination',
  gratuity_nomination: 'gratuity_nomination',
  esi_declaration: 'esi_declaration',
};

export const FORM_TITLES: Record<FormKind, string> = {
  pf_declaration: 'Provident fund declaration',
  pf_nomination: 'Provident fund and pension nomination',
  gratuity_nomination: 'Gratuity nomination',
  esi_declaration: 'ESI declaration',
};

const text = (key: string, label: string, required = false): MergeField => ({
  key,
  label,
  type: 'text',
  required,
  sensitive: false,
});
const secret = (key: string, label: string): MergeField => ({
  key,
  label,
  type: 'text',
  required: false,
  sensitive: true,
});
const column = (key: string, label: string): MergeField => ({
  key,
  label,
  type: 'multiline',
  required: false,
  sensitive: false,
  maxLength: 4000,
});

/** Printed on a statutory layout until the company's lawyer has confirmed it. */
export const DRAFT_NOTICE =
  'Draft of the company’s own copy. This is not the statutory form and is not to be filed as one.';

/**
 * The page with the notice at its head. Drawn around whatever the stored template says, so a
 * template seeded earlier, or edited by the company, carries it as well as today's.
 */
export const withDraftNotice = (html: string): string =>
  html.replace(
    /<body[^>]*>/,
    (body) =>
      `${body}<p style="border: 1px solid currentColor; padding: 4px 8px; margin: 0 0 8px; font-weight: 600">${DRAFT_NOTICE}</p>`,
  );

const PERSON_FIELDS: MergeField[] = [
  text('memberName', 'Name', true),
  text('relativeName', "Father's or husband's name"),
  text('relativeRelation', 'Relation'),
  text('dateOfBirth', 'Date of birth'),
  text('gender', 'Gender'),
  text('maritalStatus', 'Marital status'),
  text('address', 'Address'),
  text('dateOfJoining', 'Date of joining'),
  text('signedOn', 'Date'),
];

export const FORM_FIELDS: Record<FormKind, MergeField[]> = {
  pf_declaration: [
    ...PERSON_FIELDS,
    text('mobile', 'Mobile number'),
    text('email', 'Email address'),
    secret('uan', 'Universal account number'),
    text('previousMember', 'Earlier member of the provident fund'),
    secret('previousAccount', 'Earlier account number'),
    text('previousEstablishment', 'Earlier establishment'),
    text('dateOfLeaving', 'Date of leaving the earlier establishment'),
    text('schemeCertificateNo', 'Scheme certificate number'),
    text('pensionWithdrawn', 'Earlier pension withdrawn'),
    text('internationalWorker', 'International worker'),
    text('country', 'Country of origin'),
    secret('passportNumber', 'Passport number'),
    text('passportValidity', 'Passport valid until'),
  ],
  pf_nomination: [
    ...PERSON_FIELDS,
    column('nomineeNames', 'Nominees: names'),
    column('nomineeRelations', 'Nominees: relations'),
    column('nomineeBirths', 'Nominees: dates of birth'),
    column('nomineeShares', 'Nominees: shares (%)'),
    column('nomineeGuardians', 'Nominees: guardian of a minor'),
    column('pensionNames', 'Family for pension: names'),
    column('pensionRelations', 'Family for pension: relations'),
    column('pensionBirths', 'Family for pension: dates of birth'),
  ],
  gratuity_nomination: [
    ...PERSON_FIELDS,
    column('nomineeNames', 'Nominees: names'),
    column('nomineeRelations', 'Nominees: relations'),
    column('nomineeBirths', 'Nominees: dates of birth'),
    column('nomineeShares', 'Nominees: shares (%)'),
    column('nomineeGuardians', 'Nominees: guardian of a minor'),
  ],
  esi_declaration: [
    ...PERSON_FIELDS,
    secret('esicNumber', 'Insurance number, if already insured'),
    text('previousEmployer', 'Earlier employer insured under the scheme'),
    column('memberNames', 'Family: names'),
    column('memberRelations', 'Family: relations'),
    column('memberBirths', 'Family: dates of birth'),
    column('memberResiding', 'Family: living with the insured person'),
    column('memberResidence', 'Family: place of residence'),
  ],
};

const personBlock = `<table class="details">
<tr><td class="label">Name</td><td>{{memberName}}</td></tr>
<tr><td class="label">Father's or husband's name</td><td>{{relativeName}} ({{relativeRelation}})</td></tr>
<tr><td class="label">Date of birth</td><td>{{dateOfBirth}}</td></tr>
<tr><td class="label">Gender</td><td>{{gender}}</td></tr>
<tr><td class="label">Marital status</td><td>{{maritalStatus}}</td></tr>
<tr><td class="label">Address</td><td>{{address}}</td></tr>
<tr><td class="label">Date of joining</td><td>{{dateOfJoining}}</td></tr>
</table>`;

const signBlock = `<div class="signature-area"><p>Date: {{signedOn}}</p><p class="muted">Signature of the employee (signed online)</p></div>`;

const nomineeTable = `<table>
<tr><th>Name of nominee</th><th>Relation</th><th>Date of birth</th><th class="right">Share (%)</th><th>Guardian (if a minor)</th></tr>
<tr><td style="white-space:pre-line">{{nomineeNames}}</td><td style="white-space:pre-line">{{nomineeRelations}}</td><td style="white-space:pre-line">{{nomineeBirths}}</td><td class="right" style="white-space:pre-line">{{nomineeShares}}</td><td style="white-space:pre-line">{{nomineeGuardians}}</td></tr>
</table>`;

export const FORM_BODIES: Record<FormKind, string> = {
  pf_declaration: `<p class="subject">Provident fund declaration — Form 11</p>
<p>I, the undersigned, give the following particulars for my membership of the provident fund on joining {{@entityName}}.</p>
${personBlock}
<table class="details">
<tr><td class="label">Mobile number</td><td>{{mobile}}</td></tr>
<tr><td class="label">Email address</td><td>{{email}}</td></tr>
<tr><td class="label">Universal account number</td><td>{{uan}}</td></tr>
<tr><td class="label">Earlier member of the provident fund</td><td>{{previousMember}}</td></tr>
<tr><td class="label">Earlier account number</td><td>{{previousAccount}}</td></tr>
<tr><td class="label">Earlier establishment</td><td>{{previousEstablishment}}</td></tr>
<tr><td class="label">Date of leaving it</td><td>{{dateOfLeaving}}</td></tr>
<tr><td class="label">Scheme certificate number</td><td>{{schemeCertificateNo}}</td></tr>
<tr><td class="label">Earlier pension withdrawn</td><td>{{pensionWithdrawn}}</td></tr>
<tr><td class="label">International worker</td><td>{{internationalWorker}}</td></tr>
<tr><td class="label">Country of origin</td><td>{{country}}</td></tr>
<tr><td class="label">Passport number and validity</td><td>{{passportNumber}} {{passportValidity}}</td></tr>
</table>
<p>I declare that the particulars above are true to the best of my knowledge and I will tell the company of any change.</p>
${signBlock}`,
  pf_nomination: `<p class="subject">Provident fund and pension nomination — Form 2 (revised)</p>
<p>I, the undersigned, nominate the persons below to receive the amount standing to my credit in the provident fund in the event of my death, in the shares shown (together 100 %).</p>
${personBlock}
<h3>Nominees</h3>
${nomineeTable}
<h3>Family listed for the pension</h3>
<table>
<tr><th>Name</th><th>Relation</th><th>Date of birth</th></tr>
<tr><td style="white-space:pre-line">{{pensionNames}}</td><td style="white-space:pre-line">{{pensionRelations}}</td><td style="white-space:pre-line">{{pensionBirths}}</td></tr>
</table>
<p>I may change this nomination by a fresh nomination at any time.</p>
${signBlock}`,
  gratuity_nomination: `<p class="subject">Gratuity nomination — Form F</p>
<p>I, the undersigned, nominate the persons below to receive the gratuity payable to me in the event of my death, in the shares shown (together 100 %).</p>
${personBlock}
<h3>Nominees</h3>
${nomineeTable}
<p>I may change this nomination by a fresh nomination at any time.</p>
${signBlock}`,
  esi_declaration: `<p class="subject">ESI declaration — Form 1</p>
<p>I, the undersigned, give the following particulars of myself and of my family for the purposes of the employees' state insurance scheme.</p>
${personBlock}
<table class="details">
<tr><td class="label">Insurance number, if already insured</td><td>{{esicNumber}}</td></tr>
<tr><td class="label">Earlier employer insured under the scheme</td><td>{{previousEmployer}}</td></tr>
</table>
<h3>Family particulars</h3>
<table>
<tr><th>Name</th><th>Relation</th><th>Date of birth</th><th>Living with me</th><th>Place of residence</th></tr>
<tr><td style="white-space:pre-line">{{memberNames}}</td><td style="white-space:pre-line">{{memberRelations}}</td><td style="white-space:pre-line">{{memberBirths}}</td><td style="white-space:pre-line">{{memberResiding}}</td><td style="white-space:pre-line">{{memberResidence}}</td></tr>
</table>
<p>I declare that the particulars above are true to the best of my knowledge.</p>
${signBlock}`,
};

export const FORM_TEMPLATE_DEFS = (Object.keys(FORM_TEMPLATES) as FormKind[]).map((kind) => ({
  kind,
  key: FORM_TEMPLATES[kind],
  name: `${FORM_TITLES[kind]} (draft layout)`,
  fields: FORM_FIELDS[kind],
  bodyHtml: FORM_BODIES[kind],
  subject: FORM_TITLES[kind],
}));

// ------------------------------------------------------------------------------------ the data

/** Plain text of one date, as the forms print it. */
export function formDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  return `${d} ${months[m - 1]} ${y}`;
}

const dash = (value: string | null | undefined) => (value && value.trim() ? value.trim() : '—');
const yesNo = (value: boolean | null | undefined) =>
  value === null || value === undefined ? '—' : value ? 'Yes' : 'No';
const lines = (values: (string | null | undefined)[]) =>
  values.length === 0 ? '—' : values.map(dash).join('\n');

export interface FormPerson {
  fullName: string;
  relativeName: string | null;
  relativeRelation: string | null;
  dateOfBirth: string | null;
  gender: string | null;
  maritalStatus: string | null;
  address: string | null;
  dateOfJoining: string;
  mobile: string | null;
  email: string | null;
}

export interface FormNominee {
  fullName: string;
  relation: string;
  dateOfBirth: string | null;
  shareBp: number;
  guardianName: string | null;
  guardianRelation: string | null;
}
export interface FormMember {
  fullName: string;
  relation: string;
  dateOfBirth: string | null;
  residingWithMember: boolean | null;
  residence: string | null;
}

export interface FormSource {
  person: FormPerson;
  uan: string | null;
  esicNumber: string | null;
  pf: {
    previousMember: boolean;
    previousAccount: string | null;
    previousEstablishment: string | null;
    dateOfLeaving: string | null;
    schemeCertificateNo: string | null;
    pensionWithdrawn: boolean | null;
    internationalWorker: boolean;
    country: string | null;
  } | null;
  passport: { number: string; expiryDate: string | null } | null;
  pfNominees: FormNominee[];
  gratuityNominees: FormNominee[];
  pensionMembers: FormMember[];
  esiMembers: FormMember[];
  previousEmployer: string | null;
  signedOn: string;
}

const base = (src: FormSource): MergeData => ({
  memberName: src.person.fullName,
  relativeName: dash(src.person.relativeName),
  relativeRelation: dash(src.person.relativeRelation),
  dateOfBirth: formDate(src.person.dateOfBirth),
  gender: dash(src.person.gender),
  maritalStatus: dash(src.person.maritalStatus),
  address: dash(src.person.address),
  dateOfJoining: formDate(src.person.dateOfJoining),
  signedOn: formDate(src.signedOn),
});

const nomineeColumns = (list: FormNominee[]): MergeData => ({
  nomineeNames: lines(list.map((n) => n.fullName)),
  nomineeRelations: lines(list.map((n) => n.relation)),
  nomineeBirths: lines(list.map((n) => (n.dateOfBirth ? formDate(n.dateOfBirth) : '—'))),
  nomineeShares: lines(list.map((n) => shareText(n.shareBp))),
  nomineeGuardians: lines(
    list.map((n) =>
      n.guardianName
        ? `${n.guardianName}${n.guardianRelation ? ` (${n.guardianRelation})` : ''}`
        : '—',
    ),
  ),
});

/** The merge data of a form, from the record. Pure: the same record always gives the same data. */
export function buildFormData(kind: FormKind, src: FormSource): MergeData {
  const common = base(src);
  switch (kind) {
    case 'pf_declaration': {
      const pf = src.pf;
      return {
        ...common,
        mobile: dash(src.person.mobile),
        email: dash(src.person.email),
        uan: dash(src.uan),
        previousMember: yesNo(pf?.previousMember ?? false),
        previousAccount: dash(pf?.previousAccount),
        previousEstablishment: dash(pf?.previousEstablishment),
        dateOfLeaving: formDate(pf?.dateOfLeaving),
        schemeCertificateNo: dash(pf?.schemeCertificateNo),
        pensionWithdrawn: yesNo(pf?.pensionWithdrawn),
        internationalWorker: yesNo(pf?.internationalWorker ?? false),
        country: dash(pf?.country),
        passportNumber: pf?.internationalWorker ? dash(src.passport?.number) : '—',
        passportValidity: pf?.internationalWorker ? formDate(src.passport?.expiryDate) : '',
      };
    }
    case 'pf_nomination':
      return {
        ...common,
        ...nomineeColumns(src.pfNominees),
        pensionNames: lines(src.pensionMembers.map((m) => m.fullName)),
        pensionRelations: lines(src.pensionMembers.map((m) => m.relation)),
        pensionBirths: lines(
          src.pensionMembers.map((m) => (m.dateOfBirth ? formDate(m.dateOfBirth) : '—')),
        ),
      };
    case 'gratuity_nomination':
      return { ...common, ...nomineeColumns(src.gratuityNominees) };
    case 'esi_declaration':
      return {
        ...common,
        esicNumber: dash(src.esicNumber),
        previousEmployer: dash(src.previousEmployer),
        memberNames: lines(src.esiMembers.map((m) => m.fullName)),
        memberRelations: lines(src.esiMembers.map((m) => m.relation)),
        memberBirths: lines(
          src.esiMembers.map((m) => (m.dateOfBirth ? formDate(m.dateOfBirth) : '—')),
        ),
        memberResiding: lines(src.esiMembers.map((m) => yesNo(m.residingWithMember))),
        memberResidence: lines(src.esiMembers.map((m) => m.residence)),
      };
  }
}

/** A short fingerprint of the merge data: a change to the data means the form must be signed again. */
export function fingerprint(data: MergeData): string {
  const ordered = Object.keys(data)
    .sort()
    .map((k) => [k, data[k] ?? null]);
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}
