'use client';

import {
  Badge,
  Button,
  CollectionPage,
  DataTable,
  GradePill,
  createDataTableColumns,
} from '@solarhr/ui';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText, useLookups, type PositionRow } from '../org/hooks';
import { OrgSectionNav } from '../org/section-nav';
import { LoadError } from '../load-error';
import { RowLink } from '../org/row-link';

type Show = 'approved' | 'filled' | 'open' | 'frozen';
const shows: Show[] = ['approved', 'filled', 'open', 'frozen'];

interface Row extends PositionRow {
  departmentName: string;
  gradeCode: string;
  holderName: string;
}
const helper = createDataTableColumns<Row>();

/** The positions behind one headcount figure: the same seats, filtered by department, grade and figure. */
export function HeadcountSeats() {
  const t = useTranslations('org.headcount.seats');
  const tc = useTranslations('org.headcount');
  const tp = useTranslations('org.positions');
  const errorText = useErrorText();
  const router = useRouter();
  const lookups = useLookups();
  const [params, setParams] = useState<{
    show: Show;
    department: string | null;
    grade: string | null;
    asOf: string;
  } | null>(null);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const show = p.get('show');
    setParams({
      show: shows.includes(show as Show) ? (show as Show) : 'approved',
      department: p.get('department'),
      grade: p.get('grade'),
      asOf: p.get('asOf') ?? '',
    });
  }, []);

  const query = trpc.org.positions.list.useQuery(
    {
      ...(params?.asOf ? { asOf: params.asOf } : {}),
      filter: {
        ...(params?.department ? { departmentIds: [params.department] } : {}),
        ...(params?.grade ? { gradeIds: [params.grade] } : {}),
      },
    },
    { enabled: params !== null, retry: false },
  );

  const rows: Row[] = useMemo(() => {
    if (!params) return [];
    return (query.data ?? [])
      .filter((p) => {
        const approved = p.status === 'active' || p.status === 'planned';
        switch (params.show) {
          case 'approved':
            return approved;
          case 'filled':
            return approved && p.filled;
          case 'open':
            return approved && !p.filled;
          case 'frozen':
            return p.status === 'frozen';
        }
      })
      .map((p) => ({
        ...p,
        departmentName: lookups.department(p.departmentId),
        gradeCode: lookups.grade(p.gradeId),
        holderName: p.holder?.fullName ?? '',
      }));
  }, [query.data, params, lookups]);

  const columns = useMemo(
    () => [
      helper.accessor('title', {
        header: tp('cols.position'),
        meta: { label: tp('cols.position'), primary: true },
        enableHiding: false,
        cell: (c) => (
          <span className="block min-w-0">
            <span className="block truncate font-medium">
              <RowLink href={`/staff/organisation/positions/${c.row.original.positionId}`}>
                {c.getValue()}
              </RowLink>
            </span>
            <span className="num block truncate text-callout text-text-2">
              {c.row.original.code}
            </span>
          </span>
        ),
      }),
      helper.accessor('departmentName', {
        header: tp('cols.department'),
        meta: { label: tp('cols.department') },
      }),
      helper.accessor('gradeCode', {
        header: tp('cols.grade'),
        cell: (c) => (c.getValue() ? <GradePill grade={c.getValue()} /> : null),
        meta: { label: tp('cols.grade'), width: '96px' },
      }),
      helper.accessor('status', {
        header: tp('cols.status'),
        cell: (c) => {
          const row = c.row.original;
          const status = row.status === 'active' ? (row.filled ? 'filled' : 'vacant') : row.status;
          return (
            <Badge
              tone={status === 'filled' ? 'positive' : status === 'vacant' ? 'warning' : 'neutral'}
            >
              {tp(`status.${status}`)}
            </Badge>
          );
        },
        meta: { label: tp('cols.status') },
      }),
      helper.accessor('holderName', {
        header: tp('cols.holder'),
        cell: (c) => c.getValue() || <span className="text-text-2">{tp('noHolder')}</span>,
        meta: { label: tp('cols.holder') },
      }),
    ],
    [tp],
  );

  const departmentLabel = params?.department ? lookups.department(params.department) : null;
  const gradeLabel = params?.grade ? lookups.grade(params.grade) : null;
  const scope = [departmentLabel, gradeLabel].filter(Boolean).join(' · ');

  return (
    <CollectionPage
      header={{
        title: t('title', { figure: params ? tc(`figures.${params.show}`) : '' }),
        subtitle: params
          ? t('subtitle', { count: rows.length, scope: scope || t('everyone') })
          : undefined,
        actions: (
          <Button asChild leading={<ArrowLeft />}>
            <Link
              href={`/staff/organisation/headcount${params?.asOf ? `?asOf=${params.asOf}` : ''}`}
            >
              {t('back')}
            </Link>
          </Button>
        ),
      }}
      above={
        <>
          <OrgSectionNav />
          {query.isError && (
            <LoadError query={query} title={t('loadFailed')}>
              {errorText(query.error)}
            </LoadError>
          )}
        </>
      }
      table={
        query.isLoadingError ? null : (
          <DataTable
            label={t('title', { figure: params ? tc(`figures.${params.show}`) : '' })}
            data={rows}
            columns={columns}
            getRowId={(r) => r.positionId}
            loading={query.isLoading || params === null}
            selectable={false}
            searchPlaceholder={tp('search')}
            exportFileName="headcount-positions"
            rowHref={(p) => `/staff/organisation/positions/${p.positionId}`}
            onRowOpen={(p) => router.push(`/staff/organisation/positions/${p.positionId}`)}
            renderMobileRow={(p) => (
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{p.title}</span>
                  <span className="block truncate text-callout text-text-2">
                    {p.departmentName} · {p.holderName || tp('noHolder')}
                  </span>
                </span>
                <GradePill grade={p.gradeCode} />
              </span>
            )}
          />
        )
      }
    />
  );
}
