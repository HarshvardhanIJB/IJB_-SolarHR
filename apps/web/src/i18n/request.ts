import { getRequestConfig } from 'next-intl/server';
import { defaultLocale, timeZone, type AppLocale } from './config';
import { messages } from './messages';

// English only at launch. Not reading the request keeps every page statically renderable.
// When a second locale ships, resolve it here (user setting, cookie or Accept-Language) and
// list it in config.ts; callers do not change.
export default getRequestConfig(async () => {
  const locale: AppLocale = defaultLocale;
  return { locale, timeZone, messages: messages[locale] };
});
