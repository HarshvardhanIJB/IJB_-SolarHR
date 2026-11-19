import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFileOtpSender, TEST_OTP_FILE_ENV, testOtpSenderFromEnv } from './test-otp-sender';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'solarhr-otp-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('test-only OTP sender', () => {
  it('is off unless the environment variable names a file', () => {
    expect(testOtpSenderFromEnv('development', {})).toBeUndefined();
    expect(testOtpSenderFromEnv('test', { [TEST_OTP_FILE_ENV]: '' })).toBeUndefined();
  });

  it('cannot be enabled in production, however it is asked for', () => {
    expect(() => testOtpSenderFromEnv('production', { [TEST_OTP_FILE_ENV]: '/tmp/otp' })).toThrow(
      /cannot run in production/,
    );
    expect(() => createFileOtpSender('/tmp/otp', 'production')).toThrow(/cannot run in production/);
  });

  it('is flagged development-only so createAuth refuses it in production too', () => {
    expect(createFileOtpSender('/tmp/otp', 'development').developmentOnly).toBe(true);
  });

  it('appends one JSON line per message outside production', async () => {
    const file = join(dir, 'otp.jsonl');
    const sender = testOtpSenderFromEnv('development', { [TEST_OTP_FILE_ENV]: file });
    await sender?.send({ phoneNumber: '+919000000999', code: '123456', purpose: 'verify' });
    await sender?.send({ phoneNumber: '+919000000999', code: '654321', purpose: 'password_reset' });
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] ?? '')).toMatchObject({
      phoneNumber: '+919000000999',
      code: '654321',
      purpose: 'password_reset',
    });
  });
});
