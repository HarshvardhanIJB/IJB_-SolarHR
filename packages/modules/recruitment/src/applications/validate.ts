import { z } from 'zod';

/*
 * Pure checks for application data: phone numbers, e-mail masking and the answers a candidate
 * gives. Shared by the careers form (client) and the server.
 */

/** E.164 for an Indian mobile typed in the usual ways, or any number that starts with `+`. */
export function normalizePhone(input: string): string | null {
  const text = input.trim().replace(/[\s().-]/g, '');
  if (text.startsWith('+')) return /^\+[1-9]\d{7,14}$/.test(text) ? text : null;
  const digits = text.replace(/^0+/, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
  return null;
}

/** `+91 ••••• ••123`: the country code and the last three digits only. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 6) return '••••';
  const cc = phone.startsWith('+91') ? '+91 ' : '';
  return `${cc}••••• ••${digits.slice(-3)}`;
}

/** `a•••@example.com`: the first letter and the domain. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '••••';
  return `${email[0]}•••${email.slice(at)}`;
}

const years = z.number().min(0).max(60);

export const applicationAnswersSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    email: z.email().max(200).nullish(),
    totalExperienceYears: years,
    currentLocation: z.string().trim().min(2).max(120),
    noticePeriodDays: z.number().int().min(0).max(365),
    solarExperience: z.boolean(),
    solarExperienceYears: years.nullish(),
    experienceSummary: z.string().trim().max(1500).nullish(),
  })
  .superRefine((value, ctx) => {
    if (value.solarExperience) {
      if (value.solarExperienceYears == null) {
        ctx.addIssue({ code: 'custom', path: ['solarExperienceYears'], message: 'required' });
      } else if (value.solarExperienceYears > value.totalExperienceYears) {
        ctx.addIssue({ code: 'custom', path: ['solarExperienceYears'], message: 'exceedsTotal' });
      }
    }
  });
export type ApplicationAnswers = z.infer<typeof applicationAnswersSchema>;

/** Resume files the career page accepts (checked again against the file's bytes on the server). */
export const RESUME_MEDIA_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;
export const RESUME_MAX_BYTES = 5 * 1024 * 1024;
export const RESUME_DOCUMENT_TYPE = 'resume';
export const RESUME_OWNER_TYPE = 'recruitment.resume_upload';
