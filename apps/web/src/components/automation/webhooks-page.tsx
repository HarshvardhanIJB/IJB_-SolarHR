'use client';

import {
  Badge,
  Banner,
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  SectionHeader,
  Sheet,
  SheetContent,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { whenText } from '../helpdesk/hooks';
import { LoadError } from '../load-error';
import { messageKey, useErrorText, type Delivery } from './hooks';
import { AutomationNav } from './section-nav';

const TONE = {
  queued: 'neutral',
  sending: 'neutral',
  delivered: 'positive',
  failed: 'negative',
  not_sent: 'neutral',
} as const;

function DeliveryRow({ row }: { row: Delivery }) {
  const t = useTranslations('automation');
  const trigger = row.event.replace(/^automation\./, '');
  const notes = [
    row.responseStatus ? t('webhooks.statusCode', { code: row.responseStatus }) : null,
    row.lastError ? t(`webhooks.errors.${row.lastError}` as never) : null,
    row.nextAttemptAt && row.attempts > 0
      ? t('webhooks.nextTry', { when: whenText(row.nextAttemptAt) })
      : null,
  ].filter(Boolean);
  return (
    <TableRow data-testid="delivery-row">
      <TableCell header className="whitespace-normal py-2 align-top font-normal">
        <span className="block break-words text-text">
          {row.endpointName} ·{' '}
          {trigger === 'test'
            ? t('webhooks.testEvent')
            : t(`triggers.${messageKey(trigger)}` as never)}
        </span>
        {notes.length > 0 && <span className="block text-text-2">{notes.join(' · ')}</span>}
      </TableCell>
      <TableCell className="py-2 align-top">
        <Badge tone={TONE[row.status]}>{t(`webhooks.status.${row.status}`)}</Badge>
      </TableCell>
      <TableCell className="whitespace-normal py-2 align-top text-text-2">
        <span className="block">{whenText(row.createdAt)}</span>
        <span className="block">{t('webhooks.attempts', { count: row.attempts })}</span>
      </TableCell>
    </TableRow>
  );
}

/** Each message sent or waiting, of one rule or of all; asked again while anything is waiting. */
export function DeliveryLog({ ruleId }: { ruleId?: string }) {
  const t = useTranslations('automation.webhooks');
  const log = trpc.automation.webhooks.deliveries.useQuery(ruleId ? { ruleId } : {}, {
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.some((d) => d.status === 'queued' || d.status === 'sending')
        ? 10_000
        : false,
  });
  if (log.isError && !log.data) {
    return <LoadError query={log} title={t('logError')} />;
  }
  if (!log.data) {
    return (
      <div role="status" aria-busy="true">
        <Skeleton className="h-20" rounded="card" />
      </div>
    );
  }
  if (log.data.length === 0) {
    return (
      <EmptyState
        compact
        illustration={false}
        title={t('noLogTitle')}
        description={t('noLogText')}
      />
    );
  }
  return (
    <Table label={t('log')}>
      <TableHead>
        <TableRow>
          <TableHeaderCell>{t('columns.message')}</TableHeaderCell>
          <TableHeaderCell>{t('columns.status')}</TableHeaderCell>
          <TableHeaderCell>{t('columns.sent')}</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {log.data.map((row) => (
          <DeliveryRow key={row.id} row={row} />
        ))}
      </TableBody>
    </Table>
  );
}

function AddSheet({
  open,
  onOpenChange,
  onSecret,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSecret: (secret: string) => void;
}) {
  const t = useTranslations('automation.webhooks');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const create = trpc.automation.webhooks.create.useMutation({
    onSuccess: async (result) => {
      await utils.automation.invalidate();
      setName('');
      setUrl('');
      onOpenChange(false);
      onSecret(result.secret);
    },
  });
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        create.reset();
        onOpenChange(next);
      }}
    >
      <SheetContent
        title={t('add')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="webhook-form"
              loading={create.isPending}
              disabled={!name.trim() || !url.trim()}
              data-testid="webhook-save"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <form
          id="webhook-form"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate({ name, url });
          }}
        >
          <Field label={t('name')} required>
            <Input
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              data-testid="webhook-name"
            />
          </Field>
          <Field label={t('url')} hint={t('urlHint')} required>
            <Input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              data-testid="webhook-url"
            />
          </Field>
          {create.isError && <Banner tone="negative" title={errorText(create.error)} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}

