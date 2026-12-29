'use client';

import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  Field,
  Input,
  Page,
  PageHeader,
  SectionHeader,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
} from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCan } from '../org/hooks';
import { CompanySectionNav, NoAccess, forbidden } from '../company/shared';
import type { RouterOutputs } from '../org/hooks';

type Overview = RouterOutputs['notifications']['delivery']['overview'];
type Channel = Overview['channels'][number]['channel'];
type GatewayChannel = 'sms' | 'whatsapp';
type Line = Overview['channels'][number]['sent'][number];

function useErrorText() {
  const t = useTranslations('delivery.errors');
  return (error: unknown) => {
    const code = error instanceof TRPCClientError ? String(error.message) : '';
    // A module's own refusal of a resend (consent withdrawn) has its words here too.
    const key = code.replace(/^errors\.(notifications|pipeline\.message)\./, '');
    return key !== code && t.has(key as never) ? t(key as never) : t('generic');
  };
}

/** Settings › Company › Message delivery. No provider setting is shown or edited here. */
export function MessageDeliveryPage() {
  const t = useTranslations('delivery');
  const utils = trpc.useUtils();
  const overview = trpc.notifications.delivery.overview.useQuery(undefined, {
    retry: false,
    // A test message is sent by the worker within a minute or two.
    refetchInterval: (query) =>
      query.state.data?.channels.some(
        (c) => c.waiting > 0 && query.state.data?.setup[c.channel] === 'ready',
      )
        ? 10_000
        : false,
  });
  const sendTest = trpc.notifications.delivery.sendTest.useMutation();
  const errorText = useErrorText();

  if (forbidden(overview.error)) {
    return (
      <Page>
        <CompanySectionNav />
        <NoAccess />
      </Page>
    );
  }
  const data = overview.data;
  const test = (channel: Channel) =>
    sendTest.mutate(
      { channel },
      {
        onSuccess: () => {
          toast({ title: t('testQueued'), tone: 'positive' });
          void utils.notifications.delivery.overview.invalidate();
        },
        onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
      },
    );
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<CompanySectionNav inHeader />}
      />
      {overview.isError && (
        <LoadError query={{ refetch: overview.refetch }} title={t('loadFailed')} />
      )}
      {overview.isLoading && <Skeleton className="h-40" />}
      {data && (
        <div className="flex flex-col gap-8">
          {data.channels.map((c) => (
            <ChannelCard
              key={c.channel}
              overview={c}
              setup={data.setup[c.channel]}
              waitDays={data.waitDays}
              sending={sendTest.isPending && sendTest.variables?.channel === c.channel}
              onTest={() => test(c.channel)}
            />
          ))}
          <Templates data={data} />
          <CalendarAddresses offered={data.calendarAddressesOffered} />
        </div>
      )}
    </Page>
  );
}

