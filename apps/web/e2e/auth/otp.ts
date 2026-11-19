import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { OTP_FILE } from './env';

interface SentOtp {
  phoneNumber: string;
  code: string;
  purpose: 'verify' | 'password_reset';
  at: number;
}

async function sent(): Promise<SentOtp[]> {
  try {
    const text = await readFile(OTP_FILE, 'utf8');
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as SentOtp);
  } catch {
    return [];
  }
}

/** How many codes have been sent so far to `phone` for `purpose` (to wait for the next one). */
export async function otpCount(phone: string, purpose: SentOtp['purpose']): Promise<number> {
  return (await sent()).filter((m) => m.phoneNumber === phone && m.purpose === purpose).length;
}

/** The newest code sent to `phone`, waiting until more than `after` codes have been sent. */
export async function latestOtp(
  phone: string,
  purpose: SentOtp['purpose'],
  after = 0,
): Promise<string> {
  let code = '';
  await expect
    .poll(
      async () => {
        const all = (await sent()).filter((m) => m.phoneNumber === phone && m.purpose === purpose);
        code = all.at(-1)?.code ?? '';
        return all.length > after;
      },
      { message: `waiting for a ${purpose} code for ${phone}`, timeout: 15_000 },
    )
    .toBe(true);
  return code;
}

/** A code that is certainly wrong for `real`. */
export function wrongCodeFor(real: string): string {
  return real === '000000' ? '111111' : '000000';
}
