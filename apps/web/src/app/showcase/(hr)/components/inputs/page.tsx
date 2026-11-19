import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GroupPage } from '../../../../../components/showcase/group-page';
import { InputsGroup } from '../../../../../components/showcase/groups/inputs';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.groups.inputs');
  return { title: t('title') };
}

export default function Page() {
  return (
    <GroupPage group="inputs">
      <InputsGroup />
    </GroupPage>
  );
}
