'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
  Switch,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { dayFirst } from '../helpdesk/hooks';
import { LoadError } from '../load-error';
import { useErrorText, type MyTask } from './hooks';

function TaskCard({ task }: { task: MyTask }) {
  const t = useTranslations('automation.tasks');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const refresh = () => Promise.all([utils.automation.tasks.invalidate(), utils.home.invalidate()]);
  const item = trpc.automation.tasks.setItem.useMutation({ onSuccess: refresh });
  const complete = trpc.automation.tasks.complete.useMutation({
    onSuccess: async () => {
      await refresh();
      toast({ title: t('saved'), tone: 'positive' });
    },
  });
  const open = task.status === 'open';
  const failed = item.error ?? complete.error;
  return (
    <li>
      <Card className="flex flex-col gap-3" data-testid="task-row">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <span className="min-w-0 break-words text-body font-medium text-text">{task.title}</span>
          {!open ? (
            <Badge tone="positive">{t('finished')}</Badge>
          ) : (
            <Badge tone={task.overdue ? 'negative' : 'neutral'}>
              {t(task.overdue ? 'overdue' : 'due', { date: dayFirst(task.dueDate) })}
            </Badge>
          )}
        </div>
        {task.items.length > 0 && (
          <div className="flex flex-col gap-2">
            {task.items.map((step, index) => (
              <Checkbox
                key={index}
                label={step.text}
                checked={step.done}
                disabled={!open || item.isPending}
                onCheckedChange={(on) => item.mutate({ taskId: task.id, index, done: on === true })}
              />
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-footnote text-text-2">{t('from', { name: task.ruleName })}</span>
          {open && (
            <Button
              size="sm"
              loading={complete.isPending}
              onClick={() => complete.mutate({ id: task.id })}
              data-testid="task-done"
            >
              {t('done')}
            </Button>
          )}
        </div>
        {failed && <Banner tone="negative" title={errorText(failed)} />}
      </Card>
    </li>
  );
}

/** The tasks automation rules made for the person looking. */
export function TasksPage() {
  const t = useTranslations('automation.tasks');
  const errorText = useErrorText();
  const [includeDone, setIncludeDone] = useState(false);
  const tasks = trpc.automation.tasks.mine.useQuery({ includeDone }, { retry: false });
  return (
    <Page width="reading">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="flex flex-col gap-4" data-testid="tasks-page">
        <Switch label={t('showDone')} checked={includeDone} onCheckedChange={setIncludeDone} />
        {tasks.isError && !tasks.data ? (
          <LoadError query={tasks} title={errorText(tasks.error)}>
            {t('errorTitle')}
          </LoadError>
        ) : !tasks.data ? (
          <div role="status" aria-busy="true" className="flex flex-col gap-3">
            <Skeleton className="h-24" rounded="card" />
            <Skeleton className="h-24" rounded="card" />
          </div>
        ) : tasks.data.tasks.length === 0 ? (
          <EmptyState illustration="done" title={t('emptyTitle')} description={t('emptyText')} />
        ) : (
          <ul className="flex flex-col gap-3">
            {tasks.data.tasks.map((task) => (
              <TaskCard key={task.id} task={task} />
            ))}
          </ul>
        )}
      </div>
    </Page>
  );
}
