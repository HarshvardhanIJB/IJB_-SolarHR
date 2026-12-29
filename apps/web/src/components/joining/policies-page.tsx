'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  createDataTableColumns,
  DataTable,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Page,
  PageHeader,
  SegmentedControl,
  Skeleton,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { useMemo, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { JoiningSectionNav } from './nav';
import { useCan, useJoiningError, useT, type LibraryRow, type TrackerRow } from './hooks';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<TrackerRow>();
type View = 'tracker' | 'library';
type Filter = 'unsigned' | 'all';

/** Who has not signed what, and the library of policies with the versions people sign. */
export function PoliciesPage() {
  const t = useT('policies');
  const [view, setView] = useState<View>('tracker');
  const { can } = useCan();
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<JoiningSectionNav inHeader />}
      />
      <SegmentedControl
        aria-label={t('view')}
        value={view}
        onValueChange={setView}
        options={[
          { value: 'tracker', label: t('tracker') },
          { value: 'library', label: t('library') },
        ]}
        className="mb-6"
      />
      {view === 'tracker' ? <Tracker /> : <Library canManage={can('joining.policy.manage')} />}
    </Page>
  );
}

function Tracker() {
  const t = useT('policies');
  const ts = useT('policy');
  const [filter, setFilter] = useState<Filter>('unsigned');
  const query = trpc.joining.policy.tracker.useQuery(
    filter === 'unsigned' ? { status: 'unsigned' } : {},
    { retry: false },
  );
  const columns = useMemo(
    () => [
      helper.accessor('personName', {
        header: t('cols.person'),
        meta: { label: t('cols.person') },
      }),
      helper.accessor('policyTitle', {
        header: t('cols.policy'),
        cell: (c) => (
          <span>
            {c.getValue()}{' '}
            <span className="text-text-2">{t('version', { n: c.row.original.versionNo })}</span>
          </span>
        ),
        meta: { label: t('cols.policy') },
      }),
      helper.accessor('dueDate', {
        header: t('cols.due'),
        cell: (c) =>
          c.getValue() ? <span className="num">{formatDate(c.getValue()!)}</span> : '—',
        meta: { label: t('cols.due') },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        cell: (c) =>
          c.getValue() === 'signed' ? (
            <Badge tone="positive">{ts('signed')}</Badge>
          ) : c.row.original.overdue ? (
            <Badge tone="negative">{ts('overdue')}</Badge>
          ) : (
            <Badge tone="neutral">{ts('notSigned')}</Badge>
          ),
        meta: { label: t('cols.status') },
      }),
      helper.accessor('signedAt', {
        header: t('cols.signed'),
        cell: (c) =>
          c.getValue() ? (
            <span className="num">{formatDate(c.getValue()!.slice(0, 10))}</span>
          ) : (
            '—'
          ),
        meta: { label: t('cols.signed') },
      }),
    ],
    [t, ts],
  );
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  const rows = query.data?.rows ?? [];
  return (
    <div className="flex flex-col gap-4">
      <SegmentedControl
        aria-label={t('filter')}
        value={filter}
        onValueChange={setFilter}
        options={[
          { value: 'unsigned', label: t('filterUnsigned') },
          { value: 'all', label: t('filterAll') },
        ]}
      />
      {query.isError && <LoadError query={query} />}
      {query.isLoadingError ? null : !query.isLoading && rows.length === 0 ? (
        <Card>
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <DataTable
          label={t('tracker')}
          data={rows}
          columns={columns}
          getRowId={(r) => r.id}
          loading={query.isLoading}
          searchPlaceholder={t('search')}
          exportFileName="policy-tracker"
          selectable={false}
          renderMobileRow={(r) => (
            <span className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium">{r.personName}</span>
                <span className="block truncate text-callout text-text-2">{r.policyTitle}</span>
              </span>
              <Badge tone={r.status === 'signed' ? 'positive' : r.overdue ? 'negative' : 'neutral'}>
                {r.status === 'signed' ? ts('signed') : r.overdue ? ts('overdue') : ts('notSigned')}
              </Badge>
            </span>
          )}
        />
      )}
    </div>
  );
}

