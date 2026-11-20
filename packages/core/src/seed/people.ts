import { and, eq, sql } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  documentConsents,
  documentTypes,
  educationRecords,
  emergencyContacts,
  employmentDetails,
  familyMembers,
  nominees,
  numberSequences,
  people,
  personAddresses,
  personBankAccounts,
  personDetails,
  personIdentifiers,
  priorExperiences,
  rolePermissions,
  type Executor,
} from '@solarhr/db';
import type { FieldCipher } from '../crypto/field-cipher';
import { isValidSensitive, sealSensitive, type SensitiveKind } from '../crypto/sensitive';
import { insertWorkflowVersion } from '../approvals/workflows';

/*
 * WP-12 seed additions for the invented demo org: permissions on the starter roles, extra document
 * types, approval workflows for bank and identifier changes, and invented profile data for the
 * people the organisation seed placed in seats (personal details, addresses, family, nominees,
 * emergency contacts, education, experience, employee codes, identifiers and a bank account).
 * Idempotent: ids come from stable names and inserts skip rows that exist.
 *
 * How the identifiers are invented (they belong to no one, but they do pass the format checks):
 *   - Aadhaar: "9999 0000 0" + a two-digit running number, plus the Verhoeff check digit found by
 *     trying 0-9 against core's own checker. Numbers starting with 9999 are not known to be issued,
 *     but nothing here can prove that no real number looks like this: keep them out of any real flow.
 *   - PAN: "ZZZP" + the surname initial + a four-digit running number + a check letter. The PAN
 *     format has no public checksum; the letter is arbitrary.
 *   - UAN: "1000000000" + a two-digit running number. ESIC: "00000000" + two digits.
 *   - Bank account: "000555" + six digits; IFSC "DEMO0001234" (not a real bank). Phone numbers use
 *     the +91 90000 1xxxx block.
 */

type SeedId = (name: string) => string;

const EFFECTIVE_FROM = '2024-04-01';

const rolePermissionAdditions: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['people.*'],
  hr_admin: [
    'people.profile.read',
    'people.profile.manage',
    'people.employment.manage',
    'people.identifier.read',
    'people.identifier.manage',
    'people.bank.read',
    'people.bank.manage',
    'people.activity.read',
    'people.import.manage',
    'people.export.read',
    'sensitive.uan.reveal',
    'sensitive.esic.reveal',
    'core.audit.read',
  ],
  hr_executive: [
    'people.profile.read',
    'people.profile.manage',
    'people.employment.manage',
    'people.identifier.read',
    'people.identifier.manage',
    'people.bank.read',
    'people.bank.manage',
    'people.activity.read',
    'people.import.manage',
    'people.export.read',
    'sensitive.uan.reveal',
    'sensitive.esic.reveal',
  ],
  hiring_manager: [['people.profile.basic.read', 'team']],
  interviewer: [],
  payroll: [
    'people.profile.read',
    'people.identifier.read',
    'people.bank.read',
    'people.export.read',
    'sensitive.uan.reveal',
    'sensitive.esic.reveal',
  ],
  director: ['people.profile.basic.read'],
  employee: [
    ['people.profile.read', 'self'],
    ['people.identifier.read', 'self'],
    ['people.bank.read', 'self'],
  ],
};

const PDF = 'application/pdf';
const IMAGES = ['image/png', 'image/jpeg'];
const MB = 1024 * 1024;

const extraDocumentTypes = [
  {
    key: 'address_proof',
    name: 'Address proof',
    allowedMediaTypes: [PDF, ...IMAGES],
    maxSizeBytes: 5 * MB,
    retentionDays: 2920,
  },
  {
    key: 'previous_employment_letter',
    name: 'Previous employment letter',
    allowedMediaTypes: [PDF, ...IMAGES],
    maxSizeBytes: 5 * MB,
    retentionDays: 2920,
  },
  {
    key: 'medical_fitness',
    name: 'Medical fitness certificate',
    allowedMediaTypes: [PDF, ...IMAGES],
    maxSizeBytes: 5 * MB,
    expires: true,
    reminderLeadDays: [60, 30, 7],
    retentionDays: 2920,
  },
] as const;

