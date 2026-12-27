import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OvertimeSettingPage } from '../../../../../components/company/overtime-setting-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('company.nav');
  return { title: t('overtime') };
}

export default function Page() {
  return <OvertimeSettingPage />;
}
