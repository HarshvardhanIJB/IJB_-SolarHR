'use client';

import {
  Banner,
  Button,
  Card,
  CollectionPage,
  Field,
  Input,
  Page,
  PageHeader,
  RecordPage,
  SegmentedControl,
  Select,
  TabPanel,
  Textarea,
  Timeline,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { whenText, useErrorText, type CaseDetail } from './hooks';
import {
  CaseListItem,
  ErrorBanner,
  LinkButton,
  ListState,
  PriorityBadge,
  StatusBadge,
  TargetText,
} from './parts';
import { writeParams } from '../org/url-params';

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * My cases: what I asked HR, with where each stands, and the ways to ask again, to read the FAQ
 * or to raise something confidential.
 *
 * TESTIDS: help-page, help-new, help-faq-link, help-confidential-link, case-list, case-row, help-empty
 */
export function MyCasesPage() {
  const t = useTranslations('helpdesk.cases');
  const errorText = useErrorText();
  const mine = trpc.helpdesk.cases.mine.useQuery(undefined, { retry: false });
  const ask = (
    <LinkButton href="/staff/help/new" variant="primary" testId="help-new">
      <Plus aria-hidden="true" /> {t('ask')}
    </LinkButton>
  );
  return (
    <div data-testid="help-page">
      <CollectionPage
        header={{ title: t('title'), subtitle: t('subtitle'), actions: ask }}
        above={
          <Banner tone="info" title={t('confidentialTitle')}>
            <span className="flex flex-col gap-3">
              <span>{t('confidentialText')}</span>
              <span className="flex flex-wrap gap-2">
                <LinkButton href="/staff/help/faq" testId="help-faq-link">
                  {t('faq')}
                </LinkButton>
                <LinkButton href="/staff/confidential/new" testId="help-confidential-link">
                  {t('confidentialAction')}
                </LinkButton>
              </span>
            </span>
          </Banner>
        }
        table={
          <div data-testid="case-list">
            <ListState
              query={mine}
              errorTitle={errorText(mine.error)}
              empty={{ title: t('emptyTitle'), description: t('emptyText'), action: ask }}
            >
              {(rows) => (
                <ul className="flex flex-col gap-3">
                  {rows.map((row) => (
                    <CaseListItem key={row.id} row={row} showRequester={false} />
                  ))}
                </ul>
              )}
            </ListState>
          </div>
        }
      />
    </div>
  );
}

/**
 * Raise a case: a short form. While the subject is typed, FAQ articles that may answer it are offered.
 *
 * TESTIDS: new-case-page, new-case-category, new-case-priority, new-case-subject, new-case-body,
 * new-case-send, new-case-error, faq-suggestions, faq-suggestion
 */
export function NewCasePage() {
  const t = useTranslations('helpdesk.new');
  const tp = useTranslations('helpdesk.priority');
  const errorText = useErrorText();
  const router = useRouter();
  const categories = trpc.helpdesk.categories.list.useQuery(undefined, { retry: false });
  const [categoryId, setCategoryId] = useState('');
  const [priority, setPriority] = useState<'low' | 'normal' | 'high'>('normal');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const typed = useDebounced(subject.trim(), 300);
  const suggestions = trpc.helpdesk.faq.suggest.useQuery(
    { typed },
    { enabled: typed.length >= 3, retry: false, refetchOnWindowFocus: false },
  );
  const raise = trpc.helpdesk.cases.raise.useMutation({
    onSuccess: (made) => {
      toast({
        title: t('sent'),
        description: t('sentText', { reference: made.reference }),
        tone: 'positive',
      });
      router.push(`/staff/help/${made.id}`);
    },
  });
  const valid = categoryId !== '' && subject.trim().length >= 3 && body.trim().length >= 3;
  const list = categories.data ?? [];
  return (
    <Page width="reading">
      <div data-testid="new-case-page">
        <PageHeader
          title={t('title')}
          subtitle={t('subtitle')}
          back={{ href: '/staff/help', label: t('back') }}
        />
        {categories.isError && <LoadError query={categories} title={errorText(categories.error)} />}
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid)
              raise.mutate({ categoryId, priority, subject: subject.trim(), body: body.trim() });
          }}
        >
          <Field label={t('category')} required>
            <span data-testid="new-case-category">
              <Select
                aria-label={t('category')}
                placeholder={t('categoryPlaceholder')}
                value={categoryId}
                onValueChange={setCategoryId}
                options={list.map((c) => ({ value: c.id, label: c.name }))}
              />
            </span>
          </Field>
          <div className="flex flex-col gap-1.5" data-testid="new-case-priority">
            <span className="text-callout font-medium text-text">{t('priority')}</span>
            <SegmentedControl
              aria-label={t('priority')}
              value={priority}
              onValueChange={setPriority}
              options={(['low', 'normal', 'high'] as const).map((p) => ({
                value: p,
                label: tp(p),
              }))}
            />
          </div>
          <Field label={t('subject')} hint={t('subjectHint')} required>
            <Input
              value={subject}
              maxLength={200}
              onChange={(e) => setSubject(e.target.value)}
              data-testid="new-case-subject"
            />
          </Field>
          {suggestions.data && suggestions.data.length > 0 && (
            <Card data-testid="faq-suggestions" className="flex flex-col gap-2">
              <p className="text-callout font-medium text-text">{t('suggestions')}</p>
              <ul className="flex flex-col gap-1">
                {suggestions.data.map((a) => (
                  <li key={a.id}>
                    <Link
                      href={`/staff/help/faq/${a.id}`}
                      className="text-body text-accent underline"
                      data-testid="faq-suggestion"
                    >
                      {a.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Field label={t('body')} required>
            <Textarea
              rows={6}
              maxLength={8000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              data-testid="new-case-body"
            />
          </Field>
          {raise.isError && <ErrorBanner text={errorText(raise.error)} testId="new-case-error" />}
          <div>
            <Button
              variant="primary"
              type="submit"
              loading={raise.isPending}
              disabled={!valid}
              data-testid="new-case-send"
            >
              {raise.isPending ? t('sending') : t('send')}
            </Button>
          </div>
        </form>
      </div>
    </Page>
  );
}

function Conversation({ detail }: { detail: CaseDetail }) {
  const t = useTranslations('helpdesk.case');
  return (
    <div data-testid="case-conversation">
      <Timeline
        items={detail.messages.map((m) => ({
          id: m.id,
          title:
            m.kind === 'internal' ? (
              <span data-testid="case-internal">
                {m.authorName ?? t('system')} · {t('internal')}
              </span>
            ) : (
              (m.authorName ?? t('system'))
            ),
          time: whenText(m.createdAt),
          body: (
            <p className="whitespace-pre-wrap break-words text-body text-text">
              {m.kind === 'system' ? t(`systemText.${m.body}` as never) : m.body}
            </p>
          ),
          tone: m.kind === 'internal' ? 'accent' : m.fromRequester ? 'neutral' : 'positive',
        }))}
      />
    </div>
  );
}

/**
 * A case as a record: the conversation as a timeline, the clock beside it and the actions its state allows.
 *
 * TESTIDS: case-page, case-status, case-reply-body, case-reply-send, case-wait, case-note-body,
 * case-note-send, case-resolve, case-reopen, case-close, case-take, case-error, case-details
 */
export function CasePage({ id }: { id: string }) {
  const t = useTranslations('helpdesk.case');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  const query = trpc.helpdesk.cases.get.useQuery({ id }, { retry: false });
  const [reply, setReply] = useState('');
  const [note, setNote] = useState('');
  const [wait, setWait] = useState(false);
  const done = () => {
    void utils.helpdesk.cases.get.invalidate({ id });
    void utils.helpdesk.cases.mine.invalidate();
    void utils.helpdesk.cases.queue.invalidate();
  };
  const send = trpc.helpdesk.cases.reply.useMutation({
    onSuccess: () => {
      setReply('');
      setWait(false);
      done();
    },
  });
  const addNote = trpc.helpdesk.cases.note.useMutation({
    onSuccess: () => {
      setNote('');
      done();
    },
  });
  const resolve = trpc.helpdesk.cases.resolve.useMutation({ onSuccess: done });
  const reopen = trpc.helpdesk.cases.reopen.useMutation({ onSuccess: done });
  const close = trpc.helpdesk.cases.close.useMutation({ onSuccess: done });
  const assign = trpc.helpdesk.cases.assign.useMutation({ onSuccess: done });

  if (query.isError && !query.data) {
    return (
      <Page width="reading">
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  }
  const detail = query.data;
  if (!detail)
    return (
      <Page width="reading">
        <div role="status" aria-busy="true">
          {t('loading')}
        </div>
      </Page>
    );
  const failed = [send, addNote, resolve, reopen, close, assign].find((m) => m.isError);
  const mine = me.data?.userId ?? null;
  return (
    <div data-testid="case-page">
      <RecordPage
        header={{
          title: detail.subject,
          subtitle: `${detail.reference} · ${detail.categoryName}`,
          back: { href: detail.mine ? '/staff/help' : '/staff/help/queue', label: t('back') },
          meta: (
            <span className="flex flex-wrap items-center gap-2">
              <span data-testid="case-status">
                <StatusBadge status={detail.status} />
              </span>
              <PriorityBadge priority={detail.priority} />
            </span>
          ),
        }}
        tabs={[{ value: 'conversation', label: t('conversation') }]}
        aside={
          <Card className="flex flex-col gap-2" data-testid="case-details">
            <p className="text-callout font-medium text-text">{t('details')}</p>
            <p className="text-callout text-text-2">{t('from', { name: detail.requesterName })}</p>
            <p className="text-callout text-text-2">
              {detail.ownerName ? t('owner', { name: detail.ownerName }) : t('noOwner')}
            </p>
            <p className="text-callout text-text-2">
              {t('opened', { when: whenText(detail.openedAt) })}
            </p>
            <TargetText label={t('firstReply')} reading={detail.firstResponse} />
            <TargetText label={t('resolution')} reading={detail.resolution} />
            {detail.status === 'waiting_employee' && (
              <p className="text-callout text-text-2">{t('clockPaused')}</p>
            )}
          </Card>
        }
      >
        <TabPanel value="conversation">
          <div className="flex flex-col gap-6">
            <Conversation detail={detail} />
            {failed?.error && <ErrorBanner text={errorText(failed.error)} testId="case-error" />}
            {detail.can.reply && (
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (reply.trim())
                    send.mutate({ caseId: id, body: reply.trim(), waitForEmployee: wait });
                }}
              >
                <Field label={t('reply')}>
                  <Textarea
                    rows={4}
                    maxLength={8000}
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    data-testid="case-reply-body"
                  />
                </Field>
                {detail.can.note && (
                  <label className="flex items-center gap-2 text-callout text-text-2">
                    <input
                      type="checkbox"
                      checked={wait}
                      onChange={(e) => setWait(e.target.checked)}
                      data-testid="case-wait"
                    />
                    {t('wait')}
                  </label>
                )}
                <div>
                  <Button
                    variant="primary"
                    type="submit"
                    loading={send.isPending}
                    disabled={!reply.trim()}
                    data-testid="case-reply-send"
                  >
                    {t('send')}
                  </Button>
                </div>
              </form>
            )}
            {detail.can.note && (
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (note.trim()) addNote.mutate({ caseId: id, body: note.trim() });
                }}
              >
                <Field label={t('note')} hint={t('noteHint')}>
                  <Textarea
                    rows={3}
                    maxLength={8000}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    data-testid="case-note-body"
                  />
                </Field>
                <div>
                  <Button
                    type="submit"
                    loading={addNote.isPending}
                    disabled={!note.trim()}
                    data-testid="case-note-send"
                  >
                    {t('saveNote')}
                  </Button>
                </div>
              </form>
            )}
            <div className="flex flex-wrap gap-2">
              {detail.can.assign && mine && detail.ownerUserId !== mine && (
                <Button
                  onClick={() => assign.mutate({ caseId: id, ownerUserId: mine })}
                  loading={assign.isPending}
                  data-testid="case-take"
                >
                  {t('take')}
                </Button>
              )}
              {detail.can.resolve && (
                <Button
                  variant="primary"
                  onClick={() => resolve.mutate({ caseId: id })}
                  loading={resolve.isPending}
                  data-testid="case-resolve"
                >
                  {t('resolve')}
                </Button>
              )}
              {detail.can.reopen && (
                <Button
                  onClick={() => reopen.mutate({ caseId: id, body: t('reopenWords') })}
                  loading={reopen.isPending}
                  data-testid="case-reopen"
                >
                  {t('reopen')}
                </Button>
              )}
              {detail.can.close && (
                <Button
                  onClick={() => close.mutate({ caseId: id })}
                  loading={close.isPending}
                  data-testid="case-close"
                >
                  {t('close')}
                </Button>
              )}
            </div>
          </div>
        </TabPanel>
      </RecordPage>
    </div>
  );
}

type Filter = 'all' | 'mine' | 'unassigned' | 'breaching';

/**
 * The team queue: the cases the desk may work, oldest first, with what is breaching.
 *
 * TESTIDS: queue-page, queue-filter, queue-list, case-row, queue-empty
 */
export function QueuePage({ initialFilter }: { initialFilter?: string | undefined }) {
  const t = useTranslations('helpdesk.queue');
  const errorText = useErrorText();
  const start: Filter =
    initialFilter === 'mine' || initialFilter === 'unassigned' || initialFilter === 'breaching'
      ? initialFilter
      : 'all';
  const [filter, setFilter] = useState<Filter>(start);
  const rows = trpc.helpdesk.cases.queue.useQuery({ filter }, { retry: false });
  return (
    <div data-testid="queue-page">
      <CollectionPage
        header={{ title: t('title'), subtitle: t('subtitle') }}
        above={
          <div data-testid="queue-filter">
            <SegmentedControl
              aria-label={t('filter')}
              value={filter}
              onValueChange={(next) => {
                setFilter(next);
                writeParams({ filter: next === 'all' ? null : next });
              }}
              options={(['all', 'mine', 'unassigned', 'breaching'] as const).map((f) => ({
                value: f,
                label: t(`filters.${f}` as never),
              }))}
            />
          </div>
        }
        table={
          <div data-testid="queue-list">
            <ListState
              query={rows}
              errorTitle={errorText(rows.error)}
              empty={{ title: t('emptyTitle'), description: t('emptyText') }}
            >
              {(list) => (
                <ul className="flex flex-col gap-3">
                  {list.map((row) => (
                    <CaseListItem key={row.id} row={row} showRequester />
                  ))}
                </ul>
              )}
            </ListState>
          </div>
        }
      />
    </div>
  );
}
