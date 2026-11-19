/**
 * Mobile numbers typed by people → the E.164 form the auth API expects.
 * Indian numbers (10 digits starting 6–9, with or without +91, 91 or 0) need no prefix; any other
 * country is entered with a leading + and its country code.
 */
const INDIA_NATIONAL = /^[6-9]\d{9}$/;
const INTERNATIONAL = /^[1-9]\d{7,14}$/;

export function toE164(input: string): string | null {
  const compact = input.trim().replace(/[\s\-().]/g, '');
  if (compact.startsWith('+')) {
    const digits = compact.slice(1);
    return /^\d+$/.test(digits) && INTERNATIONAL.test(digits) ? `+${digits}` : null;
  }
  if (!/^\d+$/.test(compact)) return null;
  let national = compact;
  if (national.length === 12 && national.startsWith('91')) national = national.slice(2);
  else if (national.length === 11 && national.startsWith('0')) national = national.slice(1);
  return INDIA_NATIONAL.test(national) ? `+91${national}` : null;
}

/** Readable form for confirmation text: +91 98765 43210. Other countries are shown as typed. */
export function formatPhone(e164: string): string {
  const match = /^\+91(\d{5})(\d{5})$/.exec(e164);
  return match ? `+91 ${match[1]} ${match[2]}` : e164;
}
