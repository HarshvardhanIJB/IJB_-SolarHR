'use client';

import { Button, PortalShell, uiMessages } from '@solarhr/ui';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import app from '../../messages/en/app.json';
import { ProblemScreen } from '../components/problem-screen';
import './globals.css';

/**
 * The last resort: the root layout itself failed, so this page brings its own document and its own
 * words (there is no provider above it).
 */
export default function GlobalError() {
  return (
    <html lang="en">
      <body>
        <NextIntlClientProvider locale="en" messages={{ app, ui: uiMessages.en }}>
          <Problem />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}

function Problem() {
  const t = useTranslations('app');
  return (
    <PortalShell orgName={t('name')}>
      <title>{t('problem.errorTitle')}</title>
      <ProblemScreen
        title={t('problem.errorTitle')}
        body={t('problem.errorBody')}
        actions={
          <Button variant="primary" onClick={() => window.location.reload()}>
            {t('problem.retry')}
          </Button>
        }
      />
    </PortalShell>
  );
}
