import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** File the web server's test-only OTP sender appends to (see src/server/test-otp-sender.ts). */
export const OTP_FILE = process.env.SOLARHR_E2E_OTP_FILE ?? join(tmpdir(), 'solarhr-e2e-otp.jsonl');
