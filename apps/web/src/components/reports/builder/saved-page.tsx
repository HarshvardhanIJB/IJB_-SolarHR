'use client';

import {
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  Field,
  Input,
  Page,
  PageHeader,
  SkeletonTable,
  toast,
} from '@solarhr/ui';
import { Copy, Pencil, Share2, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import { ExportButtons } from './export-buttons';
import { ResultTable } from './result-table';
import { SchedulePanel } from './schedule-panel';
import { ShareDialog } from './share-dialog';

/** One saved report, run as the person looking at it. */
export function SavedReportPage({ id }: { id: string }) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  const saved = trpc.reports.saved.get.useQuery({ id }, { retry: false });
  // Each run of a pay report is written down, so it is not repeated on every return to the window.
  const run = trpc.reports.saved.run.useQuery(
    { id },
    { retry: false, refetchOnWindowFocus: false, staleTime: 60_000, enabled: !!saved.data },
  );
  const [sharing, setSharing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [copyName, setCopyName] = useState<string | null>(null);
  const failed = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const share = trpc.reports.saved.share.useMutation({
    onSuccess: () => {
      setSharing(false);
      void utils.reports.saved.get.invalidate({ id });
      toast({ title: t('sharedDone'), tone: 'positive' });
    },
    onError: failed,
  });
  const remove = trpc.reports.saved.remove.useMutation({
    onSuccess: () => {
      void utils.reports.saved.list.invalidate();
      router.push('/staff/reports');
    },
    onError: failed,
  });
  const duplicate = trpc.reports.saved.duplicate.useMutation({
    onSuccess: (out) => {
      setCopyName(null);
      void utils.reports.saved.list.invalidate();
      router.push(`/staff/reports/saved/${out.id}`);
    },
    onError: failed,
  });
  const view = saved.data;
  // Copying leaves out what can no longer be read, so it goes through the builder, which lists it.
  const lossy = view !== undefined && view.mine && (view.blocked || view.removed.length > 0);

  return (
    <Page>
      <PageHeader
        title={view?.name ?? t('savedTitle')}
        subtitle={
          view ? t('byline', { dataset: view.datasetTitle, owner: view.ownerName }) : undefined
        }
        back={{ href: '/staff/reports', label: t('back') }}
        actions={
          view ? (
            <>
              {run.data && <ExportButtons source={{ reportId: id }} />}
              {lossy ? (
                <Button asChild variant="secondary">
                  <Link href={`/staff/reports/builder?id=${id}&copy=1`} data-testid="saved-copy">
                    <Copy aria-hidden="true" />
                    {t('openCopy')}
                  </Link>
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  leading={<Copy />}
                  disabled={view.blocked}
                  onClick={() => setCopyName(t('copyOf', { name: view.name }))}
                  data-testid="saved-duplicate"
                >
                  {t('duplicate')}
                </Button>
              )}
              {view.mine && (
                <>
                  {view.canShare && (
                    <Button
                      variant="secondary"
                      leading={<Share2 />}
                      onClick={() => setSharing(true)}
                      data-testid="saved-share"
                    >
                      {t('share')}
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    leading={<Trash2 />}
                    onClick={() => setRemoving(true)}
                  >
                    {t('delete')}
                  </Button>
                  {!view.blocked && (
                    <Button asChild variant="primary">
                      <Link href={`/staff/reports/builder?id=${id}`} data-testid="saved-edit">
                        <Pencil aria-hidden="true" />
                        {t('edit')}
                      </Link>
                    </Button>
                  )}
                </>
              )}
            </>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-6">
        {(saved.isLoading || run.isLoading) && (
          <div className="rounded-card border border-border bg-surface">
            <SkeletonTable rows={8} />
          </div>
        )}
        {saved.isError && <LoadError query={saved} title={errorText(saved.error)} />}
        {run.isError && <LoadError query={run} title={errorText(run.error)} />}
        {view?.blocked && <Banner tone="warning" title={t('blocked')} />}
        {run.data && <ResultTable data={run.data} label={run.data.name} shared={!run.data.mine} />}
        {view && <SchedulePanel reportId={id} canAdd={!view.blocked} />}
      </div>

      {view?.shares && (
        <ShareDialog
          open={sharing}
          onOpenChange={setSharing}
          title={t('shareTitle')}
          hint={t('shareHint')}
          value={view.shares}
          sharedWith={view.sharedWith}
          saving={share.isPending}
          onSave={(value) => share.mutate({ id, ...value })}
        />
      )}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t('deleteTitle')}
        description={t('deleteHint')}
        confirmLabel={t('delete')}
        destructive
        onConfirm={() => remove.mutate({ id })}
      />
      <Dialog open={copyName !== null} onOpenChange={(open) => !open && setCopyName(null)}>
        {copyName !== null && (
          <DialogContent
            title={t('duplicate')}
            footer={
              <Button
                loading={duplicate.isPending}
                disabled={copyName.trim() === ''}
                onClick={() => duplicate.mutate({ id, name: copyName.trim() })}
                data-testid="copy-save"
              >
                {t('save')}
              </Button>
            }
          >
            <Field label={t('name')}>
              <Input
                value={copyName}
                maxLength={120}
                onChange={(e) => setCopyName(e.target.value)}
              />
            </Field>
          </DialogContent>
        )}
      </Dialog>
    </Page>
  );
}
