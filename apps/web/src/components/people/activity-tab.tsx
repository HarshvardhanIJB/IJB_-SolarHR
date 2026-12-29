'use client';

import { EmptyState, Skeleton, Timeline, type TimelineItem } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { RecordSection } from '../org/record-section';
import { useErrorText } from './hooks';

const pad = (n: number) => String(n).padStart(2, '0');
/** `20 Nov 2026, 14:05` in the viewer's time zone. */
function stamp(iso: string): string {
  const d = new Date(iso);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sept',
    'Oct',
    'Nov',
    'Dec',
  ];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Activity: every audited change, reveal and approval step on this record, newest first. */
export function ActivityTab({ personId }: { personId: string }) {
  const t = useTranslations('people.activity');
  const errorText = useErrorText();
  const query = trpc.people.profile.activity.useQuery({ personId }, { retry: false });
  const items: TimelineItem[] = (query.data ?? []).map((row) => {
    const action = row.action.replaceAll('.', '_');
    const known = t.has(`actions.${action}` as never);
    const detail = row.detail as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof detail.kind === 'string' && t.has(`kinds.${detail.kind}` as never))
      parts.push(t(`kinds.${detail.kind}` as never));
    if (Array.isArray(detail.fields) && detail.fields.length > 0)
      parts.push(t('fields', { fields: detail.fields.join(', ') }));
    if (typeof detail.reason === 'string') parts.push(t('reason', { reason: detail.reason }));
    if (typeof detail.comment === 'string') parts.push(detail.comment);
    return {
      id: row.seq,
      title: known ? t(`actions.${action}` as never) : t('actions.other', { action: row.action }),
      time: stamp(row.at),
      dateTime: row.at,
      ...(row.actorName ? { actor: row.actorName } : {}),
      ...(parts.length > 0 ? { body: parts.join(' · ') } : {}),
      tone: row.action === 'reveal' ? 'accent' : 'neutral',
    };
  });
  return (
    <RecordSection title={t('title')} subtitle={t('subtitle')}>
      {query.isError && (
        <LoadError query={query} title={t('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      )}
      {query.isLoading ? (
        <Skeleton className="h-32" />
      ) : query.isLoadingError ? null : items.length === 0 ? (
        <EmptyState
          compact
          illustration="documents"
          title={t('emptyTitle')}
          description={t('emptyBody')}
        />
      ) : (
        <Timeline items={items} />
      )}
    </RecordSection>
  );
}
