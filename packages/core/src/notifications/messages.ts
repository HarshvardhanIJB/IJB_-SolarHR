/*
 * Translation catalogue for notification text. English at launch; events register their English
 * defaults here (see defineNotificationEvent). Org templates may hold literal text or a key.
 */

export const DEFAULT_LOCALE = 'en';

const catalogues = new Map<string, Map<string, string>>();

export function registerMessages(locale: string, messages: Record<string, string>): void {
  let catalogue = catalogues.get(locale);
  if (!catalogue) {
    catalogue = new Map();
    catalogues.set(locale, catalogue);
  }
  for (const [key, text] of Object.entries(messages)) catalogue.set(key, text);
}

/** Text for `key` in `locale`, falling back to English, or undefined when the key is unknown. */
export function lookupMessage(key: string, locale = DEFAULT_LOCALE): string | undefined {
  return catalogues.get(locale)?.get(key) ?? catalogues.get(DEFAULT_LOCALE)?.get(key);
}

/** Resolves text that may be a translation key (`notifications.…`) or literal text. */
export function resolveText(textOrKey: string, locale = DEFAULT_LOCALE): string {
  return lookupMessage(textOrKey, locale) ?? textOrKey;
}

/** Replaces `{{name}}` placeholders. Missing values render as an empty string. */
export function renderTemplate(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, (_match, name: string) => {
    const value = vars[name];
    return value === null || value === undefined ? '' : String(value);
  });
}
