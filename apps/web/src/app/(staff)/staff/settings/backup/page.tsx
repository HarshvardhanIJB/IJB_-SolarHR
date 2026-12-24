import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BackupPage } from '../../../../../components/backup/backup-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('backup.page');
  return { title: t('title') };
}

export default function Page() {
  return <BackupPage />;
}
