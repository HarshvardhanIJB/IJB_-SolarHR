import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MatterWizard } from '../../../../../components/helpdesk/matter-wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('helpdesk.wizard');
  return { title: t('title') };
}

export default function Page() {
  return <MatterWizard />;
}
