import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { MediaGroup } from '../../../../../components/showcase/groups/media';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.media');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="media">
      <MediaGroup />
    </GroupPage>
  );
}
