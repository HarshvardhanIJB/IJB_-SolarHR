'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Kbd,
  Page,
  PageHeader,
  PageSkeleton,
  ProgressBar,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Check, ChevronLeft, ChevronRight, SkipForward } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { useCan } from '../org/hooks';
import { ProvenanceBlock } from './field-card';
import { LoadError } from '../load-error';
import { useRulesError } from './hooks';
import { NoAccess } from './no-access';
import { ConfidenceBadge } from './status';
import { ValueView } from './value-view';

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

/**
 * Sign-off: walks a reviewer through the unverified fields of one version, one at a time: the
 * value, where it comes from, what to confirm. Verify needs a note; skipped fields stay open.
 * Keyboard: Ctrl/⌘+Enter verify, S skip, ← → move, V jump to the note.
 */
export function SignoffPage({ versionId }: { versionId: string }) {
  const t = useTranslations('rules.signoff');
  const ts = useTranslations('rules.states');
  const errorText = useRulesError();
  const utils = trpc.useUtils();
  const { can, ready } = useCan();
  const queue = trpc.rules.signoff.queue.useQuery({ versionId }, { retry: false });
  const [index, setIndex] = useState(0);
  const [note, setNote] = useState('');
  const [srcTitle, setSrcTitle] = useState('');
  const [srcUrl, setSrcUrl] = useState('');
  const [skipped, setSkipped] = useState<string[]>([]);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const verify = trpc.rules.signoff.verify.useMutation({
    onSuccess: (result) => {
      toast({ title: result.versionVerified ? t('versionDone') : t('verified'), tone: 'positive' });
      setNote('');
      setSrcTitle('');
      setSrcUrl('');
      // Leave the note field so the shortcuts (skip, move) work for the next value.
      document.getElementById('signoff-field')?.focus();
      void utils.rules.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  const data = queue.data;
  const items = data?.queue ?? [];
  const safeIndex = Math.min(index, Math.max(items.length - 1, 0));
  const current = items[safeIndex];
  const total = data?.total ?? 0;
  const done = data?.verified ?? 0;

  const move = useCallback(
    (delta: number) => {
      if (items.length === 0) return;
      setIndex((i) => (Math.min(i, items.length - 1) + delta + items.length) % items.length);
      setNote('');
    },
    [items.length],
  );
  const submit = useCallback(() => {
    if (!current || !current.canVerify || note.trim().length < 3 || verify.isPending) return;
    verify.mutate({
      versionId,
      field: current.field,
      note: note.trim(),
      ...(srcTitle.trim()
        ? {
            source: {
              title: srcTitle.trim(),
              ...(srcUrl.trim() ? { url: srcUrl.trim() } : {}),
              kind: 'primary' as const,
            },
          }
        : {}),
    });
  }, [current, note, srcTitle, srcUrl, verify, versionId]);
  const skip = useCallback(() => {
    if (!current) return;
    setSkipped((s) => [...new Set([...s, current.field])]);
    move(1);
  }, [current, move]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        submit();
        return;
      }
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'v' || e.key === 'V') {
        e.preventDefault();
        noteRef.current?.focus();
      } else if (e.key === 's' || e.key === 'S') skip();
      else if (e.key === 'ArrowRight' || e.key === 'n') move(1);
      else if (e.key === 'ArrowLeft' || e.key === 'p') move(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submit, skip, move]);

  if (queue.isLoading || !ready) return <PageSkeleton kind="record" label={t('loading')} />;
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(queue))
    return (
      <Page>
        <LoadError query={queue} />
      </Page>
    );
  if (queue.isLoadingError || !data || queue.error?.data?.code === 'FORBIDDEN') {
    return queue.error?.data?.code === 'FORBIDDEN' ? (
      <NoAccess />
    ) : (
      <Page>
        <Card>
          <EmptyState
            illustration="search"
            title={t('notFoundTitle')}
            description={t('notFoundBody')}
            action={
              <Button asChild>
                <Link href="/staff/settings/rules">{t('back')}</Link>
              </Button>
            }
          />
        </Card>
      </Page>
    );
  }
  if (!can('rules.value.verify')) return <NoAccess />;
  const v = data.version;
  const baseKey = v.packKey.replace(/:regime$/, '');
  const place = v.scope.state ? `${ts(v.scope.state as never)} (${v.scope.state})` : t('allIndia');

  return (
    <Page width="reading">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle', { pack: baseKey, place, date: v.effectiveFrom })}
        back={{ href: `/staff/settings/rules/${baseKey}`, label: t('back') }}
        size="medium"
      />
      {/* A refresh that failed keeps the review on screen, with the error above it. */}
      {queue.isError && (
        <div className="mb-6">
          <LoadError query={queue} />
        </div>
      )}
      <p className="mb-4 text-callout text-text-2">{t('rule')}</p>
      <div className="mb-6 flex flex-col gap-2">
        <ProgressBar
          value={total === 0 ? 100 : Math.round((done / total) * 100)}
          label={t('progress', { done, total })}
          tone="positive"
        />
        <p className="text-callout text-text-2" aria-live="polite">
          {t('progress', { done, total })}
          {skipped.length > 0 ? ` · ${t('skipped', { count: skipped.length })}` : ''}
        </p>
      </div>
      {!current ? (
        <Card>
          <EmptyState
            illustration="inbox"
            title={t('allDoneTitle')}
            description={t('allDoneBody')}
            action={
              <Button asChild variant="primary">
                <Link href={`/staff/settings/rules/${baseKey}`}>{t('back')}</Link>
              </Button>
            }
          />
        </Card>
      ) : (
        <Card as="section" aria-labelledby="signoff-field" className="flex flex-col gap-5">
          <header className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-caption text-text-2">
                {t('position', { index: safeIndex + 1, count: items.length })}
              </p>
              <h2 id="signoff-field" tabIndex={-1} className="text-title-2 outline-none">
                {current.label ?? current.field}
              </h2>
              <p className="font-mono text-caption text-text-2">{current.field}</p>
            </div>
            <ConfidenceBadge confidence={current.confidence} sources={current.sources} />
          </header>
          <div className="min-w-0">
            <ValueView value={current.value} label={current.label ?? current.field} />
          </div>
          {current.review && (
            <div className="rounded-control bg-accent-soft px-4 py-3 text-body text-accent-ink">
              <p className="text-caption font-medium uppercase tracking-wide">
                {t('confirmTitle')}
              </p>
              <p>{current.review}</p>
            </div>
          )}
          <ProvenanceBlock field={{ ...current, review: '' }} />
          {!current.canVerify && (
            <Banner tone="warning" title={t('ownTitle')}>
              {t('ownBody')}
            </Banner>
          )}
          <Field label={t('note')} hint={t('noteHint')} required>
            <Textarea
              ref={noteRef}
              rows={3}
              value={note}
              disabled={!current.canVerify}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <details className="rounded-control border border-border px-3 py-2">
            <summary className="cursor-pointer text-callout outline-none focus-visible:ring-3 focus-visible:ring-accent-soft">
              {t('correctSource')}
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label={t('sourceTitle')}>
                <Input value={srcTitle} onChange={(e) => setSrcTitle(e.target.value)} />
              </Field>
              <Field label={t('sourceUrl')} optionalLabel={t('optional')}>
                <Input inputMode="url" value={srcUrl} onChange={(e) => setSrcUrl(e.target.value)} />
              </Field>
            </div>
          </details>
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <div className="flex gap-2">
              <Button
                aria-label={t('previous')}
                leading={<ChevronLeft />}
                onClick={() => move(-1)}
                disabled={items.length < 2}
              >
                {t('previous')}
              </Button>
              <Button aria-label={t('skip')} leading={<SkipForward />} onClick={skip}>
                {t('skip')}
              </Button>
              <Button
                aria-label={t('next')}
                trailing={<ChevronRight />}
                onClick={() => move(1)}
                disabled={items.length < 2}
              >
                {t('next')}
              </Button>
            </div>
            <Button
              variant="primary"
              leading={<Check />}
              loading={verify.isPending}
              disabled={!current.canVerify || note.trim().length < 3}
              onClick={submit}
            >
              {t('verify')}
            </Button>
          </footer>
          <p
            className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-text-2"
            aria-label={t('shortcuts')}
          >
            <span className="inline-flex items-center gap-1.5">
              <Kbd combo="mod+enter" /> {t('keys.verify')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Kbd combo="s" /> {t('keys.skip')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Kbd combo="left" />
              <Kbd combo="right" /> {t('keys.move')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Kbd combo="v" /> {t('keys.note')}
            </span>
          </p>
        </Card>
      )}
      <p className="mt-4 flex items-center gap-2 text-callout text-text-2">
        <Badge tone="neutral">{t('version')}</Badge>{' '}
        <span className="font-mono text-caption">{v.versionKey}</span>
      </p>
    </Page>
  );
}