function ChannelCard({
  overview,
  setup,
  waitDays,
  sending,
  onTest,
}: {
  overview: Overview['channels'][number];
  setup: Overview['setup'][Channel];
  waitDays: number;
  sending: boolean;
  onTest: () => void;
}) {
  const t = useTranslations('delivery');
  const format = useFormatter();
  const utils = trpc.useUtils();
  const errorText = useErrorText();
  const [chosen, setReason] = useState<string | null>(null);
  // A filter whose last row has gone (sent again, say) is no filter: the view cannot be trapped.
  const reason = overview.failedByReason.some((group) => group.reason === chosen) ? chosen : null;
  const [unsure, setUnsure] = useState<string | null>(null);
  const stop = trpc.notifications.delivery.stop.useMutation({
    onSuccess: () => {
      toast({ title: t('stopped'), tone: 'positive' });
      void utils.notifications.delivery.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const filtered = trpc.notifications.delivery.failed.useQuery(
    { channel: overview.channel, reason: reason ?? '' },
    { enabled: reason !== null, retry: false },
  );
  const resend = trpc.notifications.delivery.resend.useMutation({
    onSuccess: () => {
      toast({ title: t('resent'), tone: 'positive' });
      setUnsure(null);
      void utils.notifications.delivery.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const name = t(`channels.${overview.channel}`);
  const latest = [...overview.sent, ...overview.notSent].sort(
    (a, b) => new Date(b.at).getTime() - new Date(a.at).getTime(),
  );
  const lines: Line[] = reason === null ? latest : (filtered.data ?? []);
  const paused = setup === 'ready' && overview.pause !== null;
  const tone = (line: Line) =>
    setup === 'demo'
      ? 'neutral'
      : line.result === 'sent'
        ? 'positive'
        : line.result === 'failed'
          ? 'negative'
          : line.result === 'unconfirmed'
            ? 'warning'
            : 'neutral';
  return (
    <section
      data-testid={`channel-${overview.channel}`}
      aria-labelledby={`channel-${overview.channel}-heading`}
      className="border-b border-border pb-8"
    >
      <SectionHeader
        title={<span id={`channel-${overview.channel}-heading`}>{name}</span>}
        description={t(`setupBody.${setup}`, { channel: name, days: waitDays })}
        action={
          <Badge
            tone={
              paused
                ? 'negative'
                : setup === 'ready'
                  ? 'positive'
                  : setup === 'demo'
                    ? 'neutral'
                    : 'warning'
            }
          >
            {paused ? t('paused') : t(`setup.${setup}`)}
          </Badge>
        }
      />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-callout text-text-2">{t('waiting', { count: overview.waiting })}</p>
        <Button variant="secondary" disabled={setup !== 'ready'} loading={sending} onClick={onTest}>
          {t('sendTest')}
        </Button>
      </div>
      {paused && overview.pause && (
        <Banner tone="negative" title={overview.pause.reason} className="mb-3">
          {overview.pause.resumeAfter
            ? t('pausedForNow', {
                time: format.dateTime(new Date(overview.pause.resumeAfter), { timeStyle: 'short' }),
              })
            : t('pausedUntilTest')}
        </Banner>
      )}
      {setup === 'ready' && !paused && overview.stalled > 0 && (
        <Banner tone="warning" title={t('stalled')} className="mb-3" />
      )}
      {setup === 'ready' && (
        <p className="mb-3 text-callout text-text-2">
          {overview.testConfirmedAt
            ? t('tested', {
                date: format.dateTime(new Date(overview.testConfirmedAt), { dateStyle: 'medium' }),
              })
            : t('notTested')}{' '}
          {overview.lastFailure &&
            t('lastFailure', {
              date: format.dateTime(new Date(overview.lastFailure.at), {
                dateStyle: 'medium',
                timeStyle: 'short',
              }),
              reason: overview.lastFailure.reason,
            })}
        </p>
      )}
      {overview.waitingLines.length > 0 && (
        <div className="mb-3">
          <h3 className="mb-2 text-callout font-medium">{t('waitingTitle')}</h3>
          <Table label={`${t('waitingTitle')} — ${name}`}>
            <TableHead>
              <TableRow>
                <TableHeaderCell>{t('columns.person')}</TableHeaderCell>
                <TableHeaderCell>{t('columns.to')}</TableHeaderCell>
                <TableHeaderCell>{t('columns.notice')}</TableHeaderCell>
                <TableHeaderCell align="right">{t('columns.since')}</TableHeaderCell>
                <TableHeaderCell align="right">
                  <span className="sr-only">{t('columns.actions')}</span>
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {overview.waitingLines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell header>{line.person ?? t('candidate')}</TableCell>
                  <TableCell className="num">{line.to}</TableCell>
                  <TableCell className="min-w-[200px] whitespace-normal">{line.event}</TableCell>
                  <TableCell align="right">
                    {format.relativeTime(new Date(line.since), new Date())}
                  </TableCell>
                  <TableCell align="right">
                    <Button
                      size="sm"
                      variant="destructive-quiet"
                      loading={stop.isPending && stop.variables?.id === line.id}
                      onClick={() => stop.mutate({ id: line.id })}
                    >
                      {t('stop')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {overview.confidentialFailed > 0 && (
        <p className="mb-3 text-callout text-text-2">
          {t('confidentialFailed', { count: overview.confidentialFailed })}
        </p>
      )}
      {overview.failedByReason.length > 0 && (
        <div className="mb-3">
          <h3 className="mb-2 text-callout font-medium">{t('failedWeek')}</h3>
          <div className="flex flex-wrap gap-2">
            {overview.failedByReason.map((group) => (
              <Button
                key={group.reason}
                size="sm"
                variant="secondary"
                aria-pressed={reason === group.reason}
                onClick={() => setReason(reason === group.reason ? null : group.reason)}
              >
                <span className="num">{group.count}</span> {group.reason}
              </Button>
            ))}
            {reason !== null && (
              <Button size="sm" variant="ghost" onClick={() => setReason(null)}>
                {t('showAll')}
              </Button>
            )}
          </div>
        </div>
      )}
      {filtered.isError && reason !== null ? (
        <LoadError query={{ refetch: filtered.refetch }} title={t('loadFailed')} />
      ) : filtered.isLoading && reason !== null ? (
        <Skeleton className="h-24" />
      ) : lines.length === 0 ? (
        <p className="text-callout text-text-2">{t('noneYet')}</p>
      ) : (
        <Table label={t('recent', { channel: name })}>
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('columns.result')}</TableHeaderCell>
              <TableHeaderCell>{t('columns.person')}</TableHeaderCell>
              <TableHeaderCell>{t('columns.to')}</TableHeaderCell>
              <TableHeaderCell>{t('columns.reason')}</TableHeaderCell>
              <TableHeaderCell align="right">{t('columns.when')}</TableHeaderCell>
              <TableHeaderCell align="right">
                <span className="sr-only">{t('columns.actions')}</span>
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {lines.map((line) => (
              <TableRow key={line.id}>
                <TableCell>
                  <Badge tone={tone(line)}>
                    {setup === 'demo' && line.result === 'sent'
                      ? t('result.demo')
                      : t(`result.${line.result}`)}
                  </Badge>
                </TableCell>
                <TableCell header>{line.person ?? t('candidate')}</TableCell>
                <TableCell className="num">{line.to}</TableCell>
                <TableCell className="min-w-[200px] whitespace-normal text-text-2">
                  {line.reason}
                </TableCell>
                <TableCell align="right">
                  {format.dateTime(new Date(line.at), { dateStyle: 'medium', timeStyle: 'short' })}
                </TableCell>
                <TableCell align="right">
                  {line.canResend && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={resend.isPending && resend.variables?.id === line.id}
                      onClick={() =>
                        line.result === 'unconfirmed'
                          ? setUnsure(line.id)
                          : resend.mutate({ id: line.id })
                      }
                    >
                      {t('resend')}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <ConfirmDialog
        open={unsure !== null}
        onOpenChange={(open) => !open && setUnsure(null)}
        title={t('resendTitle')}
        description={t('resendBody')}
        confirmLabel={t('resendConfirm')}
        cancelLabel={t('cancel')}
        confirmLoading={resend.isPending}
        onConfirm={() => unsure && resend.mutate({ id: unsure, mayHaveArrived: true })}
      />
    </section>
  );
}

/** The company's switch for personal calendar addresses, for those who may change settings. */
function CalendarAddresses({ offered }: { offered: boolean }) {
  const t = useTranslations('delivery.addresses');
  const utils = trpc.useUtils();
  const errorText = useErrorText();
  const { can } = useCan();
  const [asking, setAsking] = useState(false);
  const change = trpc.notifications.delivery.setCalendarAddresses.useMutation({
    onSuccess: () => {
      setAsking(false);
      toast({ title: t('saved'), tone: 'positive' });
      void utils.notifications.delivery.overview.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  if (!can('core.org.manage')) return null;
  return (
    <section aria-labelledby="calendar-addresses-heading" data-testid="calendar-addresses">
      <SectionHeader
        title={<span id="calendar-addresses-heading">{t('title')}</span>}
        description={t('meaning')}
        action={
          <Badge tone={offered ? 'warning' : 'neutral'}>{offered ? t('on') : t('off')}</Badge>
        }
      />
      <Button
        variant={offered ? 'destructive-quiet' : 'secondary'}
        loading={change.isPending}
        onClick={() => (offered ? setAsking(true) : change.mutate({ offered: true }))}
      >
        {offered ? t('turnOff') : t('turnOn')}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('offTitle')}
        description={t('offBody')}
        confirmLabel={t('turnOff')}
        cancelLabel={t('cancel')}
        destructive
        confirmLoading={change.isPending}
        onConfirm={() => change.mutate({ offered: false })}
      />
    </section>
  );
}

function Templates({ data }: { data: Overview }) {
  const t = useTranslations('delivery');
  const utils = trpc.useUtils();
  const errorText = useErrorText();
  const save = trpc.notifications.delivery.saveTemplate.useMutation();
  const remove = trpc.notifications.delivery.removeTemplate.useMutation();
  const [editing, setEditing] = useState<{
    eventKey: string;
    channel: GatewayChannel;
    templateId: string;
    variables: string;
  } | null>(null);
  const event = data.events.find((e) => e.key === editing?.eventKey);
  const done = (title: string) => {
    setEditing(null);
    toast({ title, tone: 'positive' });
    void utils.notifications.delivery.overview.invalidate();
  };
  const submit = () =>
    editing &&
    save.mutate(
      {
        eventKey: editing.eventKey,
        channel: editing.channel,
        templateId: editing.templateId,
        variables: editing.variables
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
      },
      {
        onSuccess: () => done(t('templates.saved')),
        onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
      },
    );

  return (
    <section aria-labelledby="templates-heading">
      <SectionHeader
        title={<span id="templates-heading">{t('templates.title')}</span>}
        description={t('templates.body')}
      />
      <Table label={t('templates.title')}>
        <TableHead>
          <TableRow>
            <TableHeaderCell>{t('columns.message')}</TableHeaderCell>
            <TableHeaderCell>{t('columns.channel')}</TableHeaderCell>
            <TableHeaderCell>{t('columns.templateId')}</TableHeaderCell>
            <TableHeaderCell align="right">
              <span className="sr-only">{t('columns.actions')}</span>
            </TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {data.events.flatMap((e) =>
            e.channels.map((channel) => {
              const current = data.templates.find(
                (row) => row.eventKey === e.key && row.channel === channel,
              );
              return (
                <TableRow key={`${e.key}:${channel}`} data-testid={`template-${e.key}-${channel}`}>
                  <TableCell header className="min-w-[200px] whitespace-normal">
                    {e.title}
                  </TableCell>
                  <TableCell>{t(`channels.${channel}`)}</TableCell>
                  <TableCell>
                    {current ? (
                      <span className="num">{current.templateId}</span>
                    ) : (
                      <span className="text-text-2">{t('templates.none')}</span>
                    )}
                  </TableCell>
                  <TableCell align="right">
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          setEditing({
                            eventKey: e.key,
                            channel,
                            templateId: current?.templateId ?? '',
                            variables: current?.variables.join(', ') ?? '',
                          })
                        }
                      >
                        {current ? t('templates.change') : t('templates.set')}
                      </Button>
                      {current && (
                        <Button
                          size="sm"
                          variant="destructive-quiet"
                          onClick={() =>
                            remove.mutate(
                              { eventKey: e.key, channel },
                              {
                                onSuccess: () => done(t('templates.removed')),
                                onError: (err) =>
                                  toast({ title: errorText(err), tone: 'negative' }),
                              },
                            )
                          }
                        >
                          {t('templates.remove')}
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            }),
          )}
        </TableBody>
      </Table>
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        {editing && (
          <DialogContent
            title={t('templates.dialogTitle', { channel: t(`channels.${editing.channel}`) })}
            description={event?.title}
            footer={
              <>
                <Button variant="secondary" onClick={() => setEditing(null)}>
                  {t('templates.cancel')}
                </Button>
                <Button
                  variant="primary"
                  disabled={!editing.templateId.trim()}
                  loading={save.isPending}
                  onClick={submit}
                >
                  {t('templates.save')}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-4">
              <Field label={t('templates.templateId')}>
                <Input
                  value={editing.templateId}
                  maxLength={100}
                  onChange={(e) => setEditing({ ...editing, templateId: e.target.value })}
                />
              </Field>
              {event && event.variables.length > 0 ? (
                <Field
                  label={t('templates.variables')}
                  hint={t('templates.variablesHint', { names: event.variables.join(', ') })}
                >
                  <Input
                    value={editing.variables}
                    maxLength={500}
                    onChange={(e) => setEditing({ ...editing, variables: e.target.value })}
                  />
                </Field>
              ) : (
                <p className="text-callout text-text-2">{t('templates.noVariables')}</p>
              )}
            </div>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