const workflows = [
  {
    seedName: 'workflow:people.identifier_change:v1',
    entityType: 'people.identifier_change',
    name: 'Statutory identifier change approval (demo)',
  },
  {
    seedName: 'workflow:people.bank_change:v1',
    entityType: 'people.bank_change',
    name: 'Bank account change approval (demo)',
  },
] as const;

interface PersonSeed {
  seat: string;
  /** Employee code number within the entity sequence; null leaves the code to be issued. */
  code: { entity: 'DHE' | 'DHP'; n: number } | null;
  joined: string;
  type: 'permanent' | 'fixed_term' | 'probation';
  confirmed: string | null;
  phone: string;
  dob: string | null;
  gender: 'female' | 'male' | 'other' | null;
  marital: 'single' | 'married' | null;
  blood: string | null;
  surnameInitial: string;
  ids: { aadhaar?: boolean; pan?: boolean; uan?: boolean; esic?: boolean };
  bank: boolean;
  address: { line1: string; city: string; stateCode: string; pincode: string } | null;
  emergency: { name: string; relation: string; phone: string } | null;
  family: { relation: string; name: string; dob: string | null; dependent: boolean }[];
  pfNominees: { name: string; relation: string; shareBp: number }[];
  education: { level: string; qualification: string; institution: string; year: number }[];
  experience: { employer: string; designation: string; from: string; to: string }[];
}

const pune = { city: 'Pune', stateCode: 'MH' };

