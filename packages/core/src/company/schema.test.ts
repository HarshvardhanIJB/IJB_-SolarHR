import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  documentTypeProposalSchema,
  entityProposalSchema,
  isRealDate,
  locationProposalSchema,
  registrationInput,
} from './schema';
import { maskRegistration } from './preview';

const id = randomUUID();
const messageOf = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.error?.issues.map((i) => i.message) ?? [];

describe('a change names only what it changes', () => {
  // Zod 4 runs the transform of a `nullish` field wrapped in `optional` even for an absent key,
  // which would turn "change the city" into "clear the address lines and the pincode".
  it('an entity change keeps only the keys that were given', () => {
    const parsed = entityProposalSchema.parse({ kind: 'update', entityId: id, city: 'Pune' });
    expect(Object.keys(parsed).sort()).toEqual(['city', 'entityId', 'kind']);
  });

  it('a location change keeps only the keys that were given', () => {
    const parsed = locationProposalSchema.parse({ kind: 'update', locationId: id, city: 'Pune' });
    expect(Object.keys(parsed).sort()).toEqual(['city', 'kind', 'locationId']);
  });

  it('a document type change keeps only the keys that were given', () => {
    const parsed = documentTypeProposalSchema.parse({
      kind: 'update',
      key: 'visitor_pass',
      name: 'Pass',
    });
    expect(Object.keys(parsed).sort()).toEqual(['key', 'kind', 'name']);
  });

  it('a null clears a field and an empty string is kept for the service to read as cleared', () => {
    const parsed = locationProposalSchema.parse({
      kind: 'update',
      locationId: id,
      addressLine2: null,
      pincode: null,
    });
    expect(parsed).toMatchObject({ addressLine2: null, pincode: null });
    expect('addressLine1' in parsed).toBe(false);
  });
});

describe('formats of the numbers a company enters', () => {
  const entity = {
    kind: 'create' as const,
    code: 'FMT',
    legalName: 'Format Test Private Limited',
    pan: 'ZZZZZ9999Z',
    addressLine1: '1 Test Road',
    city: 'Pune',
    stateCode: 'MH',
    pincode: '411001',
  };

  it('accepts a TAN, GSTIN, PF code, ESI code and CIN of the right shape', () => {
    const parsed = entityProposalSchema.parse({
      ...entity,
      cin: 'u12345mh2020ptc123456',
      registrations: [
        { kind: 'tan', registrationNumber: 'nagt00001a' },
        { kind: 'gst', stateCode: 'MH', registrationNumber: '27AAAAA1234A1Z5' },
        { kind: 'pf', registrationNumber: 'MHBAN1234567000' },
        { kind: 'esi', registrationNumber: '12345678901234567' },
      ],
    });
    expect(parsed.kind === 'create' && parsed.cin).toBe('U12345MH2020PTC123456');
    expect(parsed.kind === 'create' && parsed.registrations?.[0]?.registrationNumber).toBe(
      'NAGT00001A',
    );
  });

  it.each([
    ['tan', '12345', 'errors.company.badTan'],
    ['gst', '27AAAAA1234A1X5', 'errors.company.badGstin'],
    ['pf', 'MH-1', 'errors.company.badPfCode'],
    ['esi', '12345', 'errors.company.badEsiCode'],
  ] as const)(
    'refuses a %s that is not shaped like one, with its own message',
    (kind, number, code) => {
      const result = registrationInput.safeParse({ kind, registrationNumber: number });
      expect(messageOf(result)).toEqual([code]);
    },
  );

  it('refuses a CIN of the wrong shape', () => {
    const result = entityProposalSchema.safeParse({ ...entity, cin: 'not a cin' });
    expect(messageOf(result)).toContain('errors.company.badCin');
  });

  it('refuses a close date that is not a date (31 February)', () => {
    expect(isRealDate('2026-02-28')).toBe(true);
    expect(isRealDate('2026-02-31')).toBe(false);
    const result = entityProposalSchema.safeParse({
      kind: 'close',
      entityId: id,
      closedOn: '2026-02-31',
    });
    expect(messageOf(result)).toEqual(['errors.company.badDate']);
  });

  it('shows a GSTIN with the PAN inside it masked as a PAN is, and a TAN in full', () => {
    expect(maskRegistration('gst', '27AAAAA1234A1Z5')).toBe('27XXXXXX234A1Z5');
    expect(maskRegistration('tan', 'NAGT00001A')).toBe('NAGT00001A');
  });
});
