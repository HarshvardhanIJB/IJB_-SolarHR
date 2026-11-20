import { expect, type BrowserContext } from '@playwright/test';
import { clearPhoneRateLimit } from '../auth/db';
import { latestOtp, otpCount } from '../auth/otp';

/** Signs a candidate in through the API (phone code), so a context starts as a verified candidate. */
export async function signInCandidate(
  context: BrowserContext,
  baseURL: string,
  nationalNumber: string,
  options: { fixedPhone?: boolean } = {},
): Promise<string> {
  const phone = `+91${nationalNumber}`;
  if (options.fixedPhone) await clearPhoneRateLimit(phone);
  const before = await otpCount(phone, 'verify');
  const headers = { origin: baseURL };
  const send = await context.request.post('/api/auth/phone-number/send-otp', {
    headers,
    data: { phoneNumber: phone },
  });
  expect(send.ok()).toBe(true);
  const code = await latestOtp(phone, 'verify', before);
  const verify = await context.request.post('/api/auth/phone-number/verify', {
    headers,
    data: { phoneNumber: phone, code },
  });
  expect(verify.ok()).toBe(true);
  return phone;
}
