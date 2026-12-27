'use client';

import { Banner, Button, Field, Input } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { AuthFrame } from '../auth/auth-frame';

/** Password step in front of the hosted dev site. A native form post, so it needs no JavaScript. */
export function SitePasswordForm({ next, failed }: { next: string; failed: boolean }) {
  const t = useTranslations('demo.sitePassword');
  return (
    <AuthFrame title={t('title')} subtitle={t('subtitle')}>
      <form method="post" action="/api/site-password" className="flex flex-col gap-5">
        {failed && <Banner tone="negative" title={t('wrong')} />}
        <input type="hidden" name="next" value={next} />
        <Field label={t('label')} required>
          <Input
            name="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            spellCheck={false}
            autoCapitalize="none"
            required
          />
        </Field>
        <Button type="submit" variant="primary" size="lg">
          {t('submit')}
        </Button>
      </form>
    </AuthFrame>
  );
}
