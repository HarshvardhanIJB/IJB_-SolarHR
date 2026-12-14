import { describe, expect, it } from 'vitest';
import { TEST_PHONE_COUNT, testPhoneAt } from './testing';

/*
 * The test-phone guarantee (core/testing.ts): any two at least three digits apart; none equal or one
 * digit away from a seeded or fixed test phone. "One digit away" is recruitment's near-duplicate rule,
 * copied here because core cannot import a module; keep it in step with `phoneTypo` in
 * recruitment/src/candidates/matching.ts.
 */
const digitsOf = (phone: string) => phone.replace(/\D/g, '');
function phoneTypo(a: string, b: string): boolean {
  const x = digitsOf(a).slice(-10);
  const y = digitsOf(b).slice(-10);
  if (x.length !== 10 || y.length !== 10 || x === y) return false;
  let wrong = 0;
  for (let i = 0; i < 10; i += 1) if (x[i] !== y[i]) wrong += 1;
  return wrong === 1;
}

const apart = (a: string, b: string) => {
  const x = digitsOf(a).slice(-10);
  const y = digitsOf(b).slice(-10);
  let n = 0;
  for (let i = 0; i < 10; i += 1) if (x[i] !== y[i]) n += 1;
  return n;
};

/** Every number one digit away from this one (the ten digits after +91). */
function neighbours(phone: string): string[] {
  const ten = digitsOf(phone).slice(-10);
  const out: string[] = [];
  for (let i = 0; i < 10; i += 1)
    for (const digit of '0123456789')
      if (digit !== ten[i]) out.push(`+91${ten.slice(0, i)}${digit}${ten.slice(i + 1)}`);
  return out;
}

const all = Array.from({ length: TEST_PHONE_COUNT }, (_, n) => testPhoneAt(n));
const issued = new Set(all);

/** Every phone the seeds can hold: staff +91 90000 00nnn, people 10nnn, emergency contacts 11nnn. */
const seeded = [
  ...Array.from({ length: 999 }, (_, i) => `+919000000${String(i + 1).padStart(3, '0')}`),
  ...Array.from({ length: 999 }, (_, i) => `+919000010${String(i + 1).padStart(3, '0')}`),
  ...Array.from({ length: 999 }, (_, i) => `+919000011${String(i + 1).padStart(3, '0')}`),
];

/**
 * The tests' fixed phones are +91 90000 then 2 to 7 then four digits (interviews 2xxxx to 4xxxx,
 * offers 6xxxx, onboarding 7xxxx and so on): every one of that shape.
 */
const fixedShape = Array.from(
  { length: 60000 },
  (_, i) => `+9190000${2 + Math.floor(i / 10000)}${String(i % 10000).padStart(4, '0')}`,
);

/** How many numbers of the list are equal or one digit away from an issued one. */
const nearIssued = (phones: readonly string[]) => {
  let found = 0;
  for (const phone of phones) {
    if (issued.has(phone)) found += 1;
    for (const near of neighbours(phone)) if (issued.has(near)) found += 1;
  }
  return found;
};

describe('test phones', () => {
  it('are ten digits after +91 in the invented +91 9000 8/9 block, and there are a few hundred', () => {
    for (const phone of all) expect(phone).toMatch(/^\+919000[89]{2}\d{4}$/);
    expect(TEST_PHONE_COUNT).toBeGreaterThan(300);
    expect(() => testPhoneAt(TEST_PHONE_COUNT)).toThrow();
    expect(() => testPhoneAt(-1)).toThrow();
    expect(() => testPhoneAt(1.5)).toThrow();
  });

  it('never repeat, and any two are at least three digits apart', () => {
    expect(issued.size).toBe(TEST_PHONE_COUNT);
    let closest = 10;
    for (let i = 0; i < all.length; i += 1)
      for (let j = i + 1; j < all.length; j += 1)
        closest = Math.min(closest, apart(all[i]!, all[j]!));
    expect(closest).toBe(3);
  });

  it('are never near each other by the product rule, and a number one digit off one is near no other', () => {
    let near = 0;
    for (let i = 0; i < all.length; i += 1)
      for (let j = i + 1; j < all.length; j += 1) if (phoneTypo(all[i]!, all[j]!)) near += 1;
    expect(near).toBe(0);
    // What the pipeline test does: the last digit of a helper's number plus one.
    let alsoNearAnother = 0;
    for (const phone of all) {
      const typo = phone.slice(0, -1) + ((Number(phone.slice(-1)) + 1) % 10);
      expect(phoneTypo(typo, phone)).toBe(true);
      for (const other of all) if (other !== phone && phoneTypo(typo, other)) alsoNearAnother += 1;
    }
    expect(alsoNearAnother).toBe(0);
    // The rule is the one that flagged the counter's consecutive numbers.
    expect(phoneTypo('+919000090001', '+919000090002')).toBe(true);
  });

  it('are never equal or near to a seeded phone', () => {
    expect(seeded).toContain('+919000000101');
    expect(seeded).toContain('+919000010012');
    expect(seeded).toContain('+919000011012');
    expect(nearIssued(seeded)).toBe(0);
  });

  it('are never equal or near to a fixed test phone of the packages', () => {
    for (const fixed of ['+919000020001', '+919000044501', '+919000066611', '+919000077714'])
      expect(fixedShape).toContain(fixed);
    expect(nearIssued(fixedShape)).toBe(0);
  });
});
