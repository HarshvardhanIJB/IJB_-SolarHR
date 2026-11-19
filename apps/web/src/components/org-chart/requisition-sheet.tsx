'use client';

import {
  Badge,
  Banner,
  Button,
  DescriptionList,
  GradePill,
  Sheet,
  SheetContent,
  Skeleton,
  formatDate,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { useErrorText } from '../org/hooks';
import { useEscapeClose } from './use-escape';

/**
 * "Hire for this seat": what a requisition for a vacant seat will be pre-filled with, read-only.
 * Nothing is created or saved here: the requisitions module (WP-13) turns this draft into a real
 * requisition, and wires the one next step below.
 */
export function RequisitionDraftSheet({
  seatId,
  asOf,
  onClose,
}: {
  seatId: string | null;
  asOf: string | undefined;
  onClose: () => void;
}) {
  const t = useTranslations('org.chart.requisition');
  const errorText = useErrorText();
  const draft = trpc.org.chart.requisitionDraft.useQuery(
    { id: seatId ?? '00000000-0000-4000-8000-000000000000', ...(asOf ? { asOf } : {}) },
    { enabled: seatId !== null, retry: false },
  );
  useEscapeClose(seatId !== null, onClose);
  const d = draft.data;
  const none = <span className="text-text-2">{t('none')}</span>;
  return (
    <Sheet open={seatId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('description')}
        width="lg"
        footer={
          <>
            <Button onClick={onClose}>{t('close')}</Button>
            <Button
              variant="primary"
              disabled
              aria-describedby="requisition-next-note"
              data-testid="requisition-next"
            >
              {t('next')}
            </Button>
          </>
        }
      >
        {draft.isLoading && <Skeleton className="h-64" rounded="card" />}
        {draft.isError && (
          <Banner tone="negative" title={t('failed')}>
            {errorText(draft.error)}
          </Banner>
        )}
        {d && (
          <div
            className="flex flex-col gap-5 rounded-control outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
            data-testid="requisition-draft"
            role="region"
            aria-label={t('detailsLabel')}
            tabIndex={0}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={d.kind === 'replacement' ? 'warning' : 'accent'}>
                {t(`kind.${d.kind}`)}
              </Badge>
              {d.kind === 'replacement' && d.previousHolderLeftOn && (
                <span className="text-callout text-text-2">
                  {t('left', { date: formatDate(d.previousHolderLeftOn) })}
                </span>
              )}
            </div>
            <DescriptionList
              columns={2}
              items={[
                { label: t('fields.title'), value: d.title },
                { label: t('fields.seat'), value: <span className="num">{d.code}</span> },
                { label: t('fields.department'), value: d.department.name },
                { label: t('fields.grade'), value: <GradePill grade={d.grade.code} /> },
                {
                  label: t('fields.designation'),
                  value: d.designation ? d.designation.name : none,
                },
                {
                  label: t('fields.entity'),
                  value: d.legalEntity ? `${d.legalEntity.code} · ${d.legalEntity.name}` : none,
                },
                { label: t('fields.location'), value: d.location ? d.location.name : none },
                {
                  label: t('fields.costCentre'),
                  value: d.costCentre ? d.costCentre.code : none,
                },
                {
                  label: t('fields.reportsTo'),
                  value: d.reportsTo
                    ? [d.reportsTo.title, d.reportsTo.holderName ?? t('vacantSeat')].join(' · ')
                    : none,
                },
                {
                  label: t('fields.actingManager'),
                  value: d.actingManager
                    ? [d.actingManager.title, d.actingManager.holderName]
                        .filter(Boolean)
                        .join(' · ')
                    : none,
                },
              ]}
            />
            <section aria-label={t('fields.jobDescription')} className="flex flex-col gap-2">
              <h3 className="text-headline">{t('fields.jobDescription')}</h3>
              {d.jobDescription ? (
                <>
                  <p className="text-body">{d.jobDescription.summary}</p>
                  {d.jobDescription.responsibilities.length > 0 && (
                    <ul className="list-disc pl-5 text-body">
                      {d.jobDescription.responsibilities.map((line, i) => (
                        <li key={`${i}-${line}`}>{line}</li>
                      ))}
                    </ul>
                  )}
                  {d.jobDescription.requirements && (
                    <p className="text-callout text-text-2">{d.jobDescription.requirements}</p>
                  )}
                </>
              ) : (
                <p className="text-callout text-text-2">{t('noJd')}</p>
              )}
            </section>
            <p id="requisition-next-note" className="text-callout text-text-2">
              {t('nextNote')}
            </p>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
