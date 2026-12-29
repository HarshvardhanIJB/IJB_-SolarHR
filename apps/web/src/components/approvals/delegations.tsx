'use client';

import {
  Badge,
  Button,
  DatePicker,
  EmptyState,
  Field,
  Input,
  SearchField,
  Sheet,
  SheetContent,
  SkeletonTable,
  addDays,
  formatDate,
  toast,
  useIsPhone,
} from '@solarhr/ui';
import { UserPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { useHomeErrorText, type HomeOutputs } from '../home/hooks';
import { LoadError } from '../load-error';
import { useEscapeClose } from '../org-chart/use-escape';
import { ListCell, ListTable } from './list-table';

type Delegation = HomeOutputs['delegations']['list']['delegations'][number];

/** Delegations: who may decide for me and for whom I decide; set one, revoke one. */
export function DelegationsPanel() {
  const t = useTranslations('home.inbox.delegations');
  const errorText = useHomeErrorText();
  const utils = trpc.useUtils();
  const list = trpc.home.delegations.list.useQuery(undefined, { retry: false });
  const revoke = trpc.approvals.delegations.revoke.useMutation({
    onSuccess: async () => {
      toast({ tone: 'positive', title: t('revoked') });
      await Promise.all([utils.home.invalidate(), utils.approvals.invalidate()]);
    },
    onError: (error) => toast({ tone: 'negative', title: errorText(error) }),
  });
  const [creating, setCreating] = useState(false);
  const phone = useIsPhone();

  if (list.isLoadingError) {
    return (
      <LoadError query={list} title={t('loadFailed')}>
        {errorText(list.error)}
      </LoadError>
    );
  }
  if (!list.data)
    return (
      <div className="rounded-card border border-border bg-surface">
        <SkeletonTable rows={4} />
      </div>
    );
  const rows = list.data.delegations;
  const revokeButton = (row: Delegation) =>
    (row.state === 'active' || row.state === 'upcoming') &&
    row.direction === 'given' && (
      <Button
        size="sm"
        loading={revoke.isPending && revoke.variables?.id === row.id}
        onClick={() => revoke.mutate({ id: row.id })}
      >
        {t('revoke')}
      </Button>
    );
  return (
    <div className="flex flex-col gap-4">
      {list.isError && (
        <LoadError query={list} title={t('loadFailed')}>
          {errorText(list.error)}
        </LoadError>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-callout text-text-2">{t('intro')}</p>
        <Button
          variant="primary"
          leading={<UserPlus />}
          onClick={() => setCreating(true)}
          data-testid="delegation-new"
        >
          {t('set')}
        </Button>
      </div>
      {rows.length === 0 ? (
        <div className="rounded-card border border-border bg-surface">
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        </div>
      ) : phone ? (
        <ul
          className="divide-y divide-border rounded-card border border-border bg-surface"
          data-testid="delegation-list"
        >
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-3 px-4 py-3">
              <DelegationRow row={row} />
              {revokeButton(row)}
            </li>
          ))}
        </ul>
      ) : (
        <ListTable
          label={t('columns.who')}
          testId="delegation-list"
          columns={[
            { id: 'who', label: t('columns.who') },
            { id: 'dates', label: t('columns.dates') },
            { id: 'kinds', label: t('columns.kinds') },
            { id: 'reason', label: t('columns.reason') },
            { id: 'state', label: t('columns.state') },
            { id: 'actions', label: t('columns.actions'), hidden: true },
          ]}
        >
          {rows.map((row) => (
            <DelegationTableRow key={row.id} row={row} action={revokeButton(row)} />
          ))}
        </ListTable>
      )}
      <DelegationDialog open={creating} onOpenChange={setCreating} today={list.data.today} />
    </div>
  );
}

/** A delegation in words: who hands over to whom, the days, and the kinds of request it covers. */
function useDelegationWords(row: Delegation) {
  const t = useTranslations('home.inbox.delegations');
  const tk = useTranslations('home.inbox.kinds');
  return {
    who:
      row.direction === 'given'
        ? t('given', { name: row.otherName ?? t('someone') })
        : t('received', { name: row.otherName ?? t('someone') }),
    dates: `${formatDate(row.startsOn, 'en-IN', 'short')} – ${formatDate(row.endsOn, 'en-IN', 'short')}`,
    kinds: row.entityTypes
      ? row.entityTypes.map((type) => tk(`${type.replace(/\./g, '_')}.name` as never)).join(', ')
      : t('allKinds'),
    state: (
      <Badge tone={row.state === 'active' ? 'positive' : 'neutral'}>
        {t(`state.${row.state}`)}
      </Badge>
    ),
  };
}

