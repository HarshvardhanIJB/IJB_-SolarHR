import { Button, PortalShell } from '@solarhr/ui';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ProblemScreen } from '../components/problem-screen';

export default async function NotFound() {
  const t = await getTranslations('app');
  return (
    <PortalShell orgName={t('name')}>
      <ProblemScreen
        title={t('problem.notFoundTitle')}
        body={t('problem.notFoundBody')}
        actions={
          <Button asChild variant="primary">
            <Link href="/">{t('problem.backToStart')}</Link>
          </Button>
        }
      />
    </PortalShell>
  );
}