function Library({ canManage }: { canManage: boolean }) {
  const t = useT('library');
  const ts = useT('policy');
  const query = trpc.joining.policy.library.useQuery(undefined, { retry: false });
  const [upload, setUpload] = useState<LibraryRow | null>(null);
  if (query.isLoading) return <Skeleton className="h-48 w-full" rounded="card" />;
  const policies = query.data?.policies ?? [];
  return (
    <div className="flex flex-col gap-4" data-testid="library">
      {query.isError && <LoadError query={query} />}
      {policies.map((p) => (
        <Card key={p.id} padding="md" data-testid="policy-card">
          <CardHeader
            title={p.title}
            subtitle={p.description}
            action={
              canManage && p.kind === 'document' ? (
                <Button onClick={() => setUpload(p)} data-testid="new-version">
                  {t('newVersion')}
                </Button>
              ) : undefined
            }
          />
          <p className="flex flex-wrap items-center gap-2 text-callout text-text-2">
            <Badge tone="neutral">{t(`kind.${p.kind}`)}</Badge>
            <span>{ts(`timing.${p.timing}`)}</span>
            {p.timing === 'after_joining' && p.dueDaysAfterJoining !== null && (
              <span>{t('withinDays', { count: p.dueDaysAfterJoining })}</span>
            )}
            {p.versionNo && <span>{t('currentVersion', { n: p.versionNo })}</span>}
            <span className="num" data-testid="policy-counts">
              {t('signedOf', { signed: p.signed, asked: p.asked })}
            </span>
          </p>
        </Card>
      ))}
      <UploadDialog
        policy={upload}
        today={query.data?.today ?? ''}
        onClose={() => setUpload(null)}
      />
    </div>
  );
}

function UploadDialog({
  policy,
  today,
  onClose,
}: {
  policy: LibraryRow | null;
  today: string;
  onClose: () => void;
}) {
  const t = useT('library');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const input = useRef<HTMLInputElement>(null);
  const [summary, setSummary] = useState('');
  const [from, setFrom] = useState<string | null>(today || null);
  const [busy, setBusy] = useState(false);
  const request = trpc.joining.policy.requestUpload.useMutation();
  const complete = trpc.joining.policy.completeUpload.useMutation();
  const send = async () => {
    const file = input.current?.files?.[0];
    if (!policy || !file || !from) return;
    setBusy(true);
    try {
      const ticket = await request.mutateAsync({
        policyId: policy.id,
        fileName: file.name,
        sizeBytes: file.size,
      });
      const put = await fetch(ticket.url, { method: 'PUT', headers: ticket.headers, body: file });
      if (!put.ok) throw new Error('upload');
      const done = await complete.mutateAsync({
        policyId: policy.id,
        intentId: ticket.intentId,
        summary: summary.trim(),
        effectiveFrom: from,
      });
      if ('rejected' in done) throw new Error('rejected');
      toast({ title: t('uploaded', { n: done.versionNo }), tone: 'positive' });
      void utils.joining.invalidate();
      onClose();
    } catch (error) {
      toast({
        title:
          error instanceof Error && ['upload', 'rejected'].includes(error.message)
            ? t('uploadFailed')
            : errorText(error),
        tone: 'negative',
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={policy !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('uploadTitle', { title: policy?.title ?? '' })}
        description={t('uploadBody')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() => void send()}
              data-testid="upload-send"
            >
              {t('upload')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('file')} hint={t('fileHint')}>
            <input
              ref={input}
              type="file"
              accept="application/pdf"
              data-testid="policy-file"
              className="text-body"
            />
          </Field>
          <Field label={t('effectiveFrom')}>
            <DatePicker
              value={from}
              onValueChange={setFrom}
              today={today}
              aria-label={t('effectiveFrom')}
            />
          </Field>
          <Field label={t('summary')} optionalLabel={t('optional')}>
            <Textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={2} />
          </Field>
          <Banner tone="info" title={t('askedTitle')}>
            {t('askedBody')}
          </Banner>
        </div>
      </DialogContent>
    </Dialog>
  );
}
