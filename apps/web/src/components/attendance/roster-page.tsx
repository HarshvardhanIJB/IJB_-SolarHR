'use client';

import {
  Banner,
  Button,
  CollectionPage,
  ConfirmDialog,
  DataTable,
  DatePicker,
  Field,
  FirstRun,
  Select,
  Sheet,
  SheetContent,
  Switch,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { formatDay, useAccess, useClock, useErrorText, type RosterRow } from './hooks';
import { AttendanceSectionNav } from './section-nav';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<RosterRow>();
const TARGETS = ['person', 'team', 'location', 'grade', 'default'] as const;
type Target = (typeof TARGETS)[number];

/** Who works which shift and weekly-off pattern, from a date. The most specific assignment wins; none overlap. */
export function RosterPage() {
  const t = useTranslations('attendance.roster');
  const locale = useLocale();
  const access = useAccess();
  const errorText = useErrorText();
  const clock = useClock();
  const utils = trpc.useUtils();
  const list = trpc.attendance.roster.list.useQuery(undefined, { retry: false });
  const end = trpc.attendance.roster.end.useMutation();
  const [assigning, setAssigning] = useState(false);
  const [ending, setEnding] = useState<RosterRow | null>(null);
  const rows = useMemo(() => list.data ?? [], [list.data]);

  const columns = useMemo(
    () => [
      helper.accessor('targetType', {
        header: t('target'),
        cell: (c) => t(`targets.${c.getValue()}`),
        meta: {
          label: t('target'),
          exportValue: (r) => t(`targets.${(r as RosterRow).targetType}`),
        },
      }),
      helper.accessor((r) => r.targetName || '—', {
        id: 'name',
        header: t('who'),
        meta: { label: t('who') },
      }),
      helper.accessor('shiftCode', { header: t('shift'), meta: { label: t('shift') } }),
      helper.accessor('patternCode', { header: t('pattern'), meta: { label: t('pattern') } }),
      helper.accessor('effectiveFrom', {
        header: t('from'),
        cell: (c) => <span className="num">{formatDay(c.getValue(), locale)}</span>,
        meta: { label: t('from'), exportValue: (r) => (r as RosterRow).effectiveFrom },
      }),
      helper.accessor((r) => r.effectiveTo ?? '', {
        id: 'to',
        header: t('to'),
        cell: (c) => (
          <span className="num">{c.getValue() ? formatDay(c.getValue(), locale) : t('open')}</span>
        ),
        meta: { label: t('to') },
      }),
      helper.display({
        id: 'actions',
        header: t('actions'),
        enableSorting: false,
        cell: (c) =>
          access.rosterManage && !c.row.original.effectiveTo ? (
            <Button size="sm" onClick={() => setEnding(c.row.original)}>
              {t('end')}
            </Button>
          ) : null,
        meta: { label: t('actions') },
      }),
    ],
    [t, locale, access.rosterManage],
  );

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.rosterManage ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setAssigning(true)}
              data-testid="assign-roster"
            >
              {t('assign')}
            </Button>
          ) : undefined,
        }}
        above={
          <>
            <AttendanceSectionNav />
            {list.isError && <LoadError query={list} title={errorText(list.error)} />}
            <Banner tone="info" title={t('precedenceTitle')} className="mb-4">
              {t('precedence')}
            </Banner>
          </>
        }
        table={
          list.isLoadingError ? null : !list.isLoading && rows.length === 0 ? (
            <FirstRun
              illustration="calendar"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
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
                <span className="block">
                  <span className="block truncate text-body font-medium">
                    {t(`targets.${r.targetType}`)}
                    {r.targetName ? ` · ${r.targetName}` : ''}
                  </span>
                  <span className="block truncate text-callout text-text-2">
                    {r.shiftCode} · {r.patternCode} · {formatDay(r.effectiveFrom, locale)}
                  </span>
                </span>
              )}
            />
          )
        }
      />
      {assigning && <AssignSheet onClose={() => setAssigning(false)} />}
      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(open) => !open && setEnding(null)}
        title={t('endTitle')}
        description={t('endText', {
          who: ending?.targetName || (ending ? t(`targets.${ending.targetType}`) : ''),
        })}
        confirmLabel={t('end')}
        onConfirm={async () => {
          if (!ending || !clock.today) return;
          try {
            await end.mutateAsync({ id: ending.id, effectiveTo: clock.today });
            await utils.attendance.roster.invalidate();
            toast({ tone: 'positive', title: t('ended') });
          } catch (error) {
            toast({ tone: 'negative', title: errorText(error) });
          }
          setEnding(null);
        }}
      />
    </>
  );
}

