import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyTasksPage } from '../../../../../components/joining/my-tasks-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('joining.meta');
  return { title: t('tasks') };
}

export default function Page() {
  return <MyTasksPage />;
}
