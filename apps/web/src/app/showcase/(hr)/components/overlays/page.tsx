import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { OverlaysGroup } from '../../../../../components/showcase/groups/overlays';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.overlays');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="overlays">
      <OverlaysGroup />
    </GroupPage>
  );
}
