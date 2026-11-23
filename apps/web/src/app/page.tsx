import { getEnv } from '@solarhr/core';
import { Button, PortalShell } from '@solarhr/ui';
import { ArrowRight, Briefcase, Smartphone } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { HOME } from '../lib/route-access';
import { getServerSession } from '../lib/server-session';

/** Long labels wrap inside the button on a phone instead of touching its edges. */
const WRAP = 'h-auto min-h-12 whitespace-normal py-2 text-center';

/**
 * The front door. A signed-in person goes straight to their own home; a visitor gets a short welcome
 * with the three ways in. It reads no database data, so an anonymous visit costs nothing beyond the
 * session check. The design showcase stays at /showcase, as a quiet link at the foot.
 */
export default async function HomePage() {
  const session = await getServerSession();
  if (session) redirect(HOME[session.userType]);
  const t = await getTranslations('app');
  const th = await getTranslations('app.home');
  return (
    <PortalShell orgName={t('name')}>
      <div className="flex flex-col gap-8">
        <header className="flex flex-col gap-2">
          <h1 className="text-title-1 md:text-display">{t('name')}</h1>
          <p className="text-headline font-normal text-text-2">{th('welcome')}</p>
        </header>
        <nav aria-label={th('waysIn')} className="flex flex-col gap-3">
          <Button asChild variant="primary" size="lg" className={WRAP}>
            <Link href="/staff/sign-in" data-testid="home-staff">
              {th('staffSignIn')}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
          {getEnv().DEMO_MODE && (
            <p className="text-callout text-text-2" data-testid="home-demo-hint">
              {th('demoHint')}
            </p>
          )}
          <Button asChild size="lg" className={WRAP}>
            <Link href="/candidate/sign-in" data-testid="home-candidate">
              <Smartphone aria-hidden="true" />
              {th('candidateSignIn')}
            </Link>
          </Button>
          <Button asChild size="lg" className={WRAP}>
            <Link href="/careers" data-testid="home-careers">
              <Briefcase aria-hidden="true" />
              {th('openPositions')}
            </Link>
          </Button>
        </nav>
        <p className="text-callout text-text-2">
          <Link
            href="/showcase"
            className="underline underline-offset-2"
            data-testid="home-showcase"
          >
            {th('showcase')}
          </Link>
        </p>
      </div>
    </PortalShell>
  );
}
