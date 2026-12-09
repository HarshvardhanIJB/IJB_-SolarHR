import { describe, expect, it } from 'vitest';
import { fieldKeyOf, sameRecord } from './record-compare';

describe('whether the record still is what it was', () => {
  it('ignores key order and treats a missing value as empty', () => {
    expect(sameRecord({ city: 'Pune', line2: null }, { city: 'Pune' })).toBe(true);
    expect(sameRecord({ a: 1, b: [{ x: 'y', z: null }] }, { b: [{ x: 'y' }], a: 1 })).toBe(true);
  });

  it('sees a changed value, a removed entry and a reordered list', () => {
    expect(sameRecord({ phone: '9000000001' }, { phone: '9000000002' })).toBe(false);
    expect(sameRecord({ nominees: ['a', 'b'] }, { nominees: ['a'] })).toBe(false);
    expect(sameRecord({ nominees: ['a', 'b'] }, { nominees: ['b', 'a'] })).toBe(false);
    expect(sameRecord({ city: 'Pune' }, {})).toBe(false);
  });
});

describe('which part of the record a request is about', () => {
  it('is one per section or kind', () => {
    expect(fieldKeyOf('details', { phone: '1' })).toBe('details');
    expect(fieldKeyOf('address', { kind: 'current' })).toBe('address:current');
    expect(fieldKeyOf('family', { id: 'row-1', fullName: 'A' })).toBe('family:row-1');
    expect(fieldKeyOf('family', { remove: 'row-1' })).toBe('family:row-1');
  });

  it('is its own for each different new entry, and the same for the same one again', () => {
    const asha = { fullName: 'Asha Demo', relation: 'daughter' };
    expect(fieldKeyOf('family', asha)).toBe(
      fieldKeyOf('family', { relation: 'Daughter', fullName: 'ASHA DEMO' }),
    );
    expect(fieldKeyOf('family', asha)).not.toBe(
      fieldKeyOf('family', { ...asha, fullName: 'Ravi Demo' }),
    );
  });
});
