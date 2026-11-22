import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RegisterPage } from '../../../../../../../components/period-close/register-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('periodClose.register');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RegisterPage periodId={id} />;
}
