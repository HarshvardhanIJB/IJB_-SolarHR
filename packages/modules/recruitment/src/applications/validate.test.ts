import { describe, expect, it } from 'vitest';
import { slugify } from '../util-pure';
import { applicationAnswersSchema, maskEmail, maskPhone, normalizePhone } from './validate';

describe('phone numbers', () => {
  it('turns the usual ways of typing an Indian mobile into E.164', () => {
    expect(normalizePhone('90000 01234')).toBe('+919000001234');
    expect(normalizePhone('09000001234')).toBe('+919000001234');
    expect(normalizePhone('+91 90000-01234')).toBe('+919000001234');
    expect(normalizePhone('919000001234')).toBe('+919000001234');
    expect(normalizePhone('+44 7700 900123')).toBe('+447700900123');
  });

  it('refuses numbers that are not mobiles', () => {
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('5000001234')).toBeNull();
    expect(normalizePhone('+0123456789')).toBeNull();
    expect(normalizePhone('')).toBeNull();
  });

  it('masks all but the last three digits and the first letter of an e-mail', () => {
    expect(maskPhone('+919000001234')).toBe('+91 ••••• ••234');
    expect(maskPhone('+919000001234')).not.toContain('9000001');
    expect(maskEmail('chitra@example.test')).toBe('c•••@example.test');
    expect(maskEmail('nonsense')).toBe('••••');
  });
});

describe('application answers', () => {
  const ok = {
    fullName: 'Chitra Demo-Candidate',
    totalExperienceYears: 4.5,
    currentLocation: 'Pune',
    noticePeriodDays: 30,
    solarExperience: true,
    solarExperienceYears: 2,
  };

  it('accepts a complete answer set', () => {
    expect(applicationAnswersSchema.safeParse(ok).success).toBe(true);
    expect(
      applicationAnswersSchema.safeParse({
        ...ok,
        solarExperience: false,
        solarExperienceYears: null,
      }).success,
    ).toBe(true);
  });

  it('needs the solar years when the answer is yes, and not more than the total', () => {
    expect(applicationAnswersSchema.safeParse({ ...ok, solarExperienceYears: null }).success).toBe(
      false,
    );
    expect(applicationAnswersSchema.safeParse({ ...ok, solarExperienceYears: 9 }).success).toBe(
      false,
    );
  });

  it('keeps numbers in range', () => {
    expect(applicationAnswersSchema.safeParse({ ...ok, totalExperienceYears: -1 }).success).toBe(
      false,
    );
    expect(applicationAnswersSchema.safeParse({ ...ok, noticePeriodDays: 400 }).success).toBe(
      false,
    );
    expect(applicationAnswersSchema.safeParse({ ...ok, email: 'not-an-email' }).success).toBe(
      false,
    );
  });
});

describe('slugs', () => {
  it('are readable ASCII', () => {
    expect(slugify('Senior Design Engineer')).toBe('senior-design-engineer');
    expect(slugify('Health, Safety & Environment Officer')).toBe(
      'health-safety-and-environment-officer',
    );
    expect(slugify('  ***  ')).toBe('opening');
    expect(slugify('Ünïcode Engineer')).toBe('unicode-engineer');
    expect(slugify('x'.repeat(200)).length).toBeLessThanOrEqual(60);
  });
});
