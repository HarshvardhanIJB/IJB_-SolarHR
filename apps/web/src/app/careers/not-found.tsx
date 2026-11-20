import { Button } from '@solarhr/ui';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

export default async function NotFound() {
  const t = await getTranslations('hiring.careers.job');
  return (
    <section className="mx-auto flex max-w-xl flex-col items-start gap-4">
      <h1 className="text-title-1">{t('missingTitle')}</h1>
      <p className="text-headline font-normal text-text-2">{t('missingBody')}</p>
      <Button asChild variant="primary">
        <Link href="/careers">{t('seeAll')}</Link>
      </Button>
    </section>
  );
}
