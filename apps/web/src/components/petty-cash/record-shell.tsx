'use client';

import { Page, PageHeader, PageSkeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { LoadError } from '../load-error';
import { useErrorText } from './hooks';

/** Header, loading and failure of the one-record screens (voucher, change, day, payment). */
export function RecordShell<T>({
  query,
  title,
  subtitle,
  back,
  meta,
  children,
}: {
  query: Parameters<typeof LoadError>[0]['query'] & { isLoading: boolean; data: T | undefined };
  title: string;
  subtitle?: (data: T) => string;
  back: (data: T) => { href: string; label: string };
  meta?: (data: T) => React.ReactNode;
  children: (data: T) => React.ReactNode;
}) {
  const c = useTranslations('pettyCash.common');
  const errorText = useErrorText();
  if (query.isLoading) return <PageSkeleton kind="record" label={c('back')} />;
  if (!query.data) {
    return (
      <Page width="reading">
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  }
  const data = query.data;
  return (
    <Page width="reading">
      <PageHeader
        title={title}
        {...(subtitle ? { subtitle: subtitle(data) } : {})}
        back={back(data)}
        {...(meta ? { meta: meta(data) } : {})}
      />
      <div className="flex flex-col gap-4">{children(data)}</div>
    </Page>
  );
}
