'use client';

import {
  Badge,
  Banner,
  Button,
  Combobox,
  CollectionPage,
  DataTable,
  DatePicker,
  EmptyState,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  Textarea,
  createDataTableColumns,
  toast,
  type DataTableColumn,
} from '@solarhr/ui';
import { Plus, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { dayText, useIncentiveAccess, useIncentiveError, type InputRow } from './hooks';

const col = createDataTableColumns<InputRow>();

const who = (r: InputRow): string =>
  r.personName ?? r.team ?? r.shares.map((x) => x.name).join(', ');

/** What happened: every input, with the way to enter one, upload a file and void a wrong one. */
export function InputsPage() {
  const t = useTranslations('incentives.inputs');
  const statusText = useTranslations('incentives.inputStatus');
  const access = useIncentiveAccess();
  const list = trpc.incentives.inputs.list.useQuery({}, { retry: false });
  const [entering, setEntering] = useState(false);
  const [open, setOpen] = useState<InputRow | null>(null);
  const columns = useMemo(
    () =>
      [
        col.accessor((r) => `${r.schemeName} ${r.ref}`, {
          id: 'what',
          header: t('what'),
          meta: { label: t('what'), primary: true },
          cell: (info) => {
            const r = info.row.original;
            return (
              <span className="flex flex-col" data-testid="input-row" data-id={r.id}>
                <span className="text-callout">{r.ref || r.schemeName}</span>
                <span className="text-caption text-text-2">{r.schemeName}</span>
              </span>
            );
          },
        }),
        col.accessor((r) => who(r), {
          id: 'who',
          header: t('who'),
          meta: { label: t('who') },
          cell: (info) => info.getValue(),
        }),
        col.accessor('occurredOn', {
          id: 'date',
          header: t('date'),
          meta: { label: t('date') },
          cell: (info) => dayText(info.getValue()),
        }),
        col.accessor('value', {
          id: 'value',
          header: t('value'),
          meta: { label: t('value'), align: 'right' },
          cell: (info) => (
            <span className="num">
              {info.row.original.measure === 'target' ? `${t('target')} ` : ''}
              {info.getValue()}
            </span>
          ),
        }),
        col.accessor('status', {
          id: 'status',
          header: t('status'),
          meta: { label: t('status') },
          cell: (info) => (
            <Badge
              tone={
                info.getValue() === 'voided'
                  ? 'neutral'
                  : info.getValue() === 'paid'
                    ? 'positive'
                    : 'accent'
              }
              icon={false}
            >
              <span data-testid="input-status" data-status={info.getValue()}>
                {statusText(info.getValue() as never)}
              </span>
            </Badge>
          ),
        }),
      ] as DataTableColumn<InputRow>[],
    [t, statusText],
  );
  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.inputEnter ? (
            <>
              <Button asChild leading={<Upload />} data-testid="upload-inputs">
                <Link href="/staff/incentives/inputs/upload">{t('upload')}</Link>
              </Button>
              <Button
                variant="primary"
                leading={<Plus />}
                onClick={() => setEntering(true)}
                data-testid="enter-input"
              >
                {t('enter')}
              </Button>
            </>
          ) : undefined,
        }}
        above={list.isError ? <LoadError query={list} /> : undefined}
        table={
          list.isLoadingError ? null : !list.data ? (
            <Skeleton className="h-48" rounded="card" />
          ) : (
            <DataTable<InputRow>
              data={list.data}
              columns={columns}
              getRowId={(r) => r.id}
              label={t('title')}
              selectable={false}
              onRowOpen={(r) => setOpen(r)}
              empty={
                <EmptyState
                  illustration="documents"
                  title={t('emptyTitle')}
                  description={t('emptyText')}
                />
              }
              renderMobileRow={(r) => (
                <div className="flex flex-col gap-1 py-1" data-testid="input-row" data-id={r.id}>
                  <div className="flex items-start justify-between gap-3">
                    <span className="min-w-0 text-callout">{r.ref || r.schemeName}</span>
                    <span className="num shrink-0 text-callout">{r.value}</span>
                  </div>
                  <span className="text-caption text-text-2">
                    {who(r)} · {dayText(r.occurredOn)} · {statusText(r.status as never)}
                  </span>
                </div>
              )}
            />
          )
        }
      />
      {access.inputEnter && <EnterSheet open={entering} onClose={() => setEntering(false)} />}
      <InputSheet row={open} onClose={() => setOpen(null)} canVoid={access.inputEnter} />
    </>
  );
}

