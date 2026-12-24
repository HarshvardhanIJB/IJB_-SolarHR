import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RegisterPage } from '../../../../../components/petty-cash/register-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pettyCash.register');
  return { title: t('title') };
}

export default function Page() {
  return <RegisterPage />;
}
