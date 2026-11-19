import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { DisplayGroup } from '../../../../../components/showcase/groups/display';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.display');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="display">
      <DisplayGroup />
    </GroupPage>
  );
}
