import { Page, PageHeader } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { ComponentGroup } from './nav';

export function GroupPage({ group, children }: { group: ComponentGroup; children: ReactNode }) {
  const t = useTranslations('showcase.groups');
  return (
    <Page>
      <PageHeader title={t(`${group}.title`)} subtitle={t(`${group}.description`)} />
      {children}
    </Page>
  );
}
