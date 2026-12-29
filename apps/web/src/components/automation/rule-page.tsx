'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  Field,
  Page,
  PageHeader,
  SectionHeader,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Textarea,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { dayFirst, whenText } from '../helpdesk/hooks';
import { LoadError } from '../load-error';
import {
  messageKey,
  useErrorText,
  useRuleWords,
  type RuleDetail,
  type Run,
  type Version,
} from './hooks';
import { DeliveryLog } from './webhooks-page';

const RUN_TONE = {
  done: 'positive',
  partial: 'warning',
  failed: 'negative',
  nothing: 'warning',
  dropped: 'warning',
  missed: 'warning',
} as const;

/** A version in full: whoever approves it must read exactly what it will do. */
function Summary({
  version,
  title,
  names,
}: {
  version: Version;
  title: string;
  names: RuleDetail['names'];
}) {
  const t = useTranslations('automation');
  const words = useRuleWords({
    staff: names.people,
    roles: names.roles,
    endpoints: names.endpoints.map((e) => ({ id: e.id, name: `${e.name} (${e.host})` })),
  });
  const { definition } = version;
  const valueName = (field: string, value: string) =>
    field === 'employmentType'
      ? t(`employmentTypes.${value}` as never)
      : (names.values.find((v) => v.id === value)?.name ?? value);
  return (
    <Card className="flex flex-col gap-3" data-testid="rule-summary">
      <p className="text-headline text-text">{title}</p>
      <DescriptionList
        columns={3}
        items={[
          { label: t('detail.when'), value: words.trigger(definition.trigger) },
          ...(definition.conditions.length > 0
            ? [
                {
                  label: t('detail.onlyIf'),
                  value: definition.conditions.map((c, i) => (
                    <span key={i} className="block">
                      {t(`conditionFields.${c.field}` as never)}{' '}
                      {t(c.op === 'in' ? 'editor.in' : 'editor.notIn').toLowerCase()}:{' '}
                      {c.values.map((v) => valueName(c.field, v)).join(', ')}
                    </span>
                  )),
                },
              ]
            : []),
          {
            label: t('detail.then'),
            value: (
              <ul className="flex flex-col gap-3">
                {definition.actions.map((a, i) => (
                  <li key={i} className="flex flex-col gap-1" data-testid="summary-action">
                    <span className="break-words">{words.action(a)}</span>
                    {a.kind === 'notify' && (
                      <span className="whitespace-pre-wrap break-words text-callout text-text-2">
                        {t('detail.message', { text: a.message })}
                      </span>
                    )}
                    {a.kind === 'task' &&
                      a.items.map((item, j) => (
                        <span key={j} className="break-words text-callout text-text-2">
                          {t('detail.step', { text: item })}
                        </span>
                      ))}
                    {a.kind === 'webhook' && (
                      <span className="text-callout text-text-2">
                        {a.include.length > 0
                          ? t('detail.sends', {
                              list: a.include
                                .map((f) => t(`personalFields.${f}` as never))
                                .join(', '),
                            })
                          : t('detail.sendsIdsOnly')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ),
          },
        ]}
      />
      <p className="text-callout text-text-2">{t('detail.cap', { count: definition.hourlyCap })}</p>
    </Card>
  );
}

/** The waiting version: who can approve it, and the buttons of whoever may act on it. */
function Waiting({ rule }: { rule: RuleDetail }) {
  const t = useTranslations('automation.detail');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const done = async (title: string) => {
    setRefusing(false);
    setClosing(false);
    await Promise.all([utils.automation.invalidate(), utils.approvals.inbox.invalidate()]);
    toast({ title, tone: 'positive' });
  };
  const approve = trpc.approvals.request.approve.useMutation({
    onSuccess: () => done(t('approved')),
  });
  const reject = trpc.approvals.request.reject.useMutation({
    onSuccess: () => done(t('refused')),
  });
  const withdraw = trpc.approvals.request.withdraw.useMutation({
    onSuccess: () => done(t('withdrawn')),
  });
  const close = trpc.automation.rules.closeSentBack.useMutation({
    onSuccess: () => done(t('closed')),
  });
  const [closing, setClosing] = useState(false);
  const proposed = rule.proposed;
  if (!proposed) return null;
  const version = proposed.version;

  if (proposed.status === 'rejected' || proposed.status === 'withdrawn') {
    return proposed.status === 'rejected' ? (
      <Banner tone="negative" title={t('rejectedTitle', { version })}>
        {t('rejectedText')}
      </Banner>
    ) : (
      <Banner tone="info" title={t('withdrawnTitle', { version })} />
    );
  }
  const approval = rule.approval;
  const failed = approve.error ?? withdraw.error;
  const names = approval?.approverNames ?? [];
  const sentBack = proposed.status === 'sent_back';
  return (
    <div data-testid="rule-waiting" className="flex flex-col gap-2">
      <Banner
        tone="warning"
        title={t(sentBack ? 'sentBackTitle' : 'waitingTitle', { version })}
        action={
          <span className="flex flex-wrap gap-2">
            {approval?.canDecide && (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  loading={approve.isPending}
                  onClick={() => approve.mutate({ id: approval.requestId })}
                  data-testid="rule-approve"
                >
                  {t('approve')}
                </Button>
                <Button size="sm" onClick={() => setRefusing(true)} data-testid="rule-reject">
                  {t('reject')}
                </Button>
              </>
            )}
            {approval?.canClose && (
              <Button size="sm" onClick={() => setClosing(true)} data-testid="rule-close">
                {t('close')}
              </Button>
            )}
            {approval?.canWithdraw && (
              <Button
                size="sm"
                loading={withdraw.isPending}
                onClick={() => withdraw.mutate({ id: approval.requestId })}
              >
                {t('withdraw')}
              </Button>
            )}
          </span>
        }
      >
        {sentBack
          ? t('sentBackText')
          : names.length === 0
            ? t('waitingNobody')
            : t(rule.active ? 'waitingFor' : 'waitingFirst', { names: names.join(', ') })}
      </Banner>
      {failed && <Banner tone="negative" title={errorText(failed)} />}
      <ConfirmDialog
        open={refusing}
        onOpenChange={setRefusing}
        title={t('rejectTitle')}
        description={t('rejectText')}
        confirmLabel={t('reject')}
        cancelLabel={t('cancel')}
        destructive
        confirmLoading={reject.isPending}
        error={reject.error ? errorText(reject.error) : undefined}
        onConfirm={() => {
          if (!reason.trim()) return setMissing(true);
          if (approval) reject.mutate({ id: approval.requestId, comment: reason.trim() });
        }}
      >
        <Field label={t('reason')} required error={missing ? t('reasonMissing') : undefined}>
          <Textarea
            rows={3}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setMissing(false);
            }}
          />
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        open={closing}
        onOpenChange={setClosing}
        title={t('closeTitle')}
        description={t('closeText')}
        confirmLabel={t('close')}
        cancelLabel={t('cancel')}
        destructive
        confirmLoading={close.isPending}
        error={close.error ? errorText(close.error) : undefined}
        onConfirm={() => {
          if (!reason.trim()) return setMissing(true);
          close.mutate({ ruleId: rule.id, reason: reason.trim() });
        }}
      >
        <Field label={t('reason')} required error={missing ? t('reasonMissing') : undefined}>
          <Textarea
            rows={3}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setMissing(false);
            }}
          />
        </Field>
      </ConfirmDialog>
    </div>
  );
}

function RunRow({ run }: { run: Run }) {
  const t = useTranslations('automation');
  const reason = (code: string) =>
    t.has(`reasons.${code}` as never)
      ? t(`reasons.${code}` as never)
      : t('reasons.failed', { code });
  /* A webhook's "done" only meant queued: what is shown is where the message got to. */
  const outcome = (a: Run['actions'][number]) => {
    if (a.kind !== 'webhook' || a.outcome !== 'done') return t(`detail.outcome.${a.outcome}`);
    const delivery = a.delivery;
    if (!delivery) return t('webhooks.status.queued');
    const status = t(`webhooks.status.${delivery.status}` as never);
    return delivery.lastError
      ? `${status}: ${t(`webhooks.errors.${delivery.lastError}` as never)}`
      : status;
  };
  const title =
    run.status === 'missed'
      ? t('detail.missedTitle')
      : (run.personName ?? t(run.hasPerson ? 'detail.someoneOutside' : 'detail.schedule'));
  return (
    <TableRow data-testid="run-row">
      <TableCell header className="whitespace-normal py-2 align-top font-normal">
        <span className="block break-words font-medium text-text">{title}</span>
        {run.status === 'dropped' && (
          <span className="block text-text-2">{t('detail.droppedText')}</span>
        )}
        {run.missed && (
          <span className="block text-text-2">
            {run.missed.count
              ? t('detail.missedSlots', {
                  count: run.missed.count,
                  from: dayFirst(run.missed.from),
                  to: dayFirst(run.missed.to),
                })
              : t('detail.missedDays', {
                  from: dayFirst(run.missed.from),
                  to: dayFirst(run.missed.to),
                })}
          </span>
        )}
        {run.actions.map((a, i) => (
          <span key={i} className="block break-words text-text-2" data-testid="run-action">
            {t(`actions.${a.kind}` as never)}
            {a.recipientName ? ` · ${a.recipientName}` : ''} · {outcome(a)}
            {a.reasonCode ? ` · ${reason(a.reasonCode)}` : ''}
          </span>
        ))}
      </TableCell>
      <TableCell className="py-2 align-top">
        <Badge tone={RUN_TONE[run.status]}>{t(`detail.status.${run.status}`)}</Badge>
      </TableCell>
      <TableCell className="whitespace-normal py-2 align-top text-text-2">
        {dayFirst(run.on)}, {run.time}
      </TableCell>
    </TableRow>
  );
}

function History({ ruleId }: { ruleId: string }) {
  const t = useTranslations('automation.detail');
  const runs = trpc.automation.rules.runs.useQuery({ ruleId }, { retry: false });
  return (
    <section className="flex flex-col gap-3" aria-label={t('history')}>
      <SectionHeader title={t('history')} />
      {runs.isError && !runs.data ? (
        <LoadError query={runs} title={t('historyError')} />
      ) : !runs.data ? (
        <div role="status" aria-busy="true">
          <Skeleton className="h-20" rounded="card" />
        </div>
      ) : runs.data.length === 0 ? (
        <EmptyState
          compact
          illustration={false}
          title={t('noRunsTitle')}
          description={t('noRunsText')}
        />
      ) : (
        <Table label={t('history')}>
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('columns.for')}</TableHeaderCell>
              <TableHeaderCell>{t('columns.result')}</TableHeaderCell>
              <TableHeaderCell>{t('columns.when')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {runs.data.map((run) => (
              <RunRow key={run.id} run={run} />
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/** One rule: whether it runs, what it says, and everything it has done. */
export function RulePage({ ruleId }: { ruleId: string }) {
  const t = useTranslations('automation.detail');
  const problems = useTranslations('automation.problems');
  const triggers = useTranslations('automation.triggers');
  const troubles = useTranslations('automation.troubles');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const rule = trpc.automation.rules.get.useQuery({ id: ruleId }, { retry: false });
  const dismiss = trpc.automation.rules.dismissTrouble.useMutation({
    onSuccess: () => utils.automation.invalidate(),
  });
  // Past messages stay on the page even when the rule no longer calls a webhook.
  const sent = trpc.automation.webhooks.deliveries.useQuery({ ruleId }, { retry: false });
  const hasSent = (sent.data?.length ?? 0) > 0;
  const setEnabled = trpc.automation.rules.setEnabled.useMutation({
    onSuccess: async (_, input) => {
      await utils.automation.invalidate();
      toast({ title: t(input.on ? 'switchedOn' : 'switchedOff'), tone: 'positive' });
    },
  });

  if (rule.isError && !rule.data) {
    return (
      <Page>
        <PageHeader
          title={t('back')}
          back={{ href: '/staff/settings/automation', label: t('back') }}
        />
        <LoadError query={rule} title={t('loadError')} />
      </Page>
    );
  }
  if (!rule.data) {
    return (
      <Page>
        <div role="status" aria-busy="true" className="flex flex-col gap-3">
          <Skeleton className="h-12" rounded="card" />
          <Skeleton className="h-40" rounded="card" />
          <Skeleton className="h-20" rounded="card" />
        </div>
      </Page>
    );
  }
  const data = rule.data;
  const shown = data.active ?? data.proposed;
  return (
    <Page>
      <PageHeader
        title={data.name}
        subtitle={shown ? triggers(messageKey(shown.definition.trigger.key) as never) : ''}
        back={{ href: '/staff/settings/automation', label: t('back') }}
        actions={
          data.can.manage && (
            <Button asChild>
              <Link href={`/staff/settings/automation/${data.id}/edit`} data-testid="rule-edit">
                {t('edit')}
              </Link>
            </Button>
          )
        }
      />
      <div className="flex flex-col gap-6" data-testid="rule-page">
        <Card className="flex flex-col gap-2">
          <Switch
            label={t('switch')}
            description={t('everyFive')}
            checked={data.enabled}
            disabled={!data.can.manage || !data.active || setEnabled.isPending}
            onCheckedChange={(on) => setEnabled.mutate({ ruleId: data.id, on })}
            data-testid="rule-enabled"
          />
          <p className="text-callout text-text-2">
            {t('owner', { name: data.ownerName })}{' '}
            {data.lastCheckedAt
              ? t('lastChecked', { when: whenText(data.lastCheckedAt) })
              : t('neverChecked')}
          </p>
          {setEnabled.isError && <Banner tone="negative" title={errorText(setEnabled.error)} />}
          {dismiss.isError && <Banner tone="negative" title={errorText(dismiss.error)} />}
        </Card>

        {data.lastErrorCode && (
          <Banner tone="negative" title={t('problemTitle')}>
            {data.lastErrorCode === 'errors.automation.ownerLostAccess'
              ? problems('ownerLostAccess')
              : data.lastErrorCode === 'errors.core.accessDenied'
                ? problems('accessDenied')
                : data.lastErrorCode.endsWith('.tooMany')
                  ? problems('tooMany')
                  : problems('other', { code: data.lastErrorCode })}
          </Banner>
        )}
        {data.troubleCode && (
          <Banner
            tone="negative"
            title={troubles(`title.${data.troubleCode}` as never)}
            action={
              data.can.manage && (
                <Button
                  size="sm"
                  loading={dismiss.isPending}
                  onClick={() => dismiss.mutate({ ruleId: data.id })}
                  data-testid="rule-dismiss"
                >
                  {t('dismiss')}
                </Button>
              )
            }
          >
            {troubles(
              `text.${data.troubleCode}` as never,
              {
                count: data.troubleCount,
                when: data.troubleAt ? whenText(data.troubleAt) : '',
              } as never,
            )}
          </Banner>
        )}
        {data.heldCount > 0 && data.cappedAt && shown && (
          <Banner tone="warning" title={t('cappedTitle')}>
            {t('cappedText', {
              count: data.heldCount,
              cap: shown.definition.hourlyCap,
              when: whenText(data.cappedAt),
            })}
          </Banner>
        )}
        <Waiting rule={data} />

        {data.active && (
          <Summary
            version={data.active}
            title={t('runningVersion', { version: data.active.version })}
            names={data.names}
          />
        )}
        {data.proposed && (
          <Summary
            version={data.proposed}
            title={t('proposedVersion', { version: data.proposed.version })}
            names={data.names}
          />
        )}

        <History ruleId={data.id} />

        {data.tasks.length > 0 && (
          <section className="flex flex-col gap-3" aria-label={t('tasks')}>
            <SectionHeader title={t('tasks')} />
            <Table label={t('tasks')}>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>{t('columns.task')}</TableHeaderCell>
                  <TableHeaderCell>{t('columns.state')}</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {data.tasks.map((task) => (
                  <TableRow key={task.id}>
                    <TableCell header className="whitespace-normal py-2 font-normal">
                      <span className="block break-words text-text">{task.title}</span>
                      <span className="block text-text-2">
                        {t('taskFor', { name: task.assigneeName, date: dayFirst(task.dueDate) })}
                      </span>
                    </TableCell>
                    <TableCell className="py-2">
                      <Badge tone={task.status === 'done' ? 'positive' : 'neutral'}>
                        {t(task.status === 'done' ? 'taskDone' : 'taskOpen')}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        )}

        {(hasSent ||
          // A log that could not be read is shown as such, never as no log.
          sent.isError ||
          shown?.definition.actions.some((a) => a.kind === 'webhook')) && (
          <section className="flex flex-col gap-3" aria-label={t('deliveries')}>
            <SectionHeader title={t('deliveries')} />
            <DeliveryLog ruleId={data.id} />
          </section>
        )}
      </div>
    </Page>
  );
}
