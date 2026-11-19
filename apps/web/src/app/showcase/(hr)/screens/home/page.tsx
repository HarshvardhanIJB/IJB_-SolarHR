import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { HomeScreen } from '../../../../../components/showcase/screens/home';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('home') };
}

export default function Page() {
  return (
    <Suspense>
      <HomeScreen />
    </Suspense>
  );
}
