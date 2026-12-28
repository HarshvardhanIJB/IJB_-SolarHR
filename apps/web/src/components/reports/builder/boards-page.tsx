'use client';

import {
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';

/** Your dashboards and those shared with you. */
export function BoardsPage() {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  const boards = trpc.reports.boards.list.useQuery(undefined, { retry: false });
  const [name, setName] = useState('');
  const create = trpc.reports.boards.create.useMutation({
    onSuccess: (out) => {
      void utils.reports.boards.list.invalidate();
      router.push(`/staff/reports/boards/${out.id}`);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Page>
      <PageHeader
        title={t('boards')}
        subtitle={t('boardsHint')}
        back={{ href: '/staff/reports', label: t('back') }}
      />
      <div className="flex flex-col gap-6">
        <Card padding="md">
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate({ name: name.trim(), tiles: [] });
            }}
          >
            <Field label={t('boardName')}>
              <Input
                value={name}
                maxLength={120}
                required
                onChange={(e) => setName(e.target.value)}
                data-testid="board-name"
              />
            </Field>
            <Button
              type="submit"
              variant="primary"
              disabled={name.trim() === ''}
              loading={create.isPending}
              data-testid="board-create"
            >
              {t('newBoard')}
            </Button>
          </form>
        </Card>
        {boards.isLoading && <Skeleton className="h-40" rounded="card" />}
        {boards.isError && <LoadError query={boards} title={errorText(boards.error)} />}
        {boards.data && boards.data.length === 0 && (
          <EmptyState illustration="chart" title={t('noBoards')} description={t('noBoardsHint')} />
        )}
        {boards.data && boards.data.length > 0 && (
          <Card padding="none">
            <ul className="divide-y divide-border" data-testid="board-list">
              {boards.data.map((board) => (
                <li key={board.id}>
                  <Link
                    href={`/staff/reports/boards/${board.id}`}
                    className="flex items-center gap-3 px-4 py-3 hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-body font-medium">{board.name}</span>
                      <span className="block text-callout text-text-2">
                        {board.mine
                          ? t('tileCount', { count: board.tiles })
                          : t('boardBy', { owner: board.ownerName })}
                      </span>
                    </span>
                    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-text-3" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </Page>
  );
}
