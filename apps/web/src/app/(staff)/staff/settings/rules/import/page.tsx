import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ImportFilePage } from '../../../../../../components/rules/import-file-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rules.transfer');
  return { title: t('title') };
}

export default function Page() {
  return <ImportFilePage />;
}
