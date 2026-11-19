import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Foundations } from '../../../components/showcase/foundations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.foundations');
  return { title: t('title') };
}

export default function ShowcaseIndex() {
  return <Foundations />;
}
