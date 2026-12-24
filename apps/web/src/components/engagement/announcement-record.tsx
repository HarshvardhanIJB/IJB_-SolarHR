'use client';

import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DatePicker,
  Field,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  Switch,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { AudiencePicker } from './audience-picker';
import { NOBODY, useAccess, useErrorText, type AnnouncementDraft } from './hooks';

/**
 * A new announcement, a draft to edit, or the reading report of a published one. Only the author's
 * permission opens the draft; a manager gets the report over their own line.
 */
export function AnnouncementRecordPage({ announcementId }: { announcementId: string | null }) {
  const access = useAccess();
  const canWrite = access?.canWriteAnnouncements ?? false;
  const t = useTranslations('engagement.announcementEditor');
  const tm = useTranslations('engagement.manageAnnouncements');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const draft = trpc.engagement.announcements.get.useQuery(
    { id: announcementId! },
    { enabled: canWrite && announcementId !== null, retry: false, refetchOnWindowFocus: false },
  );
  const back = {
    href: '/staff/announcements/manage',
    label: canWrite ? tm('title') : tm('lineTitle'),
  };
  if (!access) return <PageSkeleton kind="record" label={tc('loading')} />;
  const { today } = access;
  if (announcementId === null) {
    return (
      <Page width="reading">
        <PageHeader title={t('newTitle')} back={back} />
        <Editor today={today} />
      </Page>
    );
  }
  if (canWrite) {
    if (draft.isLoadingError) {
      return (
        <Page width="reading">
          <PageHeader title={tm('title')} back={back} />
          <LoadError query={draft} title={tc('loadFailed')}>
            {errorText(draft.error)}
          </LoadError>
        </Page>
      );
    }
    if (!draft.data) return <PageSkeleton kind="record" label={tc('loading')} />;
    if (draft.data.status === 'draft') {
      return (
        <Page width="reading">
          <PageHeader title={t('editTitle')} back={back} />
          <Editor announcement={draft.data} today={today} />
        </Page>
      );
    }
  }
  return (
    <Report
      announcementId={announcementId}
      published={canWrite ? (draft.data ?? null) : null}
      back={back}
    />
  );
}

function Editor({ announcement, today }: { announcement?: AnnouncementDraft; today: string }) {
  const t = useTranslations('engagement.announcementEditor');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  const options = trpc.engagement.announcements.audienceOptions.useQuery(undefined, {
    retry: false,
  });
  const [title, setTitle] = useState(announcement?.title ?? '');
  const [body, setBody] = useState(announcement?.body ?? '');
  const [audience, setAudience] = useState(announcement?.audience ?? NOBODY);
  const [publishOn, setPublishOn] = useState(announcement?.publishOn ?? today);
  const [expiresOn, setExpiresOn] = useState<string | null>(announcement?.expiresOn ?? null);
  const [pinned, setPinned] = useState(announcement?.pinned ?? false);
  const [mustAcknowledge, setMustAcknowledge] = useState(announcement?.mustAcknowledge ?? false);
  const [ackDueOn, setAckDueOn] = useState<string | null>(announcement?.ackDueOn ?? null);
  const [confirming, setConfirming] = useState(false);

  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const create = trpc.engagement.announcements.create.useMutation({ onError: fail });
  const update = trpc.engagement.announcements.update.useMutation({ onError: fail });
  const publish = trpc.engagement.announcements.publish.useMutation({ onError: fail });
  const busy = create.isPending || update.isPending || publish.isPending;
  const complete = title.trim() !== '' && body.trim() !== '';

  const save = async () => {
    const values = {
      title,
      body,
      audience,
      publishOn,
      expiresOn,
      pinned,
      mustAcknowledge,
      ackDueOn,
    };
    const saved = announcement
      ? await update.mutateAsync({ id: announcement.id, announcement: values })
      : await create.mutateAsync(values);
    await utils.engagement.announcements.invalidate();
    return saved.id;
  };
  const onSave = () =>
    void save()
      .then((id) => {
        toast({ title: t('save'), tone: 'positive' });
        if (!announcement) router.replace(`/staff/announcements/manage/${id}`);
      })
      .catch(() => undefined);
  const onPublish = () =>
    void save()
      .then(async (id) => {
        await publish.mutateAsync({ id });
        toast({ title: t('published'), tone: 'positive' });
        await utils.engagement.announcements.invalidate();
        router.push('/staff/announcements/manage');
      })
      .catch(() => undefined);

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-col gap-4">
        <Field label={t('title')} required>
          <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label={t('body')} required>
          <Textarea
            rows={8}
            value={body}
            maxLength={5000}
            onChange={(e) => setBody(e.target.value)}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('publishOn')} required>
            <DatePicker
              value={publishOn}
              onValueChange={(d) => setPublishOn(d ?? today)}
              min={today}
              clearable={false}
            />
          </Field>
          <Field label={t('expiresOn')}>
            <DatePicker value={expiresOn} onValueChange={setExpiresOn} min={publishOn} />
          </Field>
        </div>
        <Switch label={t('pinned')} checked={pinned} onCheckedChange={setPinned} />
        <Switch
          label={t('mustAcknowledge')}
          checked={mustAcknowledge}
          onCheckedChange={setMustAcknowledge}
        />
        {mustAcknowledge && (
          <Field label={t('ackDueOn')}>
            <DatePicker value={ackDueOn} onValueChange={setAckDueOn} min={publishOn} />
          </Field>
        )}
      </Card>
      <Card>
        <AudiencePicker value={audience} options={options.data} onChange={setAudience} />
      </Card>
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="secondary" loading={busy} disabled={!complete} onClick={onSave}>
          {t('save')}
        </Button>
        <Button variant="primary" disabled={!complete || busy} onClick={() => setConfirming(true)}>
          {t('publish')}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('publishTitle')}
        description={t('publishBody')}
        confirmLabel={t('publish')}
        onConfirm={() => {
          setConfirming(false);
          onPublish();
        }}
      />
    </div>
  );
}

