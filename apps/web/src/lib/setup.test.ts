import { beforeEach, describe, expect, it } from 'vitest';
import { checkSetupCode, resetSetupAttempts, setupFailureLine } from './setup';

const CODE = 'a-setup-code-of-at-least-thirty-two-characters';

describe('setup code', () => {
  beforeEach(() => resetSetupAttempts());

  it('lets the right code through even after many wrong ones', () => {
    for (let i = 0; i < 25; i += 1) checkSetupCode(`guess ${i}`, CODE, 1_000);
    expect(checkSetupCode('another guess', CODE, 1_000)).toBe('rate-limited');
    expect(checkSetupCode(CODE, CODE, 1_000)).toBe('ok');
  });

  it('counts only wrong codes, ten in fifteen minutes', () => {
    for (let i = 0; i < 9; i += 1)
      expect(checkSetupCode(`guess ${i}`, CODE, 1_000)).toBe('wrong-code');
    expect(checkSetupCode(CODE, CODE, 1_000)).toBe('ok');
    expect(checkSetupCode('tenth', CODE, 1_000)).toBe('wrong-code');
    expect(checkSetupCode('eleventh', CODE, 1_000)).toBe('rate-limited');
    expect(checkSetupCode('later', CODE, 1_000 + 16 * 60_000)).toBe('wrong-code');
  });

  it('refuses every code when none is configured', () => {
    expect(checkSetupCode(CODE, undefined, 1_000)).toBe('wrong-code');
  });
});

describe('a failed setup in the log', () => {
  it('names the error code only, never the query or its parameters', () => {
    const error = Object.assign(
      new Error(
        'Failed query: insert into "legal_entities" ... params: v1.sealed-pan,4821,$argon2...',
      ),
      { cause: { code: '23505', message: 'duplicate key value' } },
    );
    const line = setupFailureLine(error);
    expect(line).toBe('[setup] failed (23505); nothing was created');
    expect(line).not.toMatch(/params|sealed|argon|legal_entities/);
    expect(setupFailureLine('weird')).toBe('[setup] failed (error); nothing was created');
  });
});
