'use client';

import {
  Badge,
  Banner,
  Button,
  DatePicker,
  IconButton,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { formatDay, useAccess, useErrorText } from './hooks';
import { LeaveSectionNav } from './section-nav';

type Draft = { date: string; label: string; kind: 'fixed' | 'optional' }[];

/**
 * One calendar: the published holidays (read-only), and the open version. A draft is edited here and
 * saved; submitting freezes it and sends it to approval. Changing a published calendar starts a new draft
 * from the published holidays.
 */
export function CalendarPage({ id }: { id: string }) {
  const t = useTranslations('leave.calendar');
  const th = useTranslations('leave.holidays');
  const locale = useLocale();
  const errorText = useErrorText();
  const access = useAccess();
  const utils = trpc.useUtils();
  const detail = trpc.leave.calendars.get.useQuery({ id }, { retry: false });
  const start = trpc.leave.calendars.startChange.useMutation();
  const save = trpc.leave.calendars.saveHolidays.useMutation();
  const submit = trpc.leave.calendars.submit.useMutation();
  const [draft, setDraft] = useState<Draft>([]);
  const [dirty, setDirty] = useState(false);
  const today = useOrgToday();
  const [failure, setFailure] = useState<string | null>(null);
  const calendar = detail.data?.calendar;
  const open = calendar?.open ?? null;
  const editing = open?.status === 'draft' && access.holidayManage;
  const openItems = detail.data?.holidays.find((h) => h.versionId === open?.id)?.items;
  const publishedItems =
    detail.data?.holidays.find((h) => h.versionId === calendar?.published?.id)?.items ?? [];

  useEffect(() => {
    if (openItems && !dirty) {
      setDraft(
        openItems.map((h) => ({
          date: h.date,
          label: h.label,
          kind: h.kind as 'fixed' | 'optional',
        })),
      );
    }
  }, [openItems, dirty]);

  const refresh = () => utils.leave.calendars.invalidate();
  const run = async (work: () => Promise<unknown>, done: string) => {
    setFailure(null);
    try {
      await work();
      await refresh();
      toast({ tone: 'positive', title: done });
    } catch (error) {
      setFailure(errorText(error));
    }
  };
  const valid =
    draft.length > 0 &&
    draft.every((h) => /^\d{4}-\d{2}-\d{2}$/.test(h.date) && h.label.trim().length >= 2);

  return (
    <Page>
      <PageHeader
        title={calendar?.name ?? t('title')}
        subtitle={calendar ? t('subtitle', { year: calendar.year }) : undefined}
        back={{ href: '/staff/leave/holidays', label: t('back') }}
        meta={
          calendar ? (
            <>
              {calendar.published ? (
                <Badge tone="positive">
                  {th('holidayCount', { count: calendar.published.holidayCount })}
                </Badge>
              ) : (
                <Badge tone="neutral" icon={false}>
                  {th('notPublished')}
                </Badge>
              )}
              {open && (
                <Badge tone={open.status === 'pending' ? 'accent' : 'warning'} icon={false}>
                  {th(`versionStates.${open.status as 'draft'}`)}
                </Badge>
              )}
            </>
          ) : undefined
        }
      />
      <LeaveSectionNav />
      {detail.isLoading && <Skeleton className="h-64 w-full" />}
      {detail.isError && <LoadError query={detail} title={errorText(detail.error)} />}
      {failure && (
        <div className="mb-4">
          <Banner tone="negative" title={failure} />
        </div>
      )}
      {calendar && (
        <div className="grid items-start gap-8 lg:grid-cols-2">
          <section aria-labelledby="published-heading" className="flex flex-col gap-3">
            <h2 id="published-heading" className="text-title-2">
              {t('published')}
            </h2>
            {publishedItems.length === 0 ? (
              <p className="text-callout text-text-2">{t('nothingPublished')}</p>
            ) : (
              <ul
                className="divide-y divide-border rounded-card border border-border"
                data-testid="published-holidays"
              >
                {publishedItems.map((h) => (
                  <li key={h.id} className="flex items-center justify-between gap-3 px-4 py-3">
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-body">{h.label}</span>
                      <span className="num text-callout text-text-2">
                        {formatDay(h.date, locale, 'long')}
                      </span>
                    </span>
                    <Badge tone={h.kind === 'optional' ? 'warning' : 'accent'} icon={false}>
                      {th(h.kind === 'optional' ? 'optional' : 'fixed')}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
            {!open && access.holidayManage && (
              <div>
                <Button
                  onClick={() =>
                    run(() => start.mutateAsync({ calendarId: id }), t('changeStarted'))
                  }
                  loading={start.isPending}
                  data-testid="start-change"
                >
                  {t('startChange')}
                </Button>
              </div>
            )}
          </section>

          {open && (
            <section aria-labelledby="draft-heading" className="flex flex-col gap-3">
              <h2 id="draft-heading" className="text-title-2">
                {open.status === 'draft' ? t('draft') : t('submitted')}
              </h2>
              {open.status === 'pending' && <Banner tone="info" title={t('waitingApproval')} />}
              {open.status === 'draft' && !access.holidayManage && (
                <Banner tone="info" title={t('draftReadOnly')} />
              )}
              <ul className="flex flex-col gap-3" data-testid="draft-holidays">
                {draft.map((h, index) => (
                  <li
                    key={index}
                    className="grid grid-cols-[1fr_auto] gap-2 rounded-card border border-border p-3 sm:grid-cols-[150px_1fr_130px_auto]"
                  >
                    <DatePicker
                      aria-label={t('date')}
                      value={h.date || null}
                      disabled={!editing}
                      today={today}
                      onValueChange={(d) => {
                        setDirty(true);
                        setDraft(draft.map((x, i) => (i === index ? { ...x, date: d ?? '' } : x)));
                      }}
                    />
                    <Input
                      aria-label={t('holidayName')}
                      value={h.label}
                      disabled={!editing}
                      maxLength={80}
                      className="col-span-2 sm:col-span-1 sm:col-start-2"
                      onChange={(e) => {
                        setDirty(true);
                        setDraft(
                          draft.map((x, i) => (i === index ? { ...x, label: e.target.value } : x)),
                        );
                      }}
                    />
                    <Select
                      aria-label={t('kind')}
                      value={h.kind}
                      disabled={!editing}
                      onValueChange={(v) => {
                        setDirty(true);
                        setDraft(
                          draft.map((x, i) =>
                            i === index ? { ...x, kind: v as 'fixed' | 'optional' } : x,
                          ),
                        );
                      }}
                      options={[
                        { value: 'fixed', label: th('fixed') },
                        { value: 'optional', label: th('optional') },
                      ]}
                    />
                    {editing && (
                      <IconButton
                        label={t('remove', { name: h.label || h.date })}
                        icon={<Trash2 />}
                        onClick={() => {
                          setDirty(true);
                          setDraft(draft.filter((_, i) => i !== index));
                        }}
                      />
                    )}
                  </li>
                ))}
              </ul>
              {editing && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    leading={<Plus />}
                    onClick={() => {
                      setDirty(true);
                      setDraft([
                        ...draft,
                        { date: `${calendar.year}-01-01`, label: '', kind: 'fixed' },
                      ]);
                    }}
                    data-testid="add-holiday"
                  >
                    {t('add')}
                  </Button>
                  <Button
                    loading={save.isPending}
                    disabled={!dirty || !valid}
                    onClick={() =>
                      run(async () => {
                        await save.mutateAsync({ versionId: open.id, holidays: draft });
                        setDirty(false);
                      }, t('saved'))
                    }
                    data-testid="save-draft"
                  >
                    {t('save')}
                  </Button>
                  <Button
                    variant="primary"
                    loading={submit.isPending}
                    disabled={dirty || draft.length === 0}
                    onClick={() =>
                      run(() => submit.mutateAsync({ versionId: open.id }), t('submitted'))
                    }
                    data-testid="submit-calendar"
                  >
                    {t('submit')}
                  </Button>
                </div>
              )}
              {editing && dirty && <p className="text-callout text-text-2">{t('saveFirst')}</p>}
            </section>
          )}
        </div>
      )}
      <p className="mt-8 text-caption text-text-2">
        <Link className="text-accent underline" href="/staff/leave/holidays/import">
          {th('import')}
        </Link>
      </p>
    </Page>
  );
}
