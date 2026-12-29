'use client';

import {
  Badge,
  Button,
  DocumentViewer,
  EmptyState,
  Sheet,
  SheetContent,
  Skeleton,
  formatDate,
  toast,
} from '@solarhr/ui';
import { FileText, Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useEscapeClose } from '../org-chart/use-escape';
import { ApplicationEntrySheet } from './application-entry';
import { useCan, useHiringErrorText, type RouterOutputs } from './hooks';
import { LoadError } from '../load-error';
import { RecordSection } from '../org/record-section';

type Opening = RouterOutputs['hiring']['openings']['get'];
type Application = RouterOutputs['hiring']['applications']['list'][number];

/** The applications of one opening, newest first. The pipeline board itself is a later package. */
export function OpeningApplications({ opening }: { opening: Opening }) {
  const t = useTranslations('hiring.applications');
  const { can } = useCan();
  const list = trpc.hiring.applications.list.useQuery({ openingId: opening.id }, { retry: false });
  const [entering, setEntering] = useState(false);
  const [viewing, setViewing] = useState<Application | null>(null);
  const rows = list.data ?? [];

  return (
    <>
      <RecordSection
        title={t('title')}
        subtitle={
          <>
            <span className="block">{t('subtitle', { count: rows.length })}</span>
            <Link
              className="block w-fit text-accent-ink hover:underline"
              href={`/staff/hiring/openings/${opening.id}/pipeline`}
            >
              {t('openBoard')}
            </Link>
          </>
        }
        action={
          can('recruitment.application.create') && opening.status !== 'closed' ? (
            <Button leading={<Plus />} onClick={() => setEntering(true)}>
              {t('add')}
            </Button>
          ) : undefined
        }
      >
        {list.isLoadingError ? (
          <LoadError query={list} />
        ) : list.isLoading ? (
          <div className="flex flex-col gap-2">
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-14" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        ) : (
          <ul className="flex flex-col divide-y divide-border" data-testid="applications-list">
            {rows.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
                <span className="min-w-0 flex-1 basis-56">
                  <span className="block truncate font-medium">{a.fullName}</span>
                  <span className="num block truncate text-callout text-text-2">
                    {a.number} · {a.phone}
                    {a.email ? ` · ${a.email}` : ''}
                  </span>
                  <span className="block truncate text-callout text-text-2">
                    {[
                      a.totalExperienceYears != null
                        ? t('experienceYears', { years: a.totalExperienceYears })
                        : null,
                      a.currentLocation,
                      a.noticePeriodDays != null ? t('notice', { days: a.noticePeriodDays }) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-callout text-text-2">
                    {[
                      a.sourceName,
                      a.trackingLabel,
                      a.agencyName,
                      a.referrer ? t('referredBy', { name: a.referrer.name }) : null,
                      a.enteredByStaff ? t('enteredByStaff') : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <Badge tone="neutral">
                    {t(`status.${a.status === 'new' ? 'new' : 'other'}`)}
                  </Badge>
                </span>
                <span className="num text-callout text-text-2">{formatDate(a.submittedAt)}</span>
                {a.resumeDocumentId ? (
                  <Button
                    leading={<FileText />}
                    onClick={() => setViewing(a)}
                    aria-label={t('openResumeOf', { name: a.fullName })}
                  >
                    {t('resume')}
                  </Button>
                ) : (
                  <span className="text-callout text-text-2">{t('noResume')}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </RecordSection>
      <ApplicationEntrySheet open={entering} onOpenChange={setEntering} opening={opening} />
      <ResumeSheet application={viewing} onClose={() => setViewing(null)} />
    </>
  );
}

/** A signed, short-lived link to the resume, shown in the document viewer (PDF) or offered as a download. */
function ResumeSheet({
  application,
  onClose,
}: {
  application: Application | null;
  onClose: () => void;
}) {
  const t = useTranslations('hiring.applications');
  const errorText = useHiringErrorText();
  const [link, setLink] = useState<{ url: string; fileName: string; mediaType: string } | null>(
    null,
  );
  const open = trpc.hiring.applications.resumeUrl.useMutation({
    onSuccess: (result) =>
      setLink({ url: result.url, fileName: result.fileName, mediaType: result.version.mediaType }),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const id = application?.id;
  useEscapeClose(application !== null, onClose);
  useEffect(() => {
    setLink(null);
    if (id) open.mutate({ id });
    // The mutation object changes on every render; the application is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  return (
    <Sheet open={application !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('resumeTitle', { name: application?.fullName ?? '' })}
        description={application?.number ?? ''}
        size="lg"
        footer={
          <>
            <Button onClick={onClose}>{t('close')}</Button>
            {link && (
              <Button asChild variant="primary">
                <a href={link.url} target="_blank" rel="noreferrer">
                  {t('download')}
                </a>
              </Button>
            )}
          </>
        }
      >
        {open.isPending && <Skeleton className="h-96" rounded="card" />}
        {link && link.mediaType === 'application/pdf' && (
          <DocumentViewer alt={t('resumeTitle', { name: application?.fullName ?? '' })}>
            <iframe
              src={link.url}
              title={t('resumeTitle', { name: application?.fullName ?? '' })}
              className="h-[70dvh] w-full rounded-control bg-surface"
            />
          </DocumentViewer>
        )}
        {link && link.mediaType !== 'application/pdf' && (
          <p className="text-callout text-text-2">{t('noPreview', { name: link.fileName })}</p>
        )}
      </SheetContent>
    </Sheet>
  );
}
