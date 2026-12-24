'use client';

import {
  Badge,
  Button,
  Card,
  Combobox,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Page,
  PageHeader,
  PageSkeleton,
  Select,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Trophy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, type Nomination } from './hooks';

/**
 * Nominations. Who may decide is the approval engine's answer for each request: its buttons appear
 * only then.
 */
export function AwardsPage() {
  const t = useTranslations('engagement.awards');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const list = trpc.engagement.awards.list.useQuery(undefined, { retry: false });
  const [nominating, setNominating] = useState(false);
  return (
    <Page width="reading">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        back={{ href: '/staff/recognition', label: tc('back') }}
        actions={
          <Button
            variant="primary"
            leading={<Trophy aria-hidden="true" />}
            onClick={() => setNominating(true)}
          >
            {t('nominate')}
          </Button>
        }
      />
      {list.isError && (
        <div className="mb-4">
          <LoadError query={list} title={tc('loadFailed')}>
            {errorText(list.error)}
          </LoadError>
        </div>
      )}
      {!list.data ? (
        list.isLoadingError ? null : (
          <PageSkeleton kind="record" label={tc('loading')} />
        )
      ) : list.data.length === 0 ? (
        <EmptyState illustration="done" title={t('empty')} description={t('emptyBody')} />
      ) : (
        <ul aria-label={t('list')} className="flex flex-col gap-3">
          {list.data.map((n) => (
            <NominationCard key={n.id} nomination={n} />
          ))}
        </ul>
      )}
      {nominating && <NominateDialog onClose={() => setNominating(false)} />}
    </Page>
  );
}

const TONES = {
  pending: 'warning',
  sent_back: 'warning',
  approved: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
} as const;

function NominationCard({ nomination }: { nomination: Nomination }) {
  const t = useTranslations('engagement.awards');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const request = trpc.approvals.request.get.useQuery(
    { id: nomination.requestId! },
    { enabled: nomination.status === 'pending' && nomination.requestId !== null, retry: false },
  );
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState('');
  const done = {
    onSuccess: () => {
      setRefusing(false);
      toast({ title: t('decided'), tone: 'positive' as const });
      void utils.engagement.invalidate();
      void utils.approvals.invalidate();
      void utils.home.invalidate();
    },
    onError: (error: unknown) => toast({ title: errorText(error), tone: 'negative' as const }),
  };
  const approve = trpc.approvals.request.approve.useMutation(done);
  const reject = trpc.approvals.request.reject.useMutation(done);
  const status = nomination.status as keyof typeof TONES;
  return (
    <Card as="li" data-testid="nomination" data-status={nomination.status}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1 text-headline">{nomination.personName}</span>
        <Badge tone={TONES[status]}>{t(`status.${status}`)}</Badge>
      </div>
      <p className="text-callout text-text-2">
        {nomination.type}
        {nomination.nominatedBy && ` · ${t('by', { name: nomination.nominatedBy })}`}
      </p>
      <p className="mt-2 whitespace-pre-wrap break-words text-body">{nomination.citation}</p>
      {request.data?.can.decide && nomination.status === 'pending' && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="primary"
            size="sm"
            loading={approve.isPending}
            onClick={() => approve.mutate({ id: nomination.requestId! })}
          >
            {t('approve')}
          </Button>
          <Button variant="destructive" size="sm" onClick={() => setRefusing(true)}>
            {t('reject')}
          </Button>
        </div>
      )}
      <Dialog open={refusing} onOpenChange={setRefusing}>
        <DialogContent
          title={t('rejectTitle')}
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setRefusing(false)}>
                {tc('cancel')}
              </Button>
              <Button
                variant="primary"
                loading={reject.isPending}
                disabled={!reason.trim()}
                onClick={() => reject.mutate({ id: nomination.requestId!, comment: reason.trim() })}
              >
                {t('reject')}
              </Button>
            </>
          }
        >
          <Field label={t('rejectReason')} required>
            <Textarea value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function NominateDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('engagement.awards');
  const tg = useTranslations('engagement.give');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const colleagues = trpc.engagement.kudos.colleagues.useQuery(undefined, { retry: false });
  const types = trpc.engagement.kudos.awardTypes.useQuery(undefined, { retry: false });
  const [person, setPerson] = useState<string | null>(null);
  const [type, setType] = useState('');
  const [citation, setCitation] = useState('');
  const send = trpc.engagement.awards.nominate.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      void utils.engagement.awards.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('nominateTitle')}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={send.isPending}
              disabled={!person || !type || citation.trim().length < 3}
              onClick={() => send.mutate({ personId: person!, typeId: type, citation })}
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('kind')} required>
            <Select
              value={type}
              onValueChange={setType}
              options={(types.data ?? [])
                .filter((x) => x.active)
                .map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          <Field label={t('colleague')} required>
            <Combobox
              value={person}
              onValueChange={setPerson}
              placeholder={tg('colleaguePlaceholder')}
              searchPlaceholder={tg('search')}
              emptyText={tg('none')}
              options={(colleagues.data ?? []).map((c) => ({
                value: c.personId,
                label: c.name,
                hint: c.title,
              }))}
            />
          </Field>
          <Field label={t('citation')} required>
            <Textarea
              value={citation}
              maxLength={500}
              onChange={(e) => setCitation(e.target.value)}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
