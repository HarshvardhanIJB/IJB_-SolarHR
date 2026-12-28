import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DevicesPage } from '../../../../../components/attendance/devices-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('attendance.devices');
  return { title: t('title') };
}

export default function Page() {
  return <DevicesPage />;
}
