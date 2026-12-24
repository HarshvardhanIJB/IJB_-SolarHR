import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { StatementPage } from '../../../../../../components/incentives/statement-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incentives.statement');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StatementPage cycleId={id} />;
}
