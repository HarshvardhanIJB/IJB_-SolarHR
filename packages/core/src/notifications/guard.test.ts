import { describe, expect, it } from 'vitest';
import { defineNotificationEvent, effectiveChannels } from './events';
import { assertSafeVariables, findSensitiveValue, isSensitiveName } from './guard';
import { safeErrorText } from './delivery';
import { renderTemplate } from './messages';

describe('sensitive-value guard', () => {
  it('finds Aadhaar, PAN, bank numbers, OTP codes and salary figures', () => {
    expect(findSensitiveValue('Aadhaar 2345 6789 0123 on file')).toBe('aadhaar');
    expect(findSensitiveValue('PAN ABCDE1234F')).toBe('pan');
    expect(findSensitiveValue('Account 000111222333444')).toBe('bank_account');
    expect(findSensitiveValue('Your code is 482913')).toBe('otp');
    expect(findSensitiveValue('482913 is your OTP')).toBe('otp');
    expect(findSensitiveValue('Revised CTC ₹12,40,000')).toBe('salary');
  });

  it('lets ordinary text through', () => {
    for (const text of [
      'Travel claim REQ/DHE/26-27/0001 approved',
      'Leave from 12 Jan to 14 Jan',
      'Farhan Demo-Sheikh sent Travel claim back for changes.',
      'Step 2 of 3',
    ]) {
      expect(findSensitiveValue(text), text).toBeNull();
    }
  });

  // UUIDs whose last block is a letter (or letters) and then 9, 10 and 11 digits: on main the bank
  // pattern read those digits as an account number (about one offer link in sixty).
  const UUID_9 = '3f2b8c1e-5d4a-4c7b-9e2f-abc123456789';
  const UUID_10 = '7d0e4a92-1b3c-4e5f-8a6b-cd1234567890';
  const UUID_11 = 'c41f6b20-9a7e-4d13-b2c8-a12345678901';

  it('never reads a UUID, a link or a token as an identity or bank number', () => {
    for (const text of [
      UUID_9,
      UUID_10,
      UUID_11,
      `Your offer is ready: https://hr.example.test/candidate/offers/${UUID_11}`,
      `Open https://hr.example.test/candidate/offers/${UUID_10} to read it.`,
      `Open /candidate/offers/${UUID_9}.`,
      'Your interview: https://hr.example.test/candidate/interviews/123456789012',
      'See /staff/expenses/claims/987654321098765 for the details.',
      'Reference 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      'Token dGhpcyBpcyAxMjM0NTY3ODkwMTIgYmFzZTY0==',
      'Batch ref_123456789012 and REQ-123456789012 and A123456789012',
    ]) {
      expect(findSensitiveValue(text), text).toBeNull();
    }
  });

  it('still finds a real number in prose, at either end and before punctuation', () => {
    for (const [text, kind] of [
      ['A/c 123456789012', 'aadhaar'],
      ['account no. 12345678901234', 'bank_account'],
      ['1234 5678 9012', 'aadhaar'],
      ['Aadhaar: 1234-5678-9012', 'aadhaar'],
      ['123456789012345 is the account', 'bank_account'],
      ['Credit it to 123456789012345.', 'bank_account'],
      ['Accounts 123456789, 987654321', 'bank_account'],
      ['Pay into https://bank.example.test/pay?acct=12345678901234 today', 'bank_account'],
      // Bank details as people write them: beside the bank code, with a slash or a comma.
      ['12345678901234/HDFC0001234', 'bank_account'],
      ['Account 123456789012345/SBIN0001234', 'bank_account'],
      ['SBIN0001234/123456789012345', 'bank_account'],
      ['A/c:123456789012', 'aadhaar'],
      ['IFSC HDFC0001234, account 123456789012345', 'bank_account'],
    ] as const) {
      expect(findSensitiveValue(text), text).toBe(kind);
    }
  });

  it('refuses sensitive variable names and bigint values', () => {
    expect(isSensitiveName('panNumber')).toBe(true);
    expect(isSensitiveName('bank_account_no')).toBe(true);
    expect(isSensitiveName('accountNumber')).toBe(true);
    expect(isSensitiveName('salaryAmount')).toBe(true);
    expect(isSensitiveName('otp')).toBe(true);
    expect(isSensitiveName('company')).toBe(false);
    expect(isSensitiveName('title')).toBe(false);
    expect(() => assertSafeVariables({ title: 'ok', amount: 100n })).toThrow(/amount/);
    expect(() => assertSafeVariables({ note: 'PAN ABCDE1234F' })).toThrow(/note/);
  });

  it('never repeats the value in the error', () => {
    try {
      assertSafeVariables({ note: 'Aadhaar 2345 6789 0123' });
      expect.unreachable();
    } catch (error) {
      expect(String((error as Error).message)).not.toContain('2345');
    }
    expect(safeErrorText(new Error('rejected recipient 000111222333'))).toBe(
      '[redacted provider error]',
    );
  });

  it('refuses events that declare sensitive variables or undeclared placeholders', () => {
    expect(() =>
      defineNotificationEvent({
        key: 'test.guard.pan',
        variables: ['panNumber'],
        defaultChannels: ['in_app'],
        english: { title: 'x', body: '{{panNumber}}' },
      }),
    ).toThrow(/sensitive/);
    expect(() =>
      defineNotificationEvent({
        key: 'test.guard.placeholder',
        variables: ['title'],
        defaultChannels: ['in_app'],
        english: { title: '{{title}}', body: '{{other}}' },
      }),
    ).toThrow(/undeclared/);
  });
});

describe('channels and rendering', () => {
  const event = defineNotificationEvent({
    key: 'test.unit.channels',
    variables: ['title'],
    defaultChannels: ['in_app', 'email'],
    optionalChannels: ['sms'],
    mandatory: ['in_app'],
    english: { title: '{{title}}', body: 'Body {{title}}' },
  });

  it('applies preferences except on mandatory channels', () => {
    expect(effectiveChannels(event, new Map())).toEqual(['in_app', 'email']);
    expect(
      effectiveChannels(
        event,
        new Map([
          ['in_app', false],
          ['email', false],
          ['sms', true],
        ]),
      ),
    ).toEqual(['in_app', 'sms']);
  });

  it('renders placeholders', () => {
    expect(renderTemplate('Hi {{ name }}, {{missing}}!', { name: 'Asha' })).toBe('Hi Asha, !');
  });
});
