import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.landing');
  return { title: t('candidateTitle') };
}

/** Placeholder landing for candidates. Later packages replace it with the portal home. */
export default async function Page() {
  const t = await getTranslations('auth.landing');
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-title-1 md:text-display">{t('candidateTitle')}</h1>
      <p className="text-headline font-normal text-text-2">{t('candidateBody')}</p>
    </section>
  );
}
