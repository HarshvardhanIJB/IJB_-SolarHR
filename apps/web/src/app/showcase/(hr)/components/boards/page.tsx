import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { BoardsGroup } from '../../../../../components/showcase/groups/boards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.boards');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="boards">
      <BoardsGroup />
    </GroupPage>
  );
}
