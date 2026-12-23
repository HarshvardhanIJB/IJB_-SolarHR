import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { FaqPage } from '../../../../../components/helpdesk/faq-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('helpdesk.faq');
  return { title: t('title') };
}

export default function Page() {
  return <FaqPage />;
}
