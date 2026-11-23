'use client';

import { Banner } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';

/**
 * The rules this calculation used that nobody has signed off yet, said once for the whole run and
 * named. Each person's sheet keeps its own note; the people list does not repeat it on every row.
 */
export function UnverifiedRulesBanner({ runId }: { runId: string }) {
  const t = useTranslations('payrollRun.run.unverifiedRules');
  const checks = trpc.payrollRun.runs.checks.useQuery({ runId }, { retry: false });
  const check = checks.data?.checks.find((c) => c.key === 'unverified_rules');
  if (!check) return null;
  return (
    <Banner tone="warning" title={t('title')}>
      <span data-testid="unverified-rules">
        {check.rules.length > 0 ? t('textNamed', { rules: check.rules.join(', ') }) : t('text')}
      </span>
    </Banner>
  );
}
