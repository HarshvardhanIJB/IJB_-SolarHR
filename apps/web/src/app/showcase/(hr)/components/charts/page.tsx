import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { ChartsGroup } from '../../../../../components/showcase/groups/charts';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.charts');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="charts">
      <ChartsGroup />
    </GroupPage>
  );
}
