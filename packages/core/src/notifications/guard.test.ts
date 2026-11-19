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
