'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  Combobox,
  DataTable,
  DatePicker,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  FirstRun,
  MonthPicker,
  Textarea,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { Undo2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import {
  formatDay,
  monthBounds,
  monthOf,
  toDays,
  useAccess,
  useErrorText,
  type LossOfPayRow,
} from './hooks';
import { LeaveSectionNav } from './section-nav';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<LossOfPayRow>();

/**
 * The loss-of-pay register (LVE-08): unpaid leave and absences HR converted, as dated entries; a
 * correction is a reversal that points at the original day and counts today, so a closed period is never edited.
 */
export function LossOfPayPage() {
  const t = useTranslations('leave.lop');
  const locale = useLocale();
  const errorText = useErrorText();
  const access = useAccess();
  const today = useOrgToday();
  const [month, setMonth] = useState(monthOf(today));
  const bounds = monthBounds(/^\d{4}-\d{2}$/.test(month) ? month : monthOf(today));
  const list = trpc.leave.lop.register.useQuery(bounds, { retry: false });
  const rows = useMemo(() => list.data ?? [], [list.data]);
  const [converting, setConverting] = useState(false);
  const [reversing, setReversing] = useState<LossOfPayRow | null>(null);

  const columns = useMemo(
    () => [
      helper.accessor('effectiveOn', {
        header: t('date'),
        cell: (c) => <span className="num">{formatDay(c.getValue(), locale, 'full')}</span>,
        meta: { label: t('date'), exportValue: (r) => (r as LossOfPayRow).effectiveOn },
      }),
      helper.accessor('personName', { header: t('person'), meta: { label: t('person') } }),
      helper.accessor('workDate', {
        header: t('workDay'),
        cell: (c) => <span className="num">{formatDay(c.getValue(), locale, 'full')}</span>,
        meta: { label: t('workDay'), exportValue: (r) => (r as LossOfPayRow).workDate },
      }),
      helper.accessor('source', {
        header: t('source'),
        cell: (c) => t(`sources.${c.getValue() as 'absence'}`),
        meta: {
          label: t('source'),
          exportValue: (r) => t(`sources.${(r as LossOfPayRow).source as 'absence'}`),
        },
      }),
      helper.accessor('milliDays', {
        header: t('days'),
        cell: (c) => <span className="num">{toDays(c.getValue())}</span>,
        meta: {
          label: t('days'),
          align: 'right',
          exportValue: (r) => String(toDays((r as LossOfPayRow).milliDays)),
        },
      }),
      helper.display({
        id: 'kind',
        header: t('kind'),
        cell: (c) =>
          c.row.original.kind === 'reversal' ? (
            <Badge tone="accent" icon={false}>
              {t('reversal')}
            </Badge>
          ) : c.row.original.reversedById ? (
            <Badge tone="neutral" icon={false}>
              {t('reversed')}
            </Badge>
          ) : (
            <Badge tone="warning" icon={false}>
              {t('entry')}
            </Badge>
          ),
        meta: { label: t('kind') },
      }),
      helper.display({
        id: 'actions',
        header: t('actions'),
        enableSorting: false,
        cell: (c) => {
          const r = c.row.original;
          return access.lopManage && r.kind === 'entry' && !r.reversedById ? (
            <Button
              size="sm"
              leading={<Undo2 />}
              aria-label={t('reverseFor', {
                name: r.personName,
                date: formatDay(r.workDate, locale),
              })}
              onClick={() => setReversing(r)}
            >
              {t('reverse')}
            </Button>
          ) : null;
        },
        meta: { label: t('actions') },
      }),
    ],
    [t, locale, access.lopManage],
  );

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.lopManage ? (
            <Button
              variant="primary"
              onClick={() => setConverting(true)}
              data-testid="convert-absence"
            >
              {t('convert')}
            </Button>
          ) : undefined,
        }}
        above={
          <>
            <LeaveSectionNav />
            {list.isError && <LoadError query={list} title={errorText(list.error)} />}
            <div className="mb-4 max-w-48">
              <Field label={t('month')}>
                <MonthPicker
                  clearable={false}
                  value={month}
                  onValueChange={(m) => m && setMonth(m)}
                  today={today}
                />
              </Field>
            </div>
          </>
        }
        table={
          list.isLoadingError ? null : !list.isLoading && rows.length === 0 ? (
            <FirstRun illustration="done" title={t('emptyTitle')} description={t('emptyText')} />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.id}
              loading={list.isLoading}
              selectable={false}
              searchPlaceholder={t('search')}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.personName}</span>
                    <span className="block truncate text-callout text-text-2">
                      {formatDay(r.workDate, locale)} · {toDays(r.milliDays)}
                    </span>
                  </span>
                  <Badge tone={r.kind === 'reversal' ? 'accent' : 'warning'} icon={false}>
                    {r.kind === 'reversal' ? t('reversal') : t('entry')}
                  </Badge>
                </span>
              )}
            />
          )
        }
      />
      <AbsenceAlerts />
      {converting && <ConvertDialog today={today} onClose={() => setConverting(false)} />}
      {reversing && <ReverseDialog row={reversing} onClose={() => setReversing(null)} />}
    </>
  );
}