const persons: PersonSeed[] = [
  {
    seat: 'POS-0001',
    code: { entity: 'DHE', n: 1 },
    joined: '2024-04-01',
    type: 'permanent',
    confirmed: '2024-04-01',
    phone: '+919000010001',
    dob: '1978-03-14',
    gender: 'female',
    marital: 'married',
    blood: 'O+',
    surnameInitial: 'S',
    ids: { aadhaar: true, pan: true, uan: true, esic: false },
    bank: true,
    address: { line1: '12 Sample Heights, Example Road', ...pune, pincode: '411001' },
    emergency: { name: 'Rahul Demo-Sen', relation: 'Spouse', phone: '+919000011001' },
    family: [
      { relation: 'Spouse', name: 'Rahul Demo-Sen', dob: '1976-08-02', dependent: true },
      { relation: 'Child', name: 'Isha Demo-Sen', dob: '2008-11-21', dependent: true },
    ],
    pfNominees: [
      { name: 'Rahul Demo-Sen', relation: 'Spouse', shareBp: 5000 },
      { name: 'Isha Demo-Sen', relation: 'Child', shareBp: 5000 },
    ],
    education: [
      {
        level: 'post_graduate',
        qualification: 'MBA',
        institution: 'Example Institute of Management',
        year: 2003,
      },
    ],
    experience: [
      {
        employer: 'Sample Energy Ltd (invented)',
        designation: 'General Manager',
        from: '2010-06-01',
        to: '2024-03-15',
      },
    ],
  },
  {
    seat: 'POS-0002',
    code: { entity: 'DHE', n: 2 },
    joined: '2024-04-01',
    type: 'permanent',
    confirmed: '2024-10-01',
    phone: '+919000010002',
    dob: '1983-07-19',
    gender: 'female',
    marital: 'married',
    blood: 'B+',
    surnameInitial: 'R',
    ids: { aadhaar: true, pan: true, uan: true, esic: false },
    bank: true,
    address: { line1: '4 Demo Residency, Sample Lane', ...pune, pincode: '411014' },
    emergency: { name: 'Suresh Demo-Rao', relation: 'Spouse', phone: '+919000011002' },
    family: [{ relation: 'Spouse', name: 'Suresh Demo-Rao', dob: '1981-01-09', dependent: true }],
    pfNominees: [{ name: 'Suresh Demo-Rao', relation: 'Spouse', shareBp: 10000 }],
    education: [
      {
        level: 'post_graduate',
        qualification: 'MA Personnel Management',
        institution: 'Example University',
        year: 2007,
      },
    ],
    experience: [],
  },
  {
    seat: 'POS-0003',
    code: { entity: 'DHE', n: 3 },
    joined: '2024-06-10',
    type: 'permanent',
    confirmed: '2024-12-10',
    phone: '+919000010003',
    dob: '1992-11-05',
    gender: 'male',
    marital: 'single',
    blood: 'A+',
    surnameInitial: 'I',
    ids: { aadhaar: true, pan: true },
    bank: true,
    address: { line1: '8 Example Court, Demo Nagar', ...pune, pincode: '411038' },
    emergency: { name: 'Latha Demo-Iyer', relation: 'Mother', phone: '+919000011003' },
    family: [{ relation: 'Mother', name: 'Latha Demo-Iyer', dob: '1963-02-17', dependent: true }],
    pfNominees: [],
    education: [
      {
        level: 'graduate',
        qualification: 'BCom',
        institution: 'Sample College of Commerce',
        year: 2014,
      },
    ],
    experience: [],
  },
  {
    seat: 'POS-0004',
    code: { entity: 'DHE', n: 4 },
    joined: '2024-04-01',
    type: 'permanent',
    confirmed: '2024-10-01',
    phone: '+919000010004',
    dob: '1985-05-23',
    gender: 'male',
    marital: 'married',
    blood: 'AB+',
    surnameInitial: 'S',
    ids: { pan: true, uan: true },
    bank: true,
    address: { line1: '21 Demo Greens, Example Park', ...pune, pincode: '411057' },
    emergency: { name: 'Zoya Demo-Sheikh', relation: 'Spouse', phone: '+919000011004' },
    family: [{ relation: 'Spouse', name: 'Zoya Demo-Sheikh', dob: '1987-09-30', dependent: true }],
    pfNominees: [{ name: 'Zoya Demo-Sheikh', relation: 'Spouse', shareBp: 10000 }],
    education: [
      {
        level: 'graduate',
        qualification: 'BE Electrical',
        institution: 'Example Institute of Technology',
        year: 2007,
      },
    ],
    experience: [
      {
        employer: 'Demo Power Systems (invented)',
        designation: 'Design Engineer',
        from: '2008-07-01',
        to: '2024-03-01',
      },
    ],
  },
  {
    seat: 'POS-0005',
    code: { entity: 'DHE', n: 5 },
    joined: '2024-04-01',
    type: 'permanent',
    confirmed: '2024-10-01',
    phone: '+919000010005',
    dob: '1991-02-12',
    gender: 'male',
    marital: 'single',
    blood: 'O-',
    surnameInitial: 'P',
    ids: { pan: true, uan: true },
    bank: true,
    address: { line1: '3 Sample Society, Demo Road', ...pune, pincode: '411028' },
    emergency: null,
    family: [],
    pfNominees: [],
    education: [
      {
        level: 'graduate',
        qualification: 'BE Mechanical',
        institution: 'Sample Engineering College',
        year: 2013,
      },
    ],
    experience: [],
  },
  {
    seat: 'POS-0007',
    code: { entity: 'DHE', n: 6 },
    joined: '2024-08-01',
    type: 'probation',
    confirmed: null,
    phone: '+919000010007',
    dob: null,
    gender: null,
    marital: null,
    blood: null,
    surnameInitial: 'M',
    ids: { pan: true },
    bank: false,
    address: null,
    emergency: null,
    family: [],
    pfNominees: [],
    education: [],
    experience: [],
  },
  {
    seat: 'POS-0008',
    code: null,
    joined: '2025-01-15',
    type: 'permanent',
    confirmed: null,
    phone: '+919000010008',
    dob: '1994-09-09',
    gender: 'female',
    marital: 'single',
    blood: 'B-',
    surnameInitial: 'B',
    ids: {},
    bank: false,
    address: { line1: '15 Demo Towers, Example Chowk', ...pune, pincode: '411045' },
    emergency: { name: 'Mala Demo-Banerjee', relation: 'Mother', phone: '+919000011008' },
    family: [],
    pfNominees: [],
    education: [
      {
        level: 'graduate',
        qualification: 'BCom',
        institution: 'Example College of Commerce',
        year: 2016,
      },
    ],
    experience: [],
  },
  {
    seat: 'POS-0009',
    code: { entity: 'DHE', n: 7 },
    joined: '2024-04-01',
    type: 'permanent',
    confirmed: '2024-10-01',
    phone: '+919000010009',
    dob: '1987-12-01',
    gender: 'male',
    marital: 'married',
    blood: 'A-',
    surnameInitial: 'B',
    ids: { aadhaar: true, pan: true, uan: true, esic: false },
    bank: true,
    address: { line1: '6 Sample Residency, Demo Peth', ...pune, pincode: '411030' },
    emergency: { name: 'Rina Demo-Bose', relation: 'Spouse', phone: '+919000011009' },
    family: [{ relation: 'Spouse', name: 'Rina Demo-Bose', dob: '1989-04-14', dependent: true }],
    pfNominees: [{ name: 'Rina Demo-Bose', relation: 'Spouse', shareBp: 10000 }],
    education: [
      {
        level: 'post_graduate',
        qualification: 'MCom',
        institution: 'Example University',
        year: 2010,
      },
    ],
    experience: [],
  },
  {
    seat: 'POS-0011',
    code: null,
    joined: '2025-03-01',
    type: 'permanent',
    confirmed: null,
    phone: '+919000010011',
    dob: '1989-06-27',
    gender: 'male',
    marital: 'married',
    blood: null,
    surnameInitial: 'J',
    ids: { pan: true },
    bank: false,
    address: null,
    emergency: null,
    family: [],
    pfNominees: [],
    education: [],
    experience: [],
  },
  {
    seat: 'POS-0012',
    code: { entity: 'DHP', n: 1 },
    joined: '2025-02-10',
    type: 'permanent',
    confirmed: null,
    phone: '+919000010012',
    dob: '1996-01-18',
    gender: 'female',
    marital: 'single',
    blood: 'O+',
    surnameInitial: 'K',
    ids: { aadhaar: true, pan: true, uan: true },
    bank: true,
    address: {
      line1: '9 Demo Colony, Example Road',
      city: 'Ahmedabad',
      stateCode: 'GJ',
      pincode: '380015',
    },
    emergency: { name: 'Anil Demo-Kapoor', relation: 'Father', phone: '+919000011012' },
    family: [{ relation: 'Father', name: 'Anil Demo-Kapoor', dob: '1966-05-05', dependent: true }],
    pfNominees: [{ name: 'Anil Demo-Kapoor', relation: 'Father', shareBp: 10000 }],
    education: [
      {
        level: 'graduate',
        qualification: 'BE Civil',
        institution: 'Sample Institute of Technology',
        year: 2018,
      },
    ],
    experience: [],
  },
];

