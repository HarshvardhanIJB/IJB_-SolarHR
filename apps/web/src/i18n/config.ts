/**
 * Locales. English at launch. To add a language: add its code here, add `messages/<code>/`
 * with the same files as `messages/en/`, and register it in `src/i18n/messages.ts`.
 */
export const locales = ['en'] as const;
export type AppLocale = (typeof locales)[number];
export const defaultLocale: AppLocale = 'en';
/** All dates and times are shown in India Standard Time unless a user setting says otherwise. */
export const timeZone = 'Asia/Kolkata';
