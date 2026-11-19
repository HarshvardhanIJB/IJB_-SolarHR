import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { DataGroup } from '../../../../../components/showcase/groups/data';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.data');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="data">
      <DataGroup />
    </GroupPage>
  );
}
