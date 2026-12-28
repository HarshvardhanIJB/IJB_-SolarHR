import { describe, expect, it } from 'vitest';
import { voucherValues } from './read-values';

describe('what a voucher takes from a reading', () => {
  it('is nothing when nothing it has a field for was read with confidence', () => {
    expect(voucherValues({}, ['MEALS'])).toBeNull();
    expect(voucherValues({ gstin: '27AABCD1234E1Z5' }, ['MEALS'])).toBeNull();
    expect(voucherValues({ categoryCode: 'LODGING' }, ['MEALS'])).toBeNull();
  });

  it('is the values the form has, with a category only if the form lists it', () => {
    expect(
      voucherValues({ vendor: 'Demo Cafe', categoryCode: 'LODGING' }, ['MEALS']),
    ).toMatchObject({ vendor: 'Demo Cafe', categoryCode: undefined });
  });
});
