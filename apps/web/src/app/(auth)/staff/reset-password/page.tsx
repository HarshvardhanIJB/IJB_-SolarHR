import { defaultAuthPolicy } from '@solarhr/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ResetPasswordFlow } from '../../../../components/auth/reset-password-flow';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.reset');
  return { title: t('title') };
}

export default function Page() {
  // The length rule is the server's own policy, read here so the screen never drifts from it.
  return <ResetPasswordFlow minLength={defaultAuthPolicy.minPasswordLength} />;
}
