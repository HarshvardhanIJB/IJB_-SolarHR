import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MattersPage } from '../../../../components/helpdesk/matters-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('helpdesk.confidential');
  return { title: t('title') };
}

export default function Page() {
  return <MattersPage />;
}
