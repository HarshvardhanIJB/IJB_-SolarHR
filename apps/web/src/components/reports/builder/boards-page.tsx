'use client';

import {
  Button,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  SkeletonTable,
  toast,
} from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import { LinkTable } from './link-table';
import { ReportsSectionNav } from './section-nav';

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
      <PageHeader title={t('boards')} subtitle={t('boardsHint')} tabs={<ReportsSectionNav />} />
      <div className="flex flex-col gap-6">
        <form
          className="flex max-w-[560px] flex-wrap items-end gap-3"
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
        {boards.isLoading && (
          <div className="rounded-card border border-border bg-surface">
            <SkeletonTable rows={3} />
          </div>
        )}
        {boards.isError && <LoadError query={boards} title={errorText(boards.error)} />}
        {boards.data && boards.data.length === 0 && (
          <EmptyState illustration={false} title={t('noBoards')} description={t('noBoardsHint')} />
        )}
        {boards.data && boards.data.length > 0 && (
          <LinkTable
            testId="board-list"
            label={t('boards')}
            columns={[t('name'), t('tiles'), t('owner')]}
            rows={boards.data.map((board) => ({
              id: board.id,
              href: `/staff/reports/boards/${board.id}`,
              name: board.name,
              cells: [
                t('tileCount', { count: board.tiles }),
                board.mine ? t('you') : board.ownerName,
              ],
            }))}
          />
        )}
      </div>
    </Page>
  );
}
