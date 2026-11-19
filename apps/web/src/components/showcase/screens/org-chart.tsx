'use client';

import { Badge, Button, Page, PageHeader, Tag } from '@solarhr/ui';
import { Download, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { departments, positions, vacancies } from '../data/org';
import { OrgCanvas } from '../org-canvas';

export function OrgChartScreen() {
  const t = useTranslations('screens.orgScreen');
  return (
    <Page width="full" className="pb-6">
      <div className="mx-auto max-w-(--container-content)">
        <PageHeader
          title={t('title')}
          subtitle={t('subtitle', { positions: positions.length, departments: departments.length })}
          meta={
            <>
              <Badge tone="positive">
                {t('filled', { count: positions.length - vacancies.length })}
              </Badge>
              <Badge tone="accent" icon={<UserPlus aria-hidden="true" />}>
                {t('vacant', { count: vacancies.length })}
              </Badge>
              <Tag>{t('asOf')}</Tag>
            </>
          }
          actions={
            <>
              <Button leading={<Download />}>{t('export')}</Button>
              <Button variant="primary" asChild>
                <Link href="/showcase/screens/pipeline">{t('newPosition')}</Link>
              </Button>
            </>
          }
        />
      </div>
      <OrgCanvas className="h-[calc(100dvh-280px)] min-h-[520px]" />
      <p className="mx-auto mt-3 max-w-(--container-content) text-callout text-text-2">
        {t('hint')}
      </p>
    </Page>
  );
}
