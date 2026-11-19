import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { NavigationGroup } from '../../../../../components/showcase/groups/navigation';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.navigation');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="navigation">
      <NavigationGroup />
    </GroupPage>
  );
}
