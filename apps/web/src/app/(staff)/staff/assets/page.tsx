import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RegisterPage } from '../../../../components/assets/register-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('register') };
}

export default function Page() {
  return <RegisterPage />;
}
