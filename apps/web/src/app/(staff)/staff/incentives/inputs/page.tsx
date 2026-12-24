import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { InputsPage } from '../../../../../components/incentives/inputs-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incentives.inputs');
  return { title: t('title') };
}

export default function Page() {
  return <InputsPage />;
}
