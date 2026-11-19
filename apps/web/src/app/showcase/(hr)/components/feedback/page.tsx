import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { FeedbackGroup } from '../../../../../components/showcase/groups/feedback';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.feedback');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="feedback">
      <FeedbackGroup />
    </GroupPage>
  );
}
