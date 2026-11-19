'use client';

import { Banner } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { AuthErrorKey } from '../../lib/auth-errors';

/** A server-side failure, in friendly words, announced to screen readers. Never shows raw error text. */
export function AuthError({ error }: { error: AuthErrorKey | null }) {
  const t = useTranslations('auth.errors');
  if (!error) return null;
  return <Banner tone="negative" title={t(error)} />;
}
