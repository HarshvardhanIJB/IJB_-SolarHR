import { describe, expect, it } from 'vitest';
import {
  buildFormData,
  fingerprint,
  formDate,
  FORM_FIELDS,
  FORM_BODIES,
  type FormKind,
  type FormSource,
} from './forms';

const source: FormSource = {
  person: {
    fullName: 'Asha Demo-Joiner',
    relativeName: 'Ravi Demo-Joiner',
    relativeRelation: 'Father',
    dateOfBirth: '1996-03-09',
    gender: 'female',
    maritalStatus: 'married',
    address: '12 Demo Lane, Pune 411001',
    dateOfJoining: '2026-12-15',
    mobile: '+919000000001',
    email: 'asha@example.test',
  },
  uan: '100000000001',
  esicNumber: null,
  pf: {
    previousMember: true,
    previousAccount: 'MHBAN00000000001',
    previousEstablishment: 'Demo Earlier Works',
    dateOfLeaving: '2026-06-30',
    schemeCertificateNo: null,
    pensionWithdrawn: false,
    internationalWorker: false,
    country: null,
  },
  passport: null,
  pfNominees: [
    {
      fullName: 'Ravi Demo-Joiner',
      relation: 'father',
      dateOfBirth: '1960-01-01',
      shareBp: 6000,
      guardianName: null,
      guardianRelation: null,
    },
    {
      fullName: 'Mini Demo-Joiner',
      relation: 'child',
      dateOfBirth: '2020-05-05',
      shareBp: 4000,
      guardianName: 'Ravi Demo-Joiner',
      guardianRelation: 'father',
    },
  ],
  gratuityNominees: [
    {
      fullName: 'Ravi Demo-Joiner',
      relation: 'father',
      dateOfBirth: null,
      shareBp: 10000,
      guardianName: null,
      guardianRelation: null,
    },
  ],
  pensionMembers: [
    {
      fullName: 'Ravi Demo-Joiner',
      relation: 'father',
      dateOfBirth: '1960-01-01',
      residingWithMember: null,
      residence: null,
    },
  ],
  esiMembers: [
    {
      fullName: 'Mini Demo-Joiner',
      relation: 'child',
      dateOfBirth: '2020-05-05',
      residingWithMember: true,
      residence: 'Pune',
    },
  ],
  previousEmployer: null,
  signedOn: '2026-12-01',
};

const kinds = Object.keys(FORM_FIELDS) as FormKind[];

describe('statutory form data', () => {
  it('writes dates in words', () => {
    expect(formDate('2026-12-01')).toBe('1 December 2026');
    expect(formDate(null)).toBe('—');
  });

  it('gives every declared field of every form a value, and nothing else', () => {
    for (const kind of kinds) {
      const data = buildFormData(kind, source);
      expect(Object.keys(data).sort(), kind).toEqual(FORM_FIELDS[kind].map((f) => f.key).sort());
      for (const [key, value] of Object.entries(data))
        expect(value, `${kind}.${key}`).not.toBeUndefined();
    }
  });

  it('uses only declared fields in each template body', () => {
    for (const kind of kinds) {
      const used = [...FORM_BODIES[kind].matchAll(/\{\{([A-Za-z0-9_@]+)\}\}/g)].map((m) => m[1]!);
      const declared = new Set(FORM_FIELDS[kind].map((f) => f.key));
      for (const key of used) {
        if (key.startsWith('@')) continue;
        expect(declared.has(key), `${kind}: {{${key}}}`).toBe(true);
      }
    }
  });

  it('prints nominee shares that total 100 %, one line per nominee, with the guardian of a minor', () => {
    const data = buildFormData('pf_nomination', source);
    expect(String(data.nomineeShares).split('\n')).toEqual(['60.00', '40.00']);
    expect(String(data.nomineeGuardians).split('\n')).toEqual(['—', 'Ravi Demo-Joiner (father)']);
    expect(String(data.nomineeNames).split('\n')).toHaveLength(2);
  });

  it('keeps passport details out of a form for someone who is not an international worker', () => {
    const data = buildFormData('pf_declaration', {
      ...source,
      passport: { number: 'Z1234567', expiryDate: '2030-01-01' },
    });
    expect(data.passportNumber).toBe('—');
    const intl = buildFormData('pf_declaration', {
      ...source,
      pf: { ...source.pf!, internationalWorker: true, country: 'Nepal' },
      passport: { number: 'Z1234567', expiryDate: '2030-01-01' },
    });
    expect(intl.passportNumber).toBe('Z1234567');
    expect(intl.country).toBe('Nepal');
  });

  it('fingerprints the data: the same data the same way, any change differently', () => {
    const a = buildFormData('gratuity_nomination', source);
    expect(fingerprint(a)).toBe(fingerprint({ ...a }));
    expect(fingerprint(a)).not.toBe(fingerprint({ ...a, nomineeShares: '99.99' }));
  });
});
