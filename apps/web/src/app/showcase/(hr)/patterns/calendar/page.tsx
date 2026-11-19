import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CalendarPattern } from '../../../../../components/showcase/patterns/calendar';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.patterns.calendar');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <CalendarPattern />
    </Suspense>
  );
}
