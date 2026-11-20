import { describe, expect, it } from 'vitest';
import {
  duplicateSuggestion,
  isSameCandidate,
  looseEmail,
  nameSimilarity,
  normalizeName,
  orderedPair,
} from './matching';

describe('names', () => {
  it('normalises case, accents, punctuation and honorifics', () => {
    expect(normalizeName('  Dr. ÁNIL  K. Rao ')).toBe('anil k rao');
    expect(nameSimilarity('Anil Rao', 'rao anil')).toBe(1);
    expect(nameSimilarity('Meera Iyer', 'Meera Iyers')).toBeGreaterThan(0.85);
    expect(nameSimilarity('Meera Iyer', 'Rahul Sharma')).toBeLessThan(0.3);
    expect(nameSimilarity('', 'x')).toBe(0);
  });
});

describe('same candidate', () => {
  it('matches an exact phone or e-mail', () => {
    expect(
      isSameCandidate(
        { fullName: 'A', phone: '+919000000001' },
        { fullName: 'B', phone: '+919000000001' },
      ),
    ).toBe(true);
    expect(
      isSameCandidate(
        { fullName: 'A', email: 'A@Example.com' },
        { fullName: 'B', email: 'a@example.com' },
      ),
    ).toBe(true);
    expect(
      isSameCandidate(
        { fullName: 'A', phone: '+919000000001' },
        { fullName: 'A', phone: '+919000000002' },
      ),
    ).toBe(false);
    expect(isSameCandidate({ fullName: 'A' }, { fullName: 'A' })).toBe(false);
  });
});

describe('possible duplicates', () => {
  const base = {
    fullName: 'Meera Iyer',
    phone: '+919000000001',
    email: 'meera.iyer@example.com',
    location: 'Pune',
  };
  it('flags an e-mail written with dots, a plus tag or the other Gmail domain', () => {
    expect(looseEmail('m.eera+jobs@googlemail.com')).toBe('meera@gmail.com');
    expect(
      duplicateSuggestion(base, {
        ...base,
        phone: '+919000000009',
        email: 'meeraiyer@example.com',
      }),
    ).toEqual({
      score: 90,
      reason: 'emailVariant',
    });
  });
  it('flags a phone number with one wrong digit and a similar name', () => {
    expect(
      duplicateSuggestion(base, {
        fullName: 'Meera Iyer',
        phone: '+919000000002',
        email: 'other@mail.test',
      }),
    ).toEqual({ score: 85, reason: 'phoneTypo' });
    expect(
      duplicateSuggestion(base, {
        fullName: 'Totally Different',
        phone: '+919000000002',
        email: 'x@mail.test',
      }),
    ).toBeNull();
  });
  it('flags the same name in the same place with other contact details', () => {
    expect(
      duplicateSuggestion(base, {
        fullName: 'iyer meera',
        phone: '+919111111111',
        email: 'zz@mail.test',
        location: 'pune',
      }),
    ).toEqual({ score: 80, reason: 'nameLocation' });
  });
  it('does not flag the same name alone, or an exact match', () => {
    expect(
      duplicateSuggestion(base, {
        fullName: 'Meera Iyer',
        phone: '+919111111111',
        email: 'zz@mail.test',
        location: 'Surat',
      }),
    ).toBeNull();
    expect(duplicateSuggestion(base, { ...base })).toBeNull();
  });
  it('orders a pair', () => {
    expect(orderedPair('b', 'a')).toEqual(['a', 'b']);
  });
});
