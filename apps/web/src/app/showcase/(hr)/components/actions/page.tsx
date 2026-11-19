import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { ActionsGroup } from '../../../../../components/showcase/groups/actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.actions');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="actions">
      <ActionsGroup />
    </GroupPage>
  );
}