/** Aadhaar-shaped number whose check digit is found by trying 0 to 9 against core's checker. */
function inventedAadhaar(n: number): string {
  const base = `99990000${String(n).padStart(3, '0')}`.slice(0, 11);
  for (let digit = 0; digit <= 9; digit += 1) {
    const candidate = `${base}${digit}`;
    if (isValidSensitive('aadhaar', candidate)) return candidate;
  }
  throw new Error('no Verhoeff digit found');
}

function inventedValue(
  kind: 'aadhaar' | 'pan' | 'uan' | 'esic',
  index: number,
  initial: string,
): string {
  const running = String(index + 1).padStart(2, '0');
  switch (kind) {
    case 'aadhaar':
      return inventedAadhaar(index + 1);
    case 'pan':
      return `ZZZP${initial}${String(1000 + index).padStart(4, '0')}${String.fromCharCode(65 + (index % 26))}`;
    case 'uan':
      return `1000000000${running}`;
    case 'esic':
      return `00000000${running}`;
  }
}

export async function seedPeople(
  tx: Executor,
  orgId: string,
  seedId: SeedId,
  cipher: FieldCipher,
): Promise<void> {
  for (const [roleKey, list] of Object.entries(rolePermissionAdditions)) {
    for (const entry of list) {
      const [permission, limit] = typeof entry === 'string' ? [entry, null] : entry;
      await tx
        .insert(rolePermissions)
        .values({
          id: seedId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: seedId(`role:${roleKey}`),
          permission,
          scopeLimit: limit,
        })
        .onConflictDoNothing();
    }
  }
  for (const type of extraDocumentTypes) {
    await tx
      .insert(documentTypes)
      .values({
        id: seedId(`document-type:${type.key}`),
        orgId,
        key: type.key,
        name: type.name,
        allowedMediaTypes: [...type.allowedMediaTypes],
        maxSizeBytes: type.maxSizeBytes,
        expires: 'expires' in type ? type.expires : false,
        reminderLeadDays: 'reminderLeadDays' in type ? [...type.reminderLeadDays] : [],
        retentionDays: type.retentionDays,
      })
      .onConflictDoNothing();
  }
  for (const workflow of workflows) {
    const id = seedId(workflow.seedName);
    const [existing] = await tx
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (existing) continue;
    await insertWorkflowVersion(
      tx,
      orgId,
      {
        entityType: workflow.entityType,
        name: workflow.name,
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 48 }],
      },
      { id },
    );
  }

  const [identityType] = await tx
    .select()
    .from(documentTypes)
    .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.key, 'identity_proof')));
  const sealed = (kind: SensitiveKind, purpose: string, value: string) =>
    sealSensitive(cipher, { orgId, kind, purpose, value });

  const issued = { DHE: 0, DHP: 0 };
  for (const [index, person] of persons.entries()) {
    const personId = seedId(`person:${person.seat}`);
    const employmentId = seedId(`employment:${person.seat}`);
    // Phone numbers are invented: the +91 90000 1xxxx block.
    await tx
      .update(people)
      .set({ phone: person.phone })
      .where(and(eq(people.id, personId), sql`${people.phone} is null`));
    await tx
      .insert(personDetails)
      .values({
        id: seedId(`person-details:${person.seat}`),
        orgId,
        personId,
        dateOfBirth: person.dob,
        gender: person.gender,
        maritalStatus: person.marital,
        bloodGroup: person.blood,
        nationality: 'Indian',
      })
      .onConflictDoNothing();
    if (person.code)
      issued[person.code.entity] = Math.max(issued[person.code.entity], person.code.n);
    await tx
      .insert(employmentDetails)
      .values({
        id: seedId(`employment-details:${person.seat}`),
        orgId,
        employmentId,
        employeeCode: person.code
          ? `${person.code.entity}${String(person.code.n).padStart(4, '0')}`
          : null,
        dateOfJoining: person.joined,
        employmentType: person.type,
        confirmationDate: person.confirmed,
      })
      .onConflictDoNothing();
    if (person.address) {
      await tx
        .insert(personAddresses)
        .values({
          id: seedId(`address:${person.seat}:current`),
          orgId,
          personId,
          kind: 'current',
          ...person.address,
          effectiveFrom: EFFECTIVE_FROM,
        })
        .onConflictDoNothing();
    }
    if (person.emergency) {
      await tx
        .insert(emergencyContacts)
        .values({
          id: seedId(`emergency:${person.seat}`),
          orgId,
          personId,
          fullName: person.emergency.name,
          relation: person.emergency.relation,
          phone: person.emergency.phone,
          priority: 1,
        })
        .onConflictDoNothing();
    }
    for (const [n, member] of person.family.entries()) {
      await tx
        .insert(familyMembers)
        .values({
          id: seedId(`family:${person.seat}:${n}`),
          orgId,
          personId,
          relation: member.relation,
          fullName: member.name,
          dateOfBirth: member.dob,
          isDependent: member.dependent,
        })
        .onConflictDoNothing();
    }
    for (const [n, nominee] of person.pfNominees.entries()) {
      await tx
        .insert(nominees)
        .values({
          id: seedId(`nominee:${person.seat}:pf:${n}`),
          orgId,
          personId,
          nominationType: 'pf',
          fullName: nominee.name,
          relation: nominee.relation,
          shareBp: nominee.shareBp,
          effectiveFrom: EFFECTIVE_FROM,
        })
        .onConflictDoNothing();
    }
    for (const [n, row] of person.education.entries()) {
      await tx
        .insert(educationRecords)
        .values({
          id: seedId(`education:${person.seat}:${n}`),
          orgId,
          personId,
          level: row.level,
          qualification: row.qualification,
          institution: row.institution,
          yearOfPassing: row.year,
        })
        .onConflictDoNothing();
    }
    for (const [n, row] of person.experience.entries()) {
      await tx
        .insert(priorExperiences)
        .values({
          id: seedId(`experience:${person.seat}:${n}`),
          orgId,
          personId,
          employer: row.employer,
          designation: row.designation,
          fromDate: row.from,
          toDate: row.to,
        })
        .onConflictDoNothing();
    }

    let consentId: string | null = null;
    if (person.ids.aadhaar && identityType) {
      consentId = seedId(`consent:${person.seat}:identity_proof`);
      await tx
        .insert(documentConsents)
        .values({
          id: consentId,
          orgId,
          subjectUserId: personId,
          documentTypeId: identityType.id,
          purpose: identityType.consentPurpose ?? '',
          textVersion: identityType.consentTextVersion ?? 'v1',
          textSha256: 'demo-consent-text',
          acceptedAt: new Date('2024-04-01T10:00:00+05:30'),
          recordedBy: seedId('user:hradmin'),
        })
        .onConflictDoNothing();
    }
    for (const kind of ['aadhaar', 'pan', 'uan', 'esic'] as const) {
      if (!person.ids[kind]) continue;
      const value = await sealed(
        kind,
        'person_identifiers.value',
        inventedValue(kind, index, person.surnameInitial),
      );
      await tx
        .insert(personIdentifiers)
        .values({
          id: seedId(`identifier:${person.seat}:${kind}`),
          orgId,
          personId,
          kind,
          valueEnc: value.enc,
          valueBidx: value.bidx,
          valueLast4: value.last4,
          status: 'active',
          effectiveFrom: EFFECTIVE_FROM,
          consentId: kind === 'aadhaar' ? consentId : null,
        })
        .onConflictDoNothing();
    }
    if (person.bank) {
      const account = await sealed(
        'bank_account',
        'person_bank_accounts.account',
        `000555${String(100000 + index * 7919).slice(-6)}`,
      );
      await tx
        .insert(personBankAccounts)
        .values({
          id: seedId(`bank:person:${person.seat}`),
          orgId,
          personId,
          accountHolderName: `Account holder ${index + 1} (invented)`,
          bankName: 'Demo Bank (invented)',
          ifsc: 'DEMO0001234',
          accountType: 'savings',
          accountEnc: account.enc,
          accountBidx: account.bidx,
          accountLast4: account.last4,
          status: 'active',
          effectiveFrom: EFFECTIVE_FROM,
        })
        .onConflictDoNothing();
    }
  }

  // Keep the employee_code counters in step with the codes seeded above.
  for (const entity of ['DHE', 'DHP'] as const) {
    if (issued[entity] === 0) continue;
    await tx
      .insert(numberSequences)
      .values({
        id: seedId(`number-sequence:employee_code:${entity}`),
        orgId,
        legalEntityId: seedId(`entity:${entity}`),
        kind: 'employee_code',
        periodKey: 'all',
        lastValue: BigInt(issued[entity]),
      })
      .onConflictDoNothing();
  }
}
