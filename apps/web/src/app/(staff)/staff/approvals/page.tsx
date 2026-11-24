import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { InboxPage } from '../../../../components/approvals/inbox-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('home.meta');
  return { title: t('approvals') };
}

export default function Page() {
  // The inbox keeps its tab, filter and open request in the address (useSearchParams).
  return (
    <Suspense>
      <InboxPage />
    </Suspense>
  );
}