function DelegationTableRow({ row, action }: { row: Delegation; action: ReactNode }) {
  const words = useDelegationWords(row);
  return (
    <tr>
      <ListCell className="whitespace-nowrap font-medium">{words.who}</ListCell>
      <ListCell className="num whitespace-nowrap">{words.dates}</ListCell>
      <ListCell className="min-w-40 text-pretty">{words.kinds}</ListCell>
      <ListCell className="min-w-40 text-pretty">{row.reason || '—'}</ListCell>
      <ListCell>{words.state}</ListCell>
      <ListCell align="right">{action}</ListCell>
    </tr>
  );
}

function DelegationRow({ row }: { row: Delegation }) {
  const words = useDelegationWords(row);
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="text-body font-medium">{words.who}</span>
      <span className="num text-callout text-text-2">
        {words.dates} · {words.kinds}
      </span>
      {row.reason && <span className="text-callout text-text-2">{row.reason}</span>}
      <span>{words.state}</span>
    </span>
  );
}

function DelegationDialog({
  open,
  onOpenChange,
  today,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** The organisation's date, from the server. */
  today: string;
}) {
  useEscapeClose(open, () => onOpenChange(false));
  const t = useTranslations('home.inbox.delegations');
  const errorText = useHomeErrorText();
  const utils = trpc.useUtils();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<{ userId: string; name: string } | null>(null);
  const [from, setFrom] = useState<string | null>(today);
  const [to, setTo] = useState<string | null>(addDays(today, 7));
  const [reason, setReason] = useState('');
  const deferred = useDeferredValue(q.trim());
  const found = trpc.home.delegations.candidates.useQuery(
    { q: deferred },
    { enabled: open && deferred.length >= 2 && !picked, retry: false },
  );
  const create = trpc.approvals.delegations.create.useMutation({
    onSuccess: async () => {
      toast({ tone: 'positive', title: t('created') });
      setPicked(null);
      setQ('');
      setReason('');
      onOpenChange(false);
      await Promise.all([utils.home.invalidate(), utils.approvals.invalidate()]);
    },
    onError: (error) => toast({ tone: 'negative', title: errorText(error) }),
  });
  const valid = picked && from && to && to >= from;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('dialogTitle')}
        description={t('dialogBody')}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={create.isPending}
              disabled={!valid}
              data-testid="delegation-save"
              onClick={() =>
                valid &&
                create.mutate({
                  delegateId: picked.userId,
                  startsOn: from,
                  endsOn: to,
                  ...(reason.trim() ? { reason: reason.trim() } : {}),
                })
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('delegate')}>
            {picked ? (
              <div className="flex items-center justify-between gap-2 rounded-control border border-border px-3 py-2">
                <span className="text-body font-medium" data-testid="delegate-picked">
                  {picked.name}
                </span>
                <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>
                  {t('change')}
                </Button>
              </div>
            ) : (
              <>
                <SearchField
                  value={q}
                  onValueChange={setQ}
                  placeholder={t('searchPlaceholder')}
                  aria-label={t('delegate')}
                  data-testid="delegate-search"
                />
                {deferred.length >= 2 && (
                  <ul
                    className="mt-2 flex max-h-48 flex-col overflow-y-auto"
                    data-testid="delegate-results"
                  >
                    {found.isLoadingError && (
                      <li>
                        <LoadError query={found} />
                      </li>
                    )}
                    {!found.isLoadingError &&
                      (found.data ?? []).length === 0 &&
                      !found.isLoading && (
                        <li className="px-1 py-2 text-callout text-text-2">{t('noMatch')}</li>
                      )}
                    {(found.data ?? []).map((p) => (
                      <li key={p.userId}>
                        <button
                          type="button"
                          onClick={() => setPicked({ userId: p.userId, name: p.name })}
                          className="flex min-h-11 w-full flex-col items-start justify-center rounded-control px-2 text-left hover:bg-hover focus-visible:-outline-offset-2"
                        >
                          <span className="text-body font-medium">{p.name}</span>
                          {p.title && <span className="text-callout text-text-2">{p.title}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('from')}>
              <DatePicker
                value={from}
                onValueChange={setFrom}
                today={today}
                aria-label={t('from')}
              />
            </Field>
            <Field label={t('to')}>
              <DatePicker
                value={to}
                onValueChange={setTo}
                today={today}
                min={from ?? today}
                aria-label={t('to')}
              />
            </Field>
          </div>
          <Field label={t('reason')} optionalLabel={t('optional')}>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
          </Field>
        </div>
      </SheetContent>
    </Sheet>
  );
}
