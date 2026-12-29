'use client';

import {
  Badge,
  Banner,
  Button,
  DatePicker,
  EmptyState,
  Field,
  GradePill,
  Page,
  PageHeader,
  PageSkeleton,
  SectionHeader,
  Select,
  Skeleton,
  Tag,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { ApprovalPanel } from '../org/approval-panel';
import { NoAccess } from './no-access';
import { ReportView } from './report-view';
import {
  SECTION_PATHS,
  STATUS_TONE,
  useCan,
  useCompError,
  useDefaultDate,
  useOrgToday,
  type Report,
} from './hooks';
import { LoadError } from '../load-error';

/** One structure: its versions (draft, pending, approved), the grades it is the default of, and a new version. */
export function StructurePage({ structureId }: { structureId: string }) {
  const t = useTranslations('compensation.structure');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const router = useRouter();
  const { can } = useCan();
  const utils = trpc.useUtils();
  const detail = trpc.compensation.structures.get.useQuery({ id: structureId }, { retry: false });
  const maps = trpc.compensation.structures.gradeMaps.list.useQuery(undefined, { retry: false });
  const grades = trpc.compensation.policy.grades.useQuery(undefined, { retry: false });
  const [mapGrade, setMapGrade] = useState('');
  const orgToday = useOrgToday();
  const [mapFrom, setMapFrom] = useDefaultDate();
  const [mapRefusal, setMapRefusal] = useState<Report | null>(null);
  const manage = can('compensation.structure.manage');

  const refresh = () => {
    void utils.compensation.structures.invalidate();
  };
  const newVersion = trpc.compensation.structures.createDraft.useMutation({
    onSuccess: (made) => {
      refresh();
      router.push(`${SECTION_PATHS.structures}/${structureId}/versions/${made.id}`);
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const propose = trpc.compensation.structures.gradeMaps.propose.useMutation({
    onSuccess: (r) => {
      if (r.ok) {
        setMapRefusal(null);
        toast({ title: t('mapProposed'), tone: 'positive' });
        refresh();
      } else {
        setMapRefusal(r.report);
      }
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });

  if (detail.isError && detail.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(detail))
    return (
      <Page>
        <LoadError query={detail} />
      </Page>
    );
  if (detail.isLoadingError)
    return (
      <Page>
        <EmptyState illustration="search" title={t('notFound')} />
      </Page>
    );
  if (!detail.data) return <PageSkeleton kind="record" label={tc('loading')} />;

  const { structure, versions } = detail.data;
  const latest =
    versions.find((v) => v.status === 'active' || v.status === 'superseded') ?? versions[0];
  const startDraft = () => {
    newVersion.mutate({
      structureId,
      draft: {
        effectiveFrom: orgToday,
        changeNote: '',
        components: (latest?.components ?? []).map((c) => ({ ...c })),
        grades: latest?.validation?.grades ?? [],
        levels: latest?.validation?.levels ?? [],
      },
    });
  };
  const mine = (maps.data ?? []).filter((m) => m.structureId === structureId);
  const hasOpen = !!structure.openVersion;

  return (
    <Page>
      <PageHeader
        title={structure.name}
        subtitle={structure.description ?? t('subtitle')}
        back={{ href: SECTION_PATHS.structures, label: t('back') }}
        leading={<Tag>{structure.code}</Tag>}
        actions={
          manage && !hasOpen ? (
            <Button
              variant="primary"
              leading={<Plus />}
              loading={newVersion.isPending}
              onClick={startDraft}
            >
              {versions.length === 0 ? t('firstVersion') : t('newVersion')}
            </Button>
          ) : undefined
        }
      />
      {/* A refresh that failed leaves the structure on screen with the error above it. */}
      {detail.isError && (
        <div className="mb-6">
          <LoadError query={detail} title={errorText(detail.error)} />
        </div>
      )}
      <div className="flex flex-col gap-8">
        <section>
          <SectionHeader title={t('versions')} description={t('versionsBody')} />
          {versions.length === 0 ? (
            <EmptyState
              illustration="inbox"
              title={t('noVersions')}
              description={t('noVersionsBody')}
            />
          ) : (
            <ul className="divide-y divide-border border-y border-border" data-testid="versions">
              {versions.map((v) => (
                <li
                  key={v.id}
                  className="flex flex-col gap-3 py-3"
                  data-testid={`version-${v.versionNo}`}
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-medium">{t('version', { no: v.versionNo })}</span>
                    <Badge tone={STATUS_TONE[v.status]}>{t(`status.${v.status}` as never)}</Badge>
                    <span className="num text-callout text-text-2">
                      {v.effectiveTo
                        ? t('range', {
                            from: formatDate(v.effectiveFrom),
                            to: formatDate(v.effectiveTo),
                          })
                        : t('from', { date: formatDate(v.effectiveFrom) })}
                    </span>
                    <span className="text-callout text-text-2">
                      {t('componentCount', { count: v.components.length })}
                    </span>
                    {v.validation && v.status !== 'withdrawn' && (
                      <Badge tone={v.validation.ok ? 'positive' : 'negative'}>
                        {v.validation.ok ? t('valid') : t('invalid')}
                      </Badge>
                    )}
                    <Button asChild size="sm" className="ml-auto" leading={<Pencil />}>
                      <Link href={`${SECTION_PATHS.structures}/${structureId}/versions/${v.id}`}>
                        {v.status === 'draft' && manage ? t('edit') : t('open')}
                        <span className="sr-only"> {t('version', { no: v.versionNo })}</span>
                      </Link>
                    </Button>
                  </div>
                  {v.changeNote && <p className="text-callout text-text-2">{v.changeNote}</p>}
                  {v.status === 'pending' && v.approvalRequestId && (
                    <ApprovalPanel requestId={v.approvalRequestId} onDecided={refresh} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <SectionHeader title={t('gradesTitle')} description={t('gradesBody')} />
          {maps.isError && <LoadError query={maps} />}
          {maps.isLoadingError ? null : !maps.data ? (
            <Skeleton className="mb-4 h-12 w-full" />
          ) : mine.length === 0 ? (
            <p className="mb-4 text-callout text-text-2">{t('noMaps')}</p>
          ) : (
            <ul
              className="mb-4 divide-y divide-border border-y border-border"
              data-testid="grade-maps"
            >
              {mine.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-3 py-2">
                  <GradePill grade={m.gradeCode} />
                  <span className="num text-callout text-text-2">
                    {m.effectiveTo
                      ? t('range', {
                          from: formatDate(m.effectiveFrom),
                          to: formatDate(m.effectiveTo),
                        })
                      : t('from', { date: formatDate(m.effectiveFrom) })}
                  </span>
                  <Badge tone={STATUS_TONE[m.status]}>{t(`status.${m.status}` as never)}</Badge>
                  {m.status === 'pending' && m.approvalRequestId && (
                    <span className="w-full">
                      <ApprovalPanel requestId={m.approvalRequestId} onDecided={refresh} />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {manage && (
            <form
              className="flex flex-col gap-3 sm:flex-row sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                const grade = (grades.data ?? []).find((g) => g.code === mapGrade);
                if (!grade || !mapFrom) return;
                propose.mutate({ gradeId: grade.id, structureId, effectiveFrom: mapFrom });
              }}
            >
              <Field label={t('mapGrade')} className="sm:w-48">
                <Select
                  value={mapGrade}
                  onValueChange={setMapGrade}
                  options={(grades.data ?? []).map((g) => ({ value: g.code, label: g.code }))}
                  placeholder={t('pickGrade')}
                />
              </Field>
              <Field label={t('mapFrom')} className="sm:w-56">
                <DatePicker clearable={false} value={mapFrom} onValueChange={setMapFrom} />
              </Field>
              <Button
                type="submit"
                variant="primary"
                loading={propose.isPending}
                disabled={!mapGrade || !mapFrom}
              >
                {t('mapPropose')}
              </Button>
            </form>
          )}
          {mapRefusal && (
            <div className="mt-4 flex flex-col gap-2">
              <Banner tone="negative" title={t('mapRefused')} />
              <ReportView report={mapRefusal} />
            </div>
          )}
        </section>
      </div>
    </Page>
  );
}
