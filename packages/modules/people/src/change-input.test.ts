import { describe, expect, it } from 'vitest';
import { changeRequestInput } from './change-requests';
import { uniqueAs } from './unique';

const identifier = (kind: string, consent?: boolean) => ({
  section: 'identifier' as const,
  values: { kind, value: '234123412346' },
  ...(consent === undefined ? {} : { consent }),
});

describe('what a change request must carry', () => {
  it('has the consent for an Aadhaar number, whoever calls', () => {
    expect(changeRequestInput.safeParse(identifier('aadhaar')).success).toBe(false);
    expect(changeRequestInput.safeParse(identifier('aadhaar', false)).success).toBe(false);
    expect(changeRequestInput.safeParse(identifier('aadhaar', true)).success).toBe(true);
  });

  it('asks no consent for other identifiers or sections', () => {
    expect(changeRequestInput.safeParse(identifier('uan')).success).toBe(true);
    expect(changeRequestInput.safeParse({ section: 'details', values: {} }).success).toBe(true);
  });
});

describe('losing a race to a unique index', () => {
  const failed = (constraint: string) =>
    Object.assign(new Error('Failed query'), { cause: { code: '23505', constraint } });

  it('says what the check would have said', () => {
    expect(() => uniqueAs('one_uq', 'errors.x.pending')(failed('one_uq'))).toThrow(
      expect.objectContaining({ code: 'errors.x.pending' }),
    );
  });

  it('leaves every other failure as it is', () => {
    const other = failed('another_uq');
    expect(() => uniqueAs('one_uq', 'errors.x.pending')(other)).toThrow(other);
  });
});