function Report({
  announcementId,
  published,
  back,
}: {
  announcementId: string;
  published: AnnouncementDraft | null;
  back: { href: string; label: string };
}) {
  const t = useTranslations('engagement.report');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const query = trpc.engagement.announcements.report.useQuery(
    { id: announcementId },
    { retry: false },
  );
  const [withdrawing, setWithdrawing] = useState(false);
  const after = {
    onSuccess: () => void utils.engagement.announcements.invalidate(),
    onError: (error: unknown) => toast({ title: errorText(error), tone: 'negative' as const }),
  };
  const withdraw = trpc.engagement.announcements.withdraw.useMutation(after);
  const pin = trpc.engagement.announcements.pin.useMutation(after);
  if (query.isLoadingError) {
    return (
      <Page width="reading">
        <PageHeader title={back.label} back={back} />
        <LoadError query={query} title={tc('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      </Page>
    );
  }
  if (!query.data) return <PageSkeleton kind="record" label={tc('loading')} />;
  const { title, mustAcknowledge, rows } = query.data;
  const read = rows.filter((r) => r.readOn).length;
  const waiting = rows.filter((r) => !r.acknowledgedOn).length;
  return (
    <Page width="reading">
      <PageHeader
        title={title}
        subtitle={
          mustAcknowledge
            ? t('waiting', { count: waiting })
            : t('summary', { read, total: rows.length })
        }
        back={back}
        actions={
          published?.status === 'published' && (
            <>
              <Button
                variant="secondary"
                loading={pin.isPending}
                onClick={() => pin.mutate({ id: announcementId, pinned: !published.pinned })}
              >
                {published.pinned ? t('unpin') : t('pin')}
              </Button>
              <Button variant="destructive" onClick={() => setWithdrawing(true)}>
                {t('withdraw')}
              </Button>
            </>
          )
        }
      />
      {query.isError && <LoadError query={query} title={tc('loadFailed')} />}
      <Card padding="none">
        <ul className="divide-y divide-border" data-testid="read-report">
          {rows.map((r) => (
            <li key={r.personId} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-body font-medium">{r.name}</p>
                <p className="text-callout text-text-2">{r.department}</p>
              </div>
              <span className="text-callout text-text-2">
                {r.readOn
                  ? t('read', { date: formatDate(r.readOn, 'en-IN', 'short') })
                  : t('notRead')}
              </span>
              {mustAcknowledge && (
                <Badge tone={r.acknowledgedOn ? 'positive' : 'warning'}>
                  {r.acknowledgedOn
                    ? t('acknowledged', {
                        date: formatDate(r.acknowledgedOn, 'en-IN', 'short'),
                      })
                    : t('notAcknowledged')}
                </Badge>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <ConfirmDialog
        open={withdrawing}
        onOpenChange={setWithdrawing}
        title={t('withdrawTitle')}
        description={t('withdrawBody')}
        confirmLabel={t('withdraw')}
        destructive
        onConfirm={() => {
          setWithdrawing(false);
          withdraw.mutate({ id: announcementId });
        }}
      />
    </Page>
  );
}
