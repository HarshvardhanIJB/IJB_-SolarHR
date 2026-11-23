'use client';

import { Banner } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

/** Demo mode: the phone code shown on the screen itself, clearly marked, because nothing is sent. */
export function DemoCodeNotice({ code }: { code: string | null }) {
  const t = useTranslations('demo.code');
  if (!code) return null;
  return (
    <div data-demo-code-notice>
      <Banner tone="warning" title={t('label')}>
        {t('text')} <strong className="num text-headline">{code}</strong>
      </Banner>
    </div>
  );
}
