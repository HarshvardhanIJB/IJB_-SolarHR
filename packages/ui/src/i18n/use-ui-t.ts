'use client';

import { useTranslations } from 'next-intl';

/** Translator for design-system strings (namespace `ui`, messages in ./en.json). */
export function useUiT() {
  return useTranslations('ui');
}