/** The addresses rules may call, each with a test button, and the log of what was sent. */
export function WebhooksPage() {
  const t = useTranslations('automation.webhooks');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const list = trpc.automation.webhooks.endpoints.useQuery(undefined, { retry: false });
  const manage = list.data?.can.webhooks ?? false;
  const refresh = () => utils.automation.invalidate();
  const test = trpc.automation.webhooks.sendTest.useMutation({
    onSuccess: async () => {
      await refresh();
      toast({ title: t('testQueued'), tone: 'positive' });
    },
  });
  const setActive = trpc.automation.webhooks.setActive.useMutation({ onSuccess: refresh });
  const failed = test.error ?? setActive.error;

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<AutomationNav />}
        actions={
          manage && (
            <Button
              variant="primary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => setAdding(true)}
              data-testid="webhook-add"
            >
              {t('add')}
            </Button>
          )
        }
      />
      <div className="flex flex-col gap-6" data-testid="webhooks-page">
        {failed && <Banner tone="negative" title={errorText(failed)} />}
        {list.isError && !list.data ? (
          <LoadError query={list} title={t('errorTitle')} />
        ) : !list.data ? (
          <div role="status" aria-busy="true">
            <Skeleton className="h-24" rounded="card" />
          </div>
        ) : list.data.endpoints.length === 0 ? (
          <EmptyState illustration={false} title={t('emptyTitle')} description={t('emptyText')} />
        ) : (
          <Table label={t('title')}>
            <TableHead>
              <TableRow>
                <TableHeaderCell>{t('columns.address')}</TableHeaderCell>
                {manage && <TableHeaderCell>{t('columns.actions')}</TableHeaderCell>}
              </TableRow>
            </TableHead>
            <TableBody>
              {list.data.endpoints.map((e) => (
                <TableRow key={e.id} data-testid="webhook-row">
                  <TableCell header className="whitespace-normal py-2 font-normal">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-text">{e.name}</span>
                      {!e.active && <Badge tone="neutral">{t('off')}</Badge>}
                    </span>
                    <span className="block break-all text-text-2">{e.url}</span>
                  </TableCell>
                  {manage && (
                    <TableCell className="py-2">
                      <span className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          disabled={!e.active}
                          loading={test.isPending && test.variables?.id === e.id}
                          onClick={() => test.mutate({ id: e.id })}
                          data-testid="webhook-test"
                        >
                          {t('test')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setActive.mutate({ id: e.id, active: !e.active })}
                        >
                          {t(e.active ? 'switchOff' : 'switchOn')}
                        </Button>
                      </span>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <section className="flex flex-col gap-2" aria-label={t('signingTitle')}>
          <SectionHeader title={t('signingTitle')} />
          <p className="text-callout text-text-2">{t('signingText')}</p>
        </section>
        <section className="flex flex-col gap-3" aria-label={t('log')}>
          <SectionHeader title={t('log')} />
          <DeliveryLog />
        </section>
      </div>
      <AddSheet open={adding} onOpenChange={setAdding} onSecret={setSecret} />
      <Dialog open={secret !== null} onOpenChange={(open) => !open && setSecret(null)}>
        <DialogContent
          title={t('secretTitle')}
          description={t('secretText')}
          footer={
            <>
              <Button
                onClick={() =>
                  void navigator.clipboard
                    .writeText(secret ?? '')
                    .then(() => toast({ title: t('copied'), tone: 'positive' }))
                }
              >
                {t('copy')}
              </Button>
              <Button variant="primary" onClick={() => setSecret(null)} data-testid="secret-done">
                {t('done')}
              </Button>
            </>
          }
        >
          <p className="break-all font-mono text-callout text-text" data-testid="webhook-secret">
            {secret}
          </p>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
