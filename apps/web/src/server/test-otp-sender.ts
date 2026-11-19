import { appendFile } from 'node:fs/promises';
import type { OtpMessage, OtpSender } from '@solarhr/core';

/*
 * TEST ONLY. Lets browser tests read the one-time codes the server "sends", by appending each
 * message as one JSON line to a file. Enabled only when SOLARHR_E2E_OTP_FILE names that file, and
 * impossible in production: both functions throw when NODE_ENV is production, and the sender is
 * flagged `developmentOnly`, which createAuth() also refuses in production.
 * (Read from process.env here on purpose: this is a test hook, not application configuration.)
 */

export const TEST_OTP_FILE_ENV = 'SOLARHR_E2E_OTP_FILE';

export function createFileOtpSender(file: string, nodeEnv: string): OtpSender {
  if (nodeEnv === 'production') {
    throw new Error('The file OTP sender is for tests and cannot run in production.');
  }
  return {
    developmentOnly: true,
    async send(message: OtpMessage) {
      await appendFile(file, `${JSON.stringify({ ...message, at: Date.now() })}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    },
  };
}

/**
 * The file sender when SOLARHR_E2E_OTP_FILE is set, otherwise undefined. Setting the variable in
 * production is a configuration error and throws instead of being ignored.
 */
export function testOtpSenderFromEnv(
  nodeEnv: string,
  source: Record<string, string | undefined> = process.env,
): OtpSender | undefined {
  const file = source[TEST_OTP_FILE_ENV];
  if (!file) return undefined;
  return createFileOtpSender(file, nodeEnv);
}
