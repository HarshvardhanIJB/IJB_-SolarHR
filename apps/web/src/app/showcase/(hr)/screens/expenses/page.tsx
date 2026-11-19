import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { ExpensesScreen } from '../../../../../components/showcase/screens/expenses';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('expenses') };
}

export default function Page() {
  return (
    <Suspense>
      <ExpensesScreen />
    </Suspense>
  );
}
