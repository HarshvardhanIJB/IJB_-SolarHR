import { describe, expect, it } from 'vitest';
import { refusalKey } from './refusal-key';

describe('refusalKey', () => {
  it('reads the message service refusals', () => {
    expect(refusalKey('errors.pipeline.message.consentWithdrawn')).toBe('message.consentWithdrawn');
    expect(refusalKey('errors.pipeline.message.noAddress')).toBe('message.noAddress');
  });
  it('knows nothing of other codes', () => {
    expect(refusalKey('errors.interviews.badTime')).toBeNull();
    expect(refusalKey('')).toBeNull();
    expect(refusalKey(null)).toBeNull();
    expect(refusalKey(undefined)).toBeNull();
  });
});
