'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  SearchField,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { Dated, DATE_TOKEN } from './dated';
import { ReasonDialog } from './reason-dialog';
import { JoiningSectionNav } from './nav';
import { useJoiningError, useT, type MyTaskItem } from './hooks';

/**
 * The tasks of the signed-in person: the ones given to them and the open ones of a role they hold
 * that nobody has taken. Needs no hiring permission: owning a task is the right to see and finish it.
 */
export function MyTasksPage() {
  const t = useT('mine');
  const to = useT('owners');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const [closed, setClosed] = useState(false);
  const [search, setSearch] = useState('');
  const query = trpc.joining.task.mine.useQuery({ includeClosed: closed }, { retry: false });
  const [dialog, setDialog] = useState<{ task: MyTaskItem; kind: 'done' | 'notNeeded' } | null>(
    null,
  );
  const done = trpc.joining.task.complete.useMutation();
  const notNeeded = trpc.joining.task.notNeeded.useMutation();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const refresh = () => void utils.joining.invalidate();

  const q = search.trim().toLowerCase();
  const tasks = (query.data?.tasks ?? []).filter(
    (x) => !q || `${x.title} ${x.joinerName} ${x.positionTitle}`.toLowerCase().includes(q),
  );
  const open = tasks.filter((x) => x.status === 'open');
  const finished = tasks.filter((x) => x.status !== 'open');

  const row = (task: MyTaskItem) => (
    <li
      key={task.id}
      className="flex flex-col gap-3 border-b border-border py-4 last:border-b-0 sm:flex-row sm:items-start"
      data-testid="my-task"
    >
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium">{task.title}</p>
        <p className="mt-1 text-callout text-text-2">
          <Dated
            text={t('forJoiner', {
              name: task.joinerName,
              date: DATE_TOKEN,
              position: task.positionTitle,
            })}
            date={task.joiningDate}
          />
        </p>
        {task.description && <p className="mt-1 text-callout text-text-2">{task.description}</p>}
        <p className="mt-2 flex flex-wrap items-center gap-2 text-callout">
          <span data-testid="due">
            <Dated text={t('due', { date: DATE_TOKEN })} date={task.dueDate} />
          </span>
          {task.overdue && <Badge tone="negative">{t('overdue')}</Badge>}
          {task.blocksConversion && task.status === 'open' && (
            <Badge tone="warning">{t('blocks')}</Badge>
          )}
          <span className="text-text-2">{t('ownedBy', { owner: to(task.ownerKind) })}</span>
        </p>
        {task.status !== 'open' && (
          <p className="mt-2 text-callout text-text-2">
            {task.status === 'done' ? t('doneNote') : t('notNeededNote')}
            {task.note ? `: ${task.note}` : ''}
          </p>
        )}
      </div>
      {task.status === 'open' ? (
        <div className="flex gap-2">
          <Button
            variant="primary"
            leading={<Check aria-hidden="true" />}
            onClick={() => setDialog({ task, kind: 'done' })}
            data-testid="task-done"
          >
            {t('markDone')}
          </Button>
          <Button
            onClick={() => setDialog({ task, kind: 'notNeeded' })}
            data-testid="task-not-needed"
          >
            {t('notNeeded')}
          </Button>
        </div>
      ) : (
        <Badge tone={task.status === 'done' ? 'positive' : 'neutral'}>
          {t(`status.${task.status}`)}
        </Badge>
      )}
    </li>
  );

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Button onClick={() => setClosed((v) => !v)} data-testid="toggle-closed">
            {closed ? t('hideDone') : t('showDone')}
          </Button>
        }
        tabs={<JoiningSectionNav inHeader />}
      />
      <div className="mb-4 max-w-sm">
        <SearchField
          value={search}
          onValueChange={setSearch}
          placeholder={t('search')}
          aria-label={t('search')}
        />
      </div>
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} title={t('loadFailed')}>
            {errorText(query.error)}
          </LoadError>
        </div>
      )}
      {query.isLoading ? (
        <Skeleton className="h-48 w-full" rounded="card" />
      ) : query.isLoadingError ? null : tasks.length === 0 ? (
        <Card>
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {open.length > 0 && (
            <Card padding="md">
              <ul aria-label={t('openList')}>{open.map(row)}</ul>
            </Card>
          )}
          {open.length === 0 && (
            <Banner tone="positive" title={t('allDone')}>
              {t('allDoneBody')}
            </Banner>
          )}
          {finished.length > 0 && (
            <Card padding="md">
              <ul aria-label={t('doneList')}>{finished.map(row)}</ul>
            </Card>
          )}
        </div>
      )}
      <ReasonDialog
        open={dialog?.kind === 'done'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t('doneTitle')}
        label={t('noteLabel')}
        confirm={t('markDone')}
        optional
        loading={done.isPending}
        onConfirm={(note) =>
          dialog &&
          done.mutate(
            { taskId: dialog.task.id, ...(note ? { note } : {}) },
            {
              onSuccess: () => {
                setDialog(null);
                toast({ title: t('doneToast'), tone: 'positive' });
                refresh();
              },
              onError: fail,
            },
          )
        }
      />
      <ReasonDialog
        open={dialog?.kind === 'notNeeded'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t('notNeededTitle')}
        description={t('notNeededBody')}
        label={t('reasonLabel')}
        confirm={t('notNeeded')}
        loading={notNeeded.isPending}
        onConfirm={(reason) =>
          dialog &&
          notNeeded.mutate(
            { taskId: dialog.task.id, reason },
            {
              onSuccess: () => {
                setDialog(null);
                toast({ title: t('notNeededToast') });
                refresh();
              },
              onError: fail,
            },
          )
        }
      />
    </Page>
  );
}