function AssignSheet({ onClose }: { onClose: () => void }) {
  const t = useTranslations('attendance.roster');
  const errorText = useErrorText();
  const clock = useClock();
  const utils = trpc.useUtils();
  const targets = trpc.attendance.roster.targets.useQuery(undefined, { retry: false });
  const shifts = trpc.attendance.shifts.list.useQuery(undefined, { retry: false });
  const patterns = trpc.attendance.patterns.list.useQuery(undefined, { retry: false });
  const assign = trpc.attendance.roster.assign.useMutation();
  const [type, setType] = useState<Target>('person');
  const [target, setTarget] = useState<string>('');
  const [shiftId, setShiftId] = useState('');
  const [patternId, setPatternId] = useState('');
  const [from, setFrom] = useState<string | null>(clock.today);
  const [to, setTo] = useState<string | null>(null);
  const [replace, setReplace] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);

  const options =
    type === 'person'
      ? (targets.data?.people ?? []).map((p) => ({ value: p.id, label: p.name }))
      : type === 'team'
        ? (targets.data?.positions ?? []).map((p) => ({ value: p.id, label: p.label }))
        : type === 'location'
          ? (targets.data?.locations ?? []).map((p) => ({ value: p.id, label: p.name }))
          : type === 'grade'
            ? (targets.data?.grades ?? []).map((p) => ({ value: p.id, label: p.name }))
            : [];

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={t('assign')}
        description={t('assignText')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={assign.isPending}
              disabled={!from || !shiftId || !patternId || (type !== 'default' && !target)}
              onClick={async () => {
                setFailure(null);
                try {
                  await assign.mutateAsync({
                    targetType: type,
                    targetId: type === 'default' ? null : target,
                    shiftId,
                    weekPatternId: patternId,
                    effectiveFrom: from!,
                    effectiveTo: to,
                    replace,
                  });
                  await utils.attendance.invalidate();
                  toast({ tone: 'positive', title: t('assigned') });
                  onClose();
                } catch (error) {
                  setFailure(errorText(error));
                }
              }}
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('target')} required>
            <Select
              aria-label={t('target')}
              value={type}
              onValueChange={(v) => {
                setType(v as Target);
                setTarget('');
              }}
              options={TARGETS.map((x) => ({ value: x, label: t(`targets.${x}`) }))}
            />
          </Field>
          {type !== 'default' && (
            <Field label={t(`pick.${type}`)} required>
              <Select
                aria-label={t(`pick.${type}`)}
                value={target}
                onValueChange={setTarget}
                options={options}
                placeholder={t('choose')}
              />
            </Field>
          )}
          <Field label={t('shift')} required>
            <Select
              aria-label={t('shift')}
              value={shiftId}
              onValueChange={setShiftId}
              placeholder={t('choose')}
              options={(shifts.data ?? [])
                .filter((x) => x.active)
                .map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))}
            />
          </Field>
          <Field label={t('pattern')} required>
            <Select
              aria-label={t('pattern')}
              value={patternId}
              onValueChange={setPatternId}
              placeholder={t('choose')}
              options={(patterns.data ?? [])
                .filter((x) => x.active)
                .map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('from')} required>
              <DatePicker
                value={from}
                onValueChange={setFrom}
                {...(clock.today ? { today: clock.today } : {})}
              />
            </Field>
            <Field label={t('to')} hint={t('toHint')}>
              <DatePicker
                value={to}
                onValueChange={setTo}
                {...(clock.today ? { today: clock.today } : {})}
              />
            </Field>
          </div>
          <Switch
            label={t('replace')}
            description={t('replaceText')}
            checked={replace}
            onCheckedChange={setReplace}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
