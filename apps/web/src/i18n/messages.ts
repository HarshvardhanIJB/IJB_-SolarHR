import { uiMessages } from '@solarhr/ui';
import en from '../../messages/en';
import type { AppLocale } from './config';

/**
 * Message catalogue per locale. Each feature module owns one namespace file in
 * `messages/<locale>/<namespace>.json` and registers it in `messages/<locale>/index.ts`.
 * Design-system strings come from @solarhr/ui under the `ui` namespace.
 */
export const messages = {
  en: { ...en, ui: uiMessages.en },
} satisfies Record<AppLocale, unknown>;

export type Messages = (typeof messages)['en'];
