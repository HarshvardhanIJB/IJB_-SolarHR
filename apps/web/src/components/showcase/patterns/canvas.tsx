'use client';

import { Page, PageHeader } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { OrgCanvas } from '../org-canvas';

export function CanvasPattern() {
  const t = useTranslations('showcase.pat.canvas');
  return (
    <Page width="full">
      <div className="mx-auto max-w-(--container-content)">
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
      </div>
      <OrgCanvas departmentIds={['proj', 'eng', 'proc']} className="h-[560px]" />
    </Page>
  );
}