/** Spells of absence without leave that HR has been told about. */
function AbsenceAlerts() {
  const t = useTranslations('leave.lop');
  const locale = useLocale();
  const list = trpc.leave.absences.list.useQuery(undefined, { retry: false });
  if ((list.data ?? []).length === 0) return null;
  return (
    <section aria-labelledby="absences" className="mt-8" data-testid="absences">
      <h2 id="absences" className="mb-3 text-headline">
        {t('absencesTitle')}
      </h2>
      <ul className="flex flex-col divide-y divide-border">
        {(list.data ?? []).map((a) => (
          <li key={a.id} className="py-2 text-callout">
            {t('absenceLine', {
              name: a.personName,
              from: formatDay(a.fromDate, locale, 'full'),
              to: formatDay(a.toDate, locale, 'full'),
              days: a.workingDays,
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ConvertDialog({ today, onClose }: { today: string; onClose: () => void }) {
  const t = useTranslations('leave.lop');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const names = trpc.people.directory.names.useQuery(undefined, { retry: false });
  const convert = trpc.leave.lop.convert.useMutation();
  const [personId, setPersonId] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('convertTitle')}
        description={t('convertBody')}
        footer={
          <>
            <DialogClose asChild>
              <Button>{t('cancel')}</Button>
            </DialogClose>
            <Button
              variant="primary"
              loading={convert.isPending}
              disabled={!personId || !date || reason.trim().length < 5}
              data-testid="send-convert"
              onClick={async () => {
                setFailure(null);
                try {
                  await convert.mutateAsync({ personId: personId!, date, reason });
                  await utils.leave.invalidate();
                  toast({ tone: 'positive', title: t('converted') });
                  onClose();
                } catch (error) {
                  setFailure(errorText(error));
                }
              }}
            >
              {t('convertSend')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('person')}>
            <Combobox
              aria-label={t('person')}
              value={personId}
              onValueChange={setPersonId}
              options={(names.data ?? []).map((p) => ({
                value: p.personId,
                label: p.fullName,
                hint: p.title ?? '',
              }))}
              placeholder={t('pickPerson')}
              searchPlaceholder={t('searchPerson')}
              emptyText={t('noPerson')}
            />
          </Field>
          <Field label={t('workDay')}>
            <DatePicker
              value={date || null}
              onValueChange={(d) => setDate(d ?? '')}
              max={today}
              today={today}
            />
          </Field>
          <Field label={t('reason')} required>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ReverseDialog({ row, onClose }: { row: LossOfPayRow; onClose: () => void }) {
  const t = useTranslations('leave.lop');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const reverse = trpc.leave.lop.reverse.useMutation();
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('reverseTitle')}
        description={t('reverseBody', {
          name: row.personName,
          date: formatDay(row.workDate, locale, 'full'),
        })}
        footer={
          <>
            <DialogClose asChild>
              <Button>{t('cancel')}</Button>
            </DialogClose>
            <Button
              variant="primary"
              loading={reverse.isPending}
              disabled={reason.trim().length < 5}
              data-testid="send-reverse"
              onClick={async () => {
                setFailure(null);
                try {
                  await reverse.mutateAsync({ entryId: row.id, reason });
                  await utils.leave.invalidate();
                  toast({ tone: 'positive', title: t('reversed') });
                  onClose();
                } catch (error) {
                  setFailure(errorText(error));
                }
              }}
            >
              {t('reverseSend')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {failure && <Banner tone="negative" title={failure} />}
          <p className="text-callout text-text-2">{t('reverseHint')}</p>
          <Field label={t('reason')} required>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
