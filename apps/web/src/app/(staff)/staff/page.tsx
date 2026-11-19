import { Card, Page, PageHeader } from '@solarhr/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { getServerSession } from '../../../lib/server-session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.landing');
  return { title: t('navHome') };
}

/** Placeholder landing for staff. Later packages replace it with the real home. */
export default async function StaffHome() {
  const t = await getTranslations('auth.landing');
  const session = await getServerSession();
  return (
    <Page>
      <PageHeader
        title={t('staffTitle', { name: session?.name ?? '' })}
        subtitle={t('staffSubtitle')}
      />
      <Card>
        <p className="text-body text-text-2">{t('staffPlaceholder')}</p>
      </Card>
    </Page>
  );
}
