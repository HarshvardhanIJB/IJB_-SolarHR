'use client';

import {
  Banner,
  Button,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  DatePicker,
  Field,
  FirstRun,
  GradePill,
  SectionHeader,
  formatMoney,
} from '@solarhr/ui';
import { FileUp, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { ALLOWANCE_KEYS, POLICY_PACK_KEYS } from '@solarhr/module-compensation/client';
import { trpc } from '../../trpc/client';
import { CompensationSectionNav } from './section-nav';
import { NoAccess } from './no-access';
import {
  rupees,
  studioPath,
  studioUploadPath,
  useCan,
  useDefaultDate,
  type PolicyMatrix,
} from './hooks';
import { LoadError } from '../load-error';

type Row = PolicyMatrix['rows'][number];
const helper = createDataTableColumns<Row>();

/** As the exported file writes an amount: paise only when there are any. */
const plainRupees = (paise: string) => formatMoney(BigInt(paise));

/** An allowance of a grade in words: one amount, or one per city tier for a daily allowance. */
function allowanceText(r: Row, key: string, format: (paise: string) => string): string {
  const a = r.allowances.find((x) => x.key === key);
  if (!a) return '';
  if (a.perDay)
    return Object.entries(a.byTier ?? {})
      .map(([k, v]) => `${k}: ${format(v)}`)
      .join(' · ');
  return a.paise ? format(a.paise) : '';
}

/** Salary band, allowances, notice, probation, limits and travel class of every grade as of a date. */
export function PolicyPage() {
  const t = useTranslations('compensation.policy');
  const { can } = useCan();
  const [asOf, setAsOf] = useDefaultDate();
  const matrix = trpc.compensation.policy.matrix.useQuery(
    { asOf: asOf ?? '' },
    { retry: false, enabled: asOf !== null },
  );

  const columns = useMemo(() => {
    const money = (get: (r: Row) => string | null, id: string, header: string) =>
      helper.accessor((r) => get(r) ?? '', {
        id,
        header,
        cell: (c) => <span className="num">{c.getValue() ? rupees(c.getValue()) : '—'}</span>,
        meta: { label: header, align: 'right' },
      });
    return [
      helper.accessor((r) => r.grade.rank, {
        id: 'grade',
        header: t('cols.grade'),
        cell: (c) => <GradePill grade={c.row.original.grade.code} />,
        meta: { label: t('cols.grade'), exportValue: (r) => (r as Row).grade.code },
      }),
      money((r) => r.band?.minPaise ?? null, 'bandMin', t('cols.bandMin')),
      money((r) => r.band?.maxPaise ?? null, 'bandMax', t('cols.bandMax')),
      ...ALLOWANCE_KEYS.map((key) =>
        helper.accessor(
          // The value is what the file and the search hold; the cell shows it with two decimals.
          (r) => allowanceText(r, key, plainRupees),
          {
            id: `allowance_${key}`,
            header: t(`allowances.${key}`),
            cell: (c) => (
              <span className="num">{allowanceText(c.row.original, key, rupees) || '—'}</span>
            ),
            meta: { label: t(`allowances.${key}`), align: 'right' },
          },
        ),
      ),
      helper.accessor((r) => r.noticeDays ?? '', {
        id: 'notice',
        header: t('cols.notice'),
        cell: (c) => <span className="num">{c.getValue() || '—'}</span>,
        meta: { label: t('cols.notice'), align: 'right' },
      }),
      helper.accessor((r) => r.probationMonths ?? '', {
        id: 'probation',
        header: t('cols.probation'),
        cell: (c) => <span className="num">{c.getValue() || '—'}</span>,
        meta: { label: t('cols.probation'), align: 'right' },
      }),
      money((r) => r.approvalLimitPaise, 'limit', t('cols.limit')),
      helper.accessor((r) => r.travelClass ?? '', {
        id: 'travel',
        header: t('cols.travel'),
        cell: (c) => c.getValue() || '—',
        meta: { label: t('cols.travel') },
      }),
    ];
  }, [t]);

  if (matrix.isError && matrix.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  const rows = matrix.data?.rows ?? [];
  const noBand = matrix.data && rows.every((r) => r.band === null);
  const failedRefresh = matrix.isError && !matrix.isLoadingError;
  const studio = can('rules.version.manage');

  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        tabs: <CompensationSectionNav inHeader />,
        actions: (
          <Field label={t('asOf')} inline>
            <DatePicker clearable={false} value={asOf} onValueChange={setAsOf} />
          </Field>
        ),
      }}
      above={
        failedRefresh || noBand ? (
          <div className="flex flex-col gap-4">
            {/* A refresh that failed leaves the matrix on screen with the error above it. */}
            {failedRefresh && <LoadError query={matrix} />}
            {noBand && (
              <Banner tone="warning" title={t('noPolicyTitle', { date: asOf ?? '' })}>
                {t('noPolicyBody')}
              </Banner>
            )}
          </div>
        ) : undefined
      }
      table={
        <>
          {matrix.isLoadingError ? (
            <LoadError query={matrix} />
          ) : !matrix.isLoading && rows.length === 0 && !matrix.isError ? (
            <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.grade.id}
              loading={matrix.isLoading}
              searchPlaceholder={t('search')}
              exportFileName="grade-policy"
              selectable={false}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <GradePill grade={r.grade.code} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">
                      {r.band ? `${rupees(r.band.minPaise)} – ${rupees(r.band.maxPaise)}` : '—'}
                    </span>
                    <span className="block truncate text-callout text-text-2">
                      {t('mobileLine', {
                        notice: r.noticeDays ?? '—',
                        probation: r.probationMonths ?? '—',
                      })}
                    </span>
                  </span>
                </span>
              )}
            />
          )}
          <section className="mt-8">
            <SectionHeader title={t('packsTitle')} description={t('packsBody')} />
            <ul className="divide-y divide-border rounded-card border border-border bg-surface">
              {POLICY_PACK_KEYS.map((key) => (
                <li
                  key={key}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
                >
                  <span className="flex flex-col">
                    <span className="font-medium">{t(`packs.${key}.label`)}</span>
                    <span className="text-callout text-text-2">{t(`packs.${key}.body`)}</span>
                  </span>
                  <span className="flex gap-2">
                    {studio ? (
                      <>
                        <Button asChild size="sm" leading={<Pencil />}>
                          <Link href={studioPath(key)}>
                            {t('editDraft')}
                            <span className="sr-only"> {t(`packs.${key}.label`)}</span>
                          </Link>
                        </Button>
                        <Button asChild size="sm" leading={<FileUp />}>
                          <Link href={studioUploadPath(key)}>
                            {t('uploadTable')}
                            <span className="sr-only"> {t(`packs.${key}.label`)}</span>
                          </Link>
                        </Button>
                      </>
                    ) : (
                      <span className="text-callout text-text-2">{t('studioOnly')}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      }
    />
  );
}
