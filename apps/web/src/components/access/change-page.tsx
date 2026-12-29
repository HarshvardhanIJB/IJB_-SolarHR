'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DecisionBar,
  DescriptionList,
  Field,
  Page,
  PageHeader,
  PageSkeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useAccessError, when } from './hooks';
import { LinkDialog, type ShownLink } from './link-dialog';

/**
 * One change to someone's access, where its second user decides it. A recovery's link is shown here,
 * once, to the person who approved it and to nobody else. When nobody could approve it, it says who
 * is needed instead of waiting silently.
 */
export function ChangePage({ changeId }: { changeId: string }) {
  const t = useTranslations('access.change');
  const tk = useTranslations('access.kind');
  const tst = useTranslations('access.status');
  const errorText = useAccessError();
  const change = trpc.access.changes.get.useQuery({ changeId }, { retry: false });
  const utils = trpc.useUtils();
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [links, setLinks] = useState<ShownLink[]>([]);
  const recoveryLink = trpc.access.account.recoveryLink.useMutation({
    onSuccess: (issued) => {
      setLinks([
        {
          name: change.data?.targetName ?? '',
          link: issued.link,
          expiresAt: issued.expiresAt,
          sentTo: issued.sentTo,
          sendFailed: issued.sendFailed,
        },
      ]);
      void utils.access.invalidate();
    },
    onError: (e) => setError(errorText(e)),
  });
  const decided = (approved: boolean) => {
    setError(null);
    toast({ title: approved ? t('approvedToast') : t('rejectedToast'), tone: 'positive' });
    void utils.access.invalidate();
    void utils.approvals.invalidate();
    // The link of a recovery is shown at the moment of approval, to the approver only.
    if (approved && change.data?.kind === 'recover') recoveryLink.mutate({ changeId });
  };
  const approve = trpc.approvals.request.approve.useMutation({
    onSuccess: () => decided(true),
    onError: (e) => setError(errorText(e)),
  });
  const reject = trpc.approvals.request.reject.useMutation({
    onSuccess: () => decided(false),
    onError: (e) => setError(errorText(e)),
  });
  const withdraw = trpc.approvals.request.withdraw.useMutation({
    onSuccess: () => {
      toast({ title: t('withdrawnToast'), tone: 'positive' });
      void utils.access.invalidate();
    },
    onError: (e) => setError(errorText(e)),
  });

  if (change.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={change} />
      </div>
    );
  }
  if (!change.data) return <PageSkeleton kind="record" label={t('loading')} />;
  const c = change.data;
  const requestId = c.approvalRequestId;
  const busy = approve.isPending || reject.isPending || withdraw.isPending;

  return (
    <Page width="reading" className={c.canDecide ? 'pb-32' : undefined}>
      <PageHeader
        title={`${tk(c.kind as never)} · ${c.targetName}`}
        subtitle={t('proposedBy', { name: c.proposedBy ?? '', when: when(c.createdAt) })}
        back={{ href: `/staff/settings/access/${c.targetUserId}`, label: t('back') }}
        meta={
          <Badge
            tone={
              c.status === 'applied' ? 'positive' : c.status === 'pending' ? 'accent' : 'neutral'
            }
          >
            <span data-testid="change-status">{tst(c.status as never)}</span>
          </Badge>
        }
      />
      <div className="flex flex-col gap-4">
        {error && (
          <Banner tone="negative" title={t('failed')}>
            <span data-testid="access-error">{error}</span>
          </Banner>
        )}
        {c.noSecondUser && (
          <Banner tone="warning" title={t('noSecondTitle')}>
            <span data-testid="no-second-user">{t('noSecondBody')}</span>
          </Banner>
        )}
        {c.linkWaiting && (
          <Banner tone="warning" title={t('linkWaitingTitle')}>
            <div className="flex flex-col gap-2">
              <span>{t('linkWaitingBody')}</span>
              <Button
                variant="primary"
                size="sm"
                className="self-start"
                loading={recoveryLink.isPending}
                onClick={() => recoveryLink.mutate({ changeId })}
              >
                {t('showLink')}
              </Button>
            </div>
          </Banner>
        )}
        <Card>
          <DescriptionList
            items={[
              { label: t('person'), value: c.targetName },
              { label: t('what'), value: tk(c.kind as never) },
              ...(c.roleName
                ? [
                    {
                      label: t('role'),
                      value: c.scopeLabel ? `${c.roleName} · ${c.scopeLabel}` : c.roleName,
                    },
                  ]
                : []),
              ...(c.newValue ? [{ label: t('newValue'), value: c.newValue }] : []),
              { label: t('reason'), value: c.reason ?? '—' },
              { label: t('proposer'), value: c.proposedBy ?? '—' },
              ...(c.decidedBy
                ? [{ label: t('decider'), value: `${c.decidedBy} · ${when(c.decidedAt)}` }]
                : []),
            ]}
          />
        </Card>
        <p className="text-callout text-text-2">{t('rule')}</p>
        {c.canWithdraw && requestId && (
          <Button
            variant="secondary"
            className="self-start"
            loading={withdraw.isPending}
            onClick={() => withdraw.mutate({ id: requestId })}
          >
            {t('withdraw')}
          </Button>
        )}
      </div>
      {c.canDecide && requestId && (
        <DecisionBar className="flex-col items-stretch sm:flex-row sm:items-end">
          <Field label={t('comment')} optionalLabel={t('optional')} className="min-w-0 flex-1">
            <Textarea
              rows={1}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              data-testid="decision-comment"
            />
          </Field>
          <div className="flex gap-2">
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                if (!comment.trim()) return setError(t('rejectNeedsComment'));
                reject.mutate({ id: requestId, comment: comment.trim() });
              }}
            >
              {t('reject')}
            </Button>
            <Button
              variant="primary"
              loading={approve.isPending}
              disabled={busy}
              data-testid="approve-change"
              onClick={() =>
                approve.mutate({ id: requestId, comment: comment.trim() || undefined })
              }
            >
              {t('approve')}
            </Button>
          </div>
        </DecisionBar>
      )}
      <LinkDialog links={links} onClose={() => setLinks([])} />
    </Page>
  );
}
