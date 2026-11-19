'use client';

import { useTranslations } from 'next-intl';
import { PeopleTable } from '../people-table';
import { Specimen } from '../specimen';

export function DataGroup() {
  const t = useTranslations('showcase.g.data');
  return (
    <div className="flex flex-col gap-10">
      <Specimen title={t('title')} description={t('description')} notes={t('notes')}>
        <PeopleTable />
      </Specimen>
      <Specimen title={t('loading')} description={t('loadingHint')}>
        <PeopleTable loading />
      </Specimen>
    </div>
  );
}