function InputSheet({
  row,
  onClose,
  canVoid,
}: {
  row: InputRow | null;
  onClose: () => void;
  canVoid: boolean;
}) {
  const t = useTranslations('incentives.inputSheet');
  const tc = useTranslations('incentives.common');
  const statusText = useTranslations('incentives.inputStatus');
  const errorText = useIncentiveError();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const voidIt = trpc.incentives.inputs.void.useMutation({
    onSuccess: () => {
      toast({ title: t('voided'), tone: 'positive' });
      void utils.incentives.invalidate();
      setReason('');
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  return (
    <Sheet open={row !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={row?.ref || row?.schemeName || t('title')}
        description={row ? `${row.schemeName} · ${statusText(row.status as never)}` : ''}
        footer={<Button onClick={onClose}>{tc('close')}</Button>}
      >
        {row && (
          <div className="flex flex-col gap-3" data-testid="input-detail">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-callout">
              <dt className="text-text-2">{t('who')}</dt>
              <dd>{who(row)}</dd>
              <dt className="text-text-2">{t('period')}</dt>
              <dd>{`${dayText(row.periodFrom)} – ${dayText(row.periodTo)}`}</dd>
              <dt className="text-text-2">{t('date')}</dt>
              <dd>{dayText(row.occurredOn)}</dd>
              <dt className="text-text-2">{t('value')}</dt>
              <dd className="num">{row.value}</dd>
              <dt className="text-text-2">{t('evidence')}</dt>
              <dd>{row.evidence}</dd>
              <dt className="text-text-2">{t('enteredBy')}</dt>
              <dd>{t(`source.${row.source}` as never)}</dd>
            </dl>
            {row.shares.length > 0 && (
              <ul className="text-callout">
                {row.shares.map((x) => (
                  <li key={x.personId + (x.role ?? '')}>
                    {x.name} · {x.bps !== null ? `${x.bps / 100}%` : x.role}
                  </li>
                ))}
              </ul>
            )}
            {row.voidReason && <Banner tone="info" title={row.voidReason} />}
            {canVoid && (row.status === 'open' || row.status === 'in_cycle') && (
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  setError(null);
                  voidIt.mutate({ inputId: row.id, reason });
                }}
              >
                <Field label={t('reason')} hint={t('reasonHint')}>
                  <Textarea
                    rows={2}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    aria-label={t('reason')}
                    data-testid="void-reason"
                  />
                </Field>
                <Button type="submit" loading={voidIt.isPending} data-testid="void-input">
                  {t('void')}
                </Button>
                {error && <Banner tone="negative" title={error} />}
              </form>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

interface ShareRow {
  personId: string | null;
  value: string;
}

function EnterSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('incentives.enter');
  const tc = useTranslations('incentives.common');
  const errorText = useIncentiveError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const schemes = trpc.incentives.schemes.list.useQuery(undefined, { retry: false, enabled: open });
  const people = trpc.incentives.inputs.people.useQuery(undefined, { retry: false, enabled: open });
  const departments = trpc.org.departments.list.useQuery(undefined, {
    retry: false,
    enabled: open,
  });
  const [schemeId, setSchemeId] = useState<string | null>(null);
  const [measure, setMeasure] = useState<'value' | 'target'>('value');
  const [subject, setSubject] = useState<'person' | 'team'>('person');
  const [personId, setPersonId] = useState<string | null>(null);
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [ref, setRef] = useState('');
  const [from, setFrom] = useState<string | null>(today);
  const [to, setTo] = useState<string | null>(today);
  const [value, setValue] = useState('');
  const [shares, setShares] = useState<ShareRow[]>([{ personId: null, value: '' }]);
  const [evidence, setEvidence] = useState('');
  const [error, setError] = useState<string | null>(null);
  const kind = schemes.data?.find((s) => s.id === schemeId)?.kind ?? null;
  const shared = kind === 'deal' || kind === 'milestone';
  const enter = trpc.incentives.inputs.enter.useMutation({
    onSuccess: () => {
      toast({ title: t('entered'), tone: 'positive' });
      void utils.incentives.invalidate();
      setValue('');
      setRef('');
      setEvidence('');
      setShares([{ personId: null, value: '' }]);
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    if (!schemeId || !from || !to || !evidence.trim()) {
      setError(tc('incomplete'));
      return;
    }
    enter.mutate({
      schemeId,
      measure: kind === 'target' ? measure : 'value',
      ...(!shared && kind !== 'referral' && subject === 'team' && departmentId
        ? { departmentId }
        : {}),
      ...(!shared && (subject === 'person' || kind === 'referral') && personId ? { personId } : {}),
      ref,
      periodFrom: from,
      periodTo: to,
      value: value.trim() || '0',
      shares: shared
        ? shares
            .filter((x) => x.personId)
            .map((x) =>
              kind === 'deal'
                ? { personId: x.personId!, bps: Math.round(Number(x.value) * 100) }
                : { personId: x.personId!, role: x.value.trim() },
            )
        : [],
      evidence: evidence.trim(),
    });
  };
  const personOptions = (people.data ?? []).map((p) => ({ value: p.id, label: p.name }));
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={enter.isPending}
              onClick={submit}
              data-testid="input-submit"
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {schemes.isError && <LoadError query={schemes} />}
          <Field label={t('scheme')} required>
            <Select
              value={schemeId ?? ''}
              onValueChange={(v) => setSchemeId(v)}
              options={(schemes.data ?? [])
                .filter((s) => s.kind !== 'retention')
                .map((s) => ({ value: s.id, label: s.name }))}
              placeholder={t('pickScheme')}
              aria-label={t('scheme')}
            />
          </Field>
          {kind === 'target' && (
            <Field label={t('measure')}>
              <Select
                value={measure}
                onValueChange={(v) => setMeasure(v as 'value' | 'target')}
                options={[
                  { value: 'value', label: t('measureValue') },
                  { value: 'target', label: t('measureTarget') },
                ]}
                aria-label={t('measure')}
              />
            </Field>
          )}
          {(kind === 'target' || kind === 'slab') && (
            <Field label={t('subject')}>
              <Select
                value={subject}
                onValueChange={(v) => setSubject(v as 'person' | 'team')}
                options={[
                  { value: 'person', label: t('subjectPerson') },
                  { value: 'team', label: t('subjectTeam') },
                ]}
                aria-label={t('subject')}
              />
            </Field>
          )}
          {kind !== null && !shared && (subject === 'person' || kind === 'referral') && (
            <Field label={kind === 'referral' ? t('referrer') : t('person')} required>
              <Combobox
                value={personId}
                onValueChange={setPersonId}
                options={personOptions}
                placeholder={t('pickPerson')}
                searchPlaceholder={t('searchPerson')}
                aria-label={t('person')}
              />
            </Field>
          )}
          {kind !== null && !shared && subject === 'team' && kind !== 'referral' && (
            <Field label={t('team')} required>
              <Select
                value={departmentId ?? ''}
                onValueChange={setDepartmentId}
                options={(departments.data ?? []).map((d) => ({ value: d.id, label: d.name }))}
                placeholder={t('pickTeam')}
                aria-label={t('team')}
              />
            </Field>
          )}
          {(shared || kind === 'referral') && (
            <Field
              label={kind === 'referral' ? t('joiner') : t('reference')}
              hint={t('referenceHint')}
              required
            >
              <Input
                value={ref}
                onChange={(e) => setRef(e.target.value)}
                aria-label={t('reference')}
                data-testid="input-ref"
              />
            </Field>
          )}
          {!shared && kind !== 'referral' && (
            <Field label={t('reference')} hint={t('referenceOptional')}>
              <Input
                value={ref}
                onChange={(e) => setRef(e.target.value)}
                aria-label={t('reference')}
                data-testid="input-ref"
              />
            </Field>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('from')} required>
              <DatePicker
                value={from}
                onValueChange={setFrom}
                today={today}
                clearable={false}
                aria-label={t('from')}
              />
            </Field>
            <Field label={t('to')} required>
              <DatePicker
                value={to}
                onValueChange={setTo}
                today={today}
                clearable={false}
                aria-label={t('to')}
              />
            </Field>
          </div>
          <Field
            label={kind === 'referral' ? t('days') : t('value')}
            hint={kind === 'deal' ? t('dealValueHint') : t('valueHint')}
            required
          >
            <Input
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-label={t('value')}
              data-testid="input-value"
            />
          </Field>
          {shared && (
            <div className="flex flex-col gap-2" data-testid="input-shares">
              <span className="text-callout">
                {kind === 'deal' ? t('sharesDeal') : t('sharesMilestone')}
              </span>
              {shares.map((row, i) => (
                <div key={i} className="grid grid-cols-[1fr_8rem] gap-2">
                  <Combobox
                    value={row.personId}
                    onValueChange={(v) =>
                      setShares(shares.map((x, j) => (j === i ? { ...x, personId: v } : x)))
                    }
                    options={personOptions}
                    placeholder={t('pickPerson')}
                    searchPlaceholder={t('searchPerson')}
                    aria-label={t('person')}
                  />
                  <Input
                    value={row.value}
                    onChange={(e) =>
                      setShares(
                        shares.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)),
                      )
                    }
                    placeholder={kind === 'deal' ? t('sharePercent') : t('shareRole')}
                    aria-label={kind === 'deal' ? t('sharePercent') : t('shareRole')}
                    data-testid="share-value"
                  />
                </div>
              ))}
              <Button
                onClick={() => setShares([...shares, { personId: null, value: '' }])}
                data-testid="add-share"
              >
                {t('addShare')}
              </Button>
            </div>
          )}
          <Field label={t('evidence')} hint={t('evidenceHint')} required>
            <Textarea
              rows={2}
              value={evidence}
              onChange={(e) => setEvidence(e.target.value)}
              aria-label={t('evidence')}
              data-testid="input-evidence"
            />
          </Field>
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
