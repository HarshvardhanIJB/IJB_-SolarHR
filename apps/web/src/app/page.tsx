import { Button, LogoMark } from '@solarhr/ui';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { HealthStatus } from '../components/health-status';

export default function HomePage() {
  const t = useTranslations('app');
  return (
    <main className="mx-auto flex min-h-dvh max-w-(--container-reading) flex-col justify-center px-6 py-16">
      <LogoMark size={48} />
      <h1 className="mt-6 text-display">{t('name')}</h1>
      <p className="mt-2 text-title-2 font-normal text-text-2">{t('tagline')}</p>
      <HealthStatus />
      <div className="mt-8">
        <Button asChild variant="primary" size="lg">
          <Link href="/showcase">
            {t('openShowcase')}
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      </div>
    </main>
  );
}
