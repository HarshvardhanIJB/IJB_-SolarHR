'use client';

import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  LoadingRegion,
  Page,
  PageHeader,
  Select,
  Sheet,
  SheetContent,
  SkeletonTable,
  TabPanel,
  Tabs,
  formatDate,
  toast,
  useIsPhone,
} from '@solarhr/ui';
import { CheckCheck } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { usePollEvery } from '../../lib/user-activity';
import { trpc } from '../../trpc/client';
import { formatDays, useHomeErrorText, type HomeOutputs } from '../home/hooks';
import { LoadError } from '../load-error';
import { DelegationsPanel } from './delegations';
import { isBulkSafe, kindKey } from './kinds';
import { ListCell, ListTable } from './list-table';
import { RequestDetail } from './request-detail';
import { RequestStatus } from './status';
import { usePlainTitle } from './use-plain-title';

type Row = HomeOutputs['inbox']['list']['rows'][number];
/** What the lists need of a query: the answer, whether it failed and why. */
interface Answer<T> {
  data: T | undefined;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}
type Mine = HomeOutputs['inbox']['mine'][number];
type Tab = 'waiting' | 'mine' | 'delegations';

const AGE_STEPS = [0, 1, 3, 7] as const;

/** The approvals inbox (ESS-04): everything waiting for me, what I asked, and my delegations. */
export function InboxPage() {
  const t = useTranslations('home.inbox');
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const tab = (
    ['waiting', 'mine', 'delegations'].includes(params.get('tab') ?? '')
      ? params.get('tab')
      : 'waiting'
  ) as Tab;
  const requestId = params.get('request');
  const kind = params.get('kind') ?? '';

  const setParams = useCallback(
    (next: Record<string, string | null>) => {
      const q = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(next)) {
        if (value) q.set(key, value);
        else q.delete(key);
      }
      const text = q.toString();
      router.replace(text ? `${pathname}?${text}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );

  const waiting = trpc.home.inbox.list.useQuery(undefined, {
    refetchInterval: usePollEvery(30_000),
    retry: false,
  });
  const mine = trpc.home.inbox.mine.useQuery(undefined, { retry: false });
  const count = waiting.data?.rows.length ?? 0;

  return (
    <Page>
      {/* The tabs stand directly under the band: they are the header's one tab row. */}
      <PageHeader title={t('title')} subtitle={t('subtitle')} className="mb-1" />
      <Tabs
        value={tab}
        onValueChange={(v) => setParams({ tab: v === 'waiting' ? null : v, request: null })}
        aria-label={t('title')}
        items={[
          { value: 'waiting', label: t('tabs.waiting'), count },
          { value: 'mine', label: t('tabs.mine') },
          { value: 'delegations', label: t('tabs.delegations') },
        ]}
      >
        <TabPanel value="waiting" className="pt-4">
          <WaitingList
            query={waiting}
            kind={kind}
            onKind={(v) => setParams({ kind: v || null })}
            openId={tab === 'waiting' ? requestId : null}
            onOpen={(id) => setParams({ request: id })}
          />
        </TabPanel>
        <TabPanel value="mine" className="pt-4">
          <MineList
            query={mine}
            openId={tab === 'mine' ? requestId : null}
            onOpen={(id) => setParams({ request: id })}
          />
        </TabPanel>
        <TabPanel value="delegations" className="pt-4">
          <DelegationsPanel />
        </TabPanel>
      </Tabs>
    </Page>
  );
}

/** Rows move with the arrow keys (or J / K), X toggles the bulk tick, Enter opens: one tab stop. */
function useRowKeys() {
  const ref = useRef<HTMLElement>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (
      target.closest('input, textarea, [role="checkbox"]') &&
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp'
    )
      return;
    const rows = [...(ref.current?.querySelectorAll<HTMLElement>('[data-row-open]') ?? [])];
    const at = rows.indexOf(target.closest('[data-row-open]') as HTMLElement);
    const move = (to: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, to))];
      if (next) {
        event.preventDefault();
        next.focus();
      }
    };
    if (event.key === 'ArrowDown' || event.key === 'j') move(at + 1);
    else if (event.key === 'ArrowUp' || event.key === 'k') move(at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(rows.length - 1);
    else if (event.key === 'x' && at >= 0) {
      const box = rows[at]?.closest('li, tr')?.querySelector<HTMLElement>('[role="checkbox"]');
      if (box) {
        event.preventDefault();
        box.click();
      }
    }
  };
  return { ref, onKeyDown };
}

function WaitingList({
  query,
  kind,
  onKind,
  openId,
  onOpen,
}: {
  query: Answer<HomeOutputs['inbox']['list']>;
  kind: string;
  onKind: (kind: string) => void;
  openId: string | null;
  onOpen: (id: string | null) => void;
}) {
  const t = useTranslations('home.inbox');
  const tk = useTranslations('home.inbox.kinds');
  const errorText = useHomeErrorText();
  const plain = usePlainTitle();
  const utils = trpc.useUtils();
  const [age, setAge] = useState<string>('0');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const keys = useRowKeys();
  const phone = useIsPhone();
  const bulk = trpc.home.inbox.bulkApprove.useMutation();
  // After a decision the request is gone from the list: focus goes to the next one, not to the page top.
  const refocusFrom = useRef<number | null>(null);

  const data = query.data;
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const kinds = useMemo(() => [...new Set(rows.map((r) => r.entityType))].sort(), [rows]);
  const shown = rows.filter(
    (r) => (!kind || r.entityType === kind) && r.waitingDays >= Number(age),
  );
  const safeShown = shown.filter((r) => isBulkSafe(r.entityType));
  const shownCount = shown.length;
  useEffect(() => {
    const from = refocusFrom.current;
    if (from === null || openId !== null || shownCount >= from) return;
    // The decided request has left the list: focus the next one (nothing to focus when none is left).
    refocusFrom.current = null;
    keys.ref.current?.querySelector<HTMLElement>('[data-row-open]')?.focus();
  }, [shownCount, openId, keys.ref]);
  const chosen = shown.filter((r) => picked.has(r.requestId));
  const open = rows.find((r) => r.requestId === openId) ?? null;

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const approveChosen = async () => {
    try {
      const results = await bulk.mutateAsync({ ids: chosen.map((r) => r.requestId) });
      const ok = results.filter((r) => r.ok).length;
      const failed = results.length - ok;
      toast({
        tone: failed === 0 ? 'positive' : 'warning',
        title: failed === 0 ? t('bulk.done', { count: ok }) : t('bulk.partial', { ok, failed }),
      });
      setPicked(new Set());
      await Promise.all([utils.home.invalidate(), utils.approvals.invalidate()]);
    } catch (error) {
      toast({ tone: 'negative', title: errorText(error) });
    }
  };

  // Replaces the list only when nothing was loaded; a refresh that fails keeps the list, with the error above it.
  if (query.isError && !query.data) {
    return (
      <LoadError query={query} title={t('loadFailed')}>
        {errorText(query.error)}
      </LoadError>
    );
  }
  if (!query.data) return <ListSkeleton label={t('loading')} />;

  return (
    <div className="flex flex-col gap-4">
      {query.isError && (
        <LoadError query={query} title={t('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      )}
      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label={t('filter.kind')}
            value={kind || 'all'}
            onValueChange={(v) => onKind(v === 'all' ? '' : v)}
            options={[
              { value: 'all', label: t('filter.allKinds') },
              ...kinds.map((k) => ({ value: k, label: tk(`${kindKey(k)}.name` as never) })),
            ]}
            className="w-full sm:w-56"
          />
          <Select
            aria-label={t('filter.age')}
            value={age}
            onValueChange={setAge}
            options={AGE_STEPS.map((d) => ({
              value: String(d),
              label: d === 0 ? t('filter.anyAge') : t('filter.olderThan', { days: d }),
            }))}
            className="w-full sm:w-48"
          />
          {safeShown.length > 0 && (
            <Button
              variant="ghost"
              leading={<CheckCheck />}
              onClick={() =>
                setPicked(
                  chosen.length === safeShown.length
                    ? new Set()
                    : new Set(safeShown.map((r) => r.requestId)),
                )
              }
              data-testid="select-routine"
            >
              {chosen.length === safeShown.length && chosen.length > 0
                ? t('bulk.clear')
                : t('bulk.selectRoutine', { count: safeShown.length })}
            </Button>
          )}
        </div>
      )}
      {safeShown.length > 0 && (
        <p className="max-w-[75ch] text-callout text-text-2">{t('bulk.help')}</p>
      )}

      {shown.length === 0 ? (
        <div className="rounded-card border border-border bg-surface">
          <EmptyState
            illustration="inbox"
            title={rows.length === 0 ? t('emptyTitle') : t('noMatchTitle')}
            description={rows.length === 0 ? t('emptyBody') : t('noMatchBody')}
            {...(rows.length > 0
              ? {
                  action: (
                    <Button
                      size="sm"
                      onClick={() => {
                        setAge('0');
                        onKind('');
                      }}
                    >
                      {t('filter.clear')}
                    </Button>
                  ),
                }
              : {})}
          />
        </div>
      ) : phone ? (
        <ul
          ref={keys.ref as RefObject<HTMLUListElement | null>}
          onKeyDown={keys.onKeyDown}
          className="divide-y divide-border rounded-card border border-border bg-surface"
          data-testid="inbox-list"
        >
          {shown.map((row, index) => (
            <li key={row.requestId} className="flex items-stretch" data-testid="inbox-row">
              {safeShown.length > 0 && (
                <span className="grid w-11 shrink-0 place-items-center">
                  {isBulkSafe(row.entityType) && (
                    <Checkbox
                      aria-label={t('bulk.pick', { title: plain(row.title) })}
                      checked={picked.has(row.requestId)}
                      onCheckedChange={() => toggle(row.requestId)}
                    />
                  )}
                </span>
              )}
              <button
                type="button"
                data-row-open
                data-testid={`inbox-open-${row.entityType}`}
                tabIndex={index === 0 || row.requestId === openId ? 0 : -1}
                onClick={() => onOpen(row.requestId)}
                className="flex min-h-[64px] min-w-0 flex-1 items-center gap-3 py-2.5 pr-4 text-left first:pl-4 active:bg-hover focus-visible:-outline-offset-2"
              >
                <PhoneRow row={row} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <ListTable
          label={t('tabs.waiting')}
          bodyRef={keys.ref as RefObject<HTMLTableSectionElement | null>}
          onKeyDown={keys.onKeyDown}
          testId="inbox-list"
          columns={[
            ...(safeShown.length > 0
              ? [{ id: 'pick', label: t('columns.pick'), hidden: true, className: 'w-10' }]
              : []),
            { id: 'request', label: t('columns.request') },
            { id: 'kind', label: t('columns.kind') },
            { id: 'askedBy', label: t('columns.askedBy') },
            { id: 'step', label: t('columns.step') },
            { id: 'since', label: t('columns.since'), align: 'right' as const },
          ]}
        >
          {shown.map((row, index) => (
            <tr
              key={row.requestId}
              data-testid="inbox-row"
              onClick={() => onOpen(row.requestId)}
              className={
                row.requestId === openId ? 'bg-selected' : 'cursor-pointer hover:bg-row-hover'
              }
            >
              {safeShown.length > 0 && (
                <td
                  className="w-10 border-b border-border pl-4"
                  onClick={(e) => e.stopPropagation()}
                >
                  {isBulkSafe(row.entityType) && (
                    <Checkbox
                      aria-label={t('bulk.pick', { title: plain(row.title) })}
                      checked={picked.has(row.requestId)}
                      onCheckedChange={() => toggle(row.requestId)}
                    />
                  )}
                </td>
              )}
              {/* Takes the width the other columns leave, and cuts a long title instead of growing. */}
              <ListCell className="w-full max-w-0">
                <button
                  type="button"
                  data-row-open
                  data-testid={`inbox-open-${row.entityType}`}
                  tabIndex={index === 0 || row.requestId === openId ? 0 : -1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(row.requestId);
                  }}
                  className="flex w-full min-w-0 flex-col rounded-control text-left"
                >
                  <span className="truncate font-medium">{plain(row.title)}</span>
                  <RowSummaryLine summary={row.summary} />
                </button>
              </ListCell>
              <ListCell className="whitespace-nowrap">
                {tk(`${kindKey(row.entityType)}.name` as never)}
              </ListCell>
              <ListCell className="whitespace-nowrap">
                {row.makerName ?? t('row.someone')}
                {row.delegatedBy && (
                  <span className="block text-text-2">
                    {t('row.delegatedBy', { name: row.delegatedBy })}
                  </span>
                )}
              </ListCell>
              <ListCell className="max-w-48 truncate text-text-2">{row.stepName}</ListCell>
              <ListCell align="right">
                <span className="inline-flex items-center gap-2">
                  {row.overdue && <Badge tone="warning">{t('row.overdue')}</Badge>}
                  <time dateTime={row.submittedOn}>
                    {t('row.waiting', { count: row.waitingDays })}
                  </time>
                </span>
              </ListCell>
            </tr>
          ))}
        </ListTable>
      )}

      {chosen.length > 0 && (
        <div
          role="region"
          aria-label={t('bulk.bar')}
          className="fixed inset-x-3 bottom-[calc(72px+env(safe-area-inset-bottom))] z-30 flex items-center gap-3 rounded-card border border-border bg-surface p-3 shadow-popover md:bottom-6 md:left-1/2 md:right-auto md:w-[min(520px,calc(100vw-48px))] md:-translate-x-1/2"
        >
          <p className="num min-w-0 flex-1 truncate px-1 text-body font-medium">
            {t('bulk.selected', { count: chosen.length })}
          </p>
          <Button variant="ghost" onClick={() => setPicked(new Set())}>
            {t('bulk.clear')}
          </Button>
          <Button
            variant="primary"
            loading={bulk.isPending}
            onClick={() => void approveChosen()}
            data-testid="bulk-approve"
          >
            {t('bulk.approve', { count: chosen.length })}
          </Button>
        </div>
      )}

      <Sheet open={open !== null} onOpenChange={(o) => !o && onOpen(null)}>
        {open && (
          <SheetContent title={t('detail.title')} size="lg">
            <RequestDetail
              requestId={open.requestId}
              delegatedBy={open.delegatedBy}
              onDone={() => {
                refocusFrom.current = shownCount;
                onOpen(null);
              }}
            />
          </SheetContent>
        )}
      </Sheet>
    </div>
  );
}

/** One line of fact under a request that can be approved together (type, days, start of the reason). */
function RowSummaryLine({ summary }: { summary: Row['summary'] }) {
  const t = useTranslations('home.inbox.row');
  const tf = useTranslations('home.inbox.facts');
  if (!summary) return null;
  const say = t as unknown as (key: string, values: Record<string, string | number>) => string;
  const kinds = tf as unknown as (key: string) => string;
  const reason = summary.reason.length > 80 ? `${summary.reason.slice(0, 77)}…` : summary.reason;
  const text =
    summary.kind === 'leave_request'
      ? say('summaryLeave', {
          type: summary.typeName ?? '',
          days: tf('days', { count: Number(formatDays(summary.milliDays ?? 0)) }),
          reason,
        })
      : summary.kind === 'leave_cancellation'
        ? say('summaryCancellation', {
            type: summary.typeName ?? '',
            date: formatDate(summary.cancelFrom ?? '', 'en-IN', 'short'),
            reason,
          })
        : say('summaryCorrection', { kind: kinds(`correctionKind.${summary.correction}`), reason });
  return <span className="truncate text-callout text-text-2">{text}</span>;
}

/** Phone: what is asked and by whom on the left, how long it has waited on the right. */
function PhoneRow({ row }: { row: Row }) {
  const t = useTranslations('home.inbox');
  const tk = useTranslations('home.inbox.kinds');
  const plain = usePlainTitle();
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body font-medium">{plain(row.title)}</span>
        <span className="truncate text-callout text-text-2">
          {tk(`${kindKey(row.entityType)}.name` as never)}
          {' · '}
          {row.makerName ?? t('row.someone')}
        </span>
        <RowSummaryLine summary={row.summary} />
        {row.delegatedBy && (
          <span className="truncate text-callout text-text-2">
            {t('row.delegatedBy', { name: row.delegatedBy })}
          </span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1 text-right">
        <span className="num text-callout">{t('row.waiting', { count: row.waitingDays })}</span>
        {row.overdue && <Badge tone="warning">{t('row.overdue')}</Badge>}
      </span>
    </>
  );
}

function MineList({
  query,
  openId,
  onOpen,
}: {
  query: Answer<HomeOutputs['inbox']['mine']>;
  openId: string | null;
  onOpen: (id: string | null) => void;
}) {
  const t = useTranslations('home.inbox');
  const tk = useTranslations('home.inbox.kinds');
  const errorText = useHomeErrorText();
  const plain = usePlainTitle();
  const keys = useRowKeys();
  const phone = useIsPhone();
  if (query.isError && !query.data) {
    return (
      <LoadError query={query} title={t('loadFailed')}>
        {errorText(query.error)}
      </LoadError>
    );
  }
  if (!query.data) return <ListSkeleton label={t('loading')} />;
  const rows: Mine[] = query.data;
  return (
    <div className="flex flex-col gap-4">
      {query.isError && (
        <LoadError query={query} title={t('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      )}
      {rows.length === 0 ? (
        <div className="rounded-card border border-border bg-surface">
          <EmptyState
            illustration="inbox"
            title={t('mine.emptyTitle')}
            description={t('mine.emptyBody')}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-3" data-testid="mine-list">
          <p className="text-callout text-text-2">{t('mine.someoneElse')}</p>
          {phone ? (
            <ul
              ref={keys.ref as RefObject<HTMLUListElement | null>}
              onKeyDown={keys.onKeyDown}
              className="divide-y divide-border rounded-card border border-border bg-surface"
            >
              {rows.map((row, index) => (
                <li key={row.id}>
                  <button
                    type="button"
                    data-row-open
                    tabIndex={index === 0 ? 0 : -1}
                    onClick={() => onOpen(row.id)}
                    className="flex min-h-[64px] w-full items-center gap-3 px-4 py-2.5 text-left active:bg-hover focus-visible:-outline-offset-2"
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-body font-medium">{plain(row.title)}</span>
                      <span className="truncate text-callout text-text-2">
                        {tk(`${kindKey(row.entityType)}.name` as never)}
                        {' · '}
                        {formatDate(row.submittedOn, 'en-IN', 'short')}
                      </span>
                      {row.status === 'pending' && row.stepName && (
                        <span className="truncate text-callout text-text-2">{row.stepName}</span>
                      )}
                    </span>
                    <RequestStatus status={row.status} closedByHr={row.closedByHr} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <ListTable
              label={t('tabs.mine')}
              bodyRef={keys.ref as RefObject<HTMLTableSectionElement | null>}
              onKeyDown={keys.onKeyDown}
              columns={[
                { id: 'request', label: t('columns.request') },
                { id: 'kind', label: t('columns.kind') },
                { id: 'status', label: t('columns.status') },
                { id: 'step', label: t('columns.step') },
                { id: 'askedOn', label: t('columns.askedOn'), align: 'right' },
              ]}
            >
              {rows.map((row, index) => (
                <tr
                  key={row.id}
                  onClick={() => onOpen(row.id)}
                  className={
                    row.id === openId ? 'bg-selected' : 'cursor-pointer hover:bg-row-hover'
                  }
                >
                  <ListCell className="w-full max-w-0">
                    <button
                      type="button"
                      data-row-open
                      tabIndex={index === 0 ? 0 : -1}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpen(row.id);
                      }}
                      className="block w-full truncate rounded-control text-left font-medium"
                    >
                      {plain(row.title)}
                    </button>
                  </ListCell>
                  <ListCell className="whitespace-nowrap">
                    {tk(`${kindKey(row.entityType)}.name` as never)}
                  </ListCell>
                  <ListCell>
                    <RequestStatus status={row.status} closedByHr={row.closedByHr} />
                  </ListCell>
                  <ListCell className="max-w-48 truncate text-text-2">
                    {row.status === 'pending' && row.stepName ? row.stepName : '—'}
                  </ListCell>
                  <ListCell align="right">{formatDate(row.submittedOn, 'en-IN', 'short')}</ListCell>
                </tr>
              ))}
            </ListTable>
          )}
        </div>
      )}
      <Sheet open={openId !== null} onOpenChange={(o) => !o && onOpen(null)}>
        {openId && (
          <SheetContent title={t('detail.title')} size="lg">
            <RequestDetail requestId={openId} onDone={() => onOpen(null)} />
          </SheetContent>
        )}
      </Sheet>
    </div>
  );
}

/** The list's own shape: column heads, then rows. */
function ListSkeleton({ label }: { label: string }) {
  return (
    <LoadingRegion label={label}>
      <div className="rounded-card border border-border bg-surface">
        <SkeletonTable />
      </div>
    </LoadingRegion>
  );
}
