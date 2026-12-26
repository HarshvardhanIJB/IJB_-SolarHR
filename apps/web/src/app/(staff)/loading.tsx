import { PageSkeleton } from '@solarhr/ui';
import { getTranslations } from 'next-intl/server';

export default async function Loading() {
  const t = await getTranslations('app');
  return <PageSkeleton kind="collection" label={t('loading')} />;
}
