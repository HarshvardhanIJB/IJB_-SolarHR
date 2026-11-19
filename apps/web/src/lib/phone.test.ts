import { describe, expect, it } from 'vitest';
import { formatPhone, toE164 } from './phone';

describe('toE164', () => {
  it.each([
    ['98765 43210', '+919876543210'],
    ['9876543210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['+91 98765-43210', '+919876543210'],
    ['(+91) 98765 43210', '+919876543210'],
    ['+14155552671', '+14155552671'],
    ['+44 20 7946 0958', '+442079460958'],
  ])('%s → %s', (input, expected) => expect(toE164(input)).toBe(expected));

  it.each(['', '12345', '5876543210', '98765 4321', '+0123456789', '+12', 'abcdefghij', '+91abc'])(
    'rejects %j',
    (input) => expect(toE164(input)).toBeNull(),
  );
});

describe('formatPhone', () => {
  it('groups Indian numbers', () => expect(formatPhone('+919876543210')).toBe('+91 98765 43210'));
  it('leaves others alone', () => expect(formatPhone('+14155552671')).toBe('+14155552671'));
});
