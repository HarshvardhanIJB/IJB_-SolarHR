import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DeclareWizard } from '../../../../../../components/tax-declarations/declare-wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('taxDeclarations.wizard');
  return { title: t('title') };
}

export default function Page() {
  return <DeclareWizard />;
}
