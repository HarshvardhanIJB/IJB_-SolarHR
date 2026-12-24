'use client';

import {
  Badge,
  Banner,
  Button,
  Checkbox,
  CollectionPage,
  DataTable,
  DatePicker,
  Field,
  FirstRun,
  Input,
  Select,
  Sheet,
  SheetContent,
  Switch,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { LEAVE_CATEGORIES, readTypeRules, type TypeRules } from '@solarhr/module-leave/client';
import { Plus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { DecisionButtons, useDecidable } from './decision';
import { formatDay, useAccess, useErrorText, type LeaveTypeRow } from './hooks';
import { LeaveSectionNav } from './section-nav';
import { TypeRulesForm } from './type-rules-form';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<LeaveTypeRow>();
const EMPLOYMENT_TYPES = ['permanent', 'fixed_term', 'probation', 'trainee', 'consultant'] as const;

/** Leave types are data (LVE-02): each has properties that change as a new version, never an overwrite. */
export function TypesPage() {
  const t = useTranslations('leave.types');
  const tc = useTranslations('leave.categories');
  const errorText = useErrorText();
  const access = useAccess();
  const list = trpc.leave.types.list.useQuery({ includeInactive: true }, { retry: false });
  const rows = useMemo(() => list.data ?? [], [list.data]);
  const [editing, setEditing] = useState<LeaveTypeRow | 'new' | null>(null);
  const yes = t('yes');
  const no = t('no');

  const columns = useMemo(
    () => [
      helper.accessor('code', { header: t('code'), meta: { label: t('code') } }),
      helper.accessor('name', { header: t('name'), meta: { label: t('name') } }),
      helper.accessor('category', {
        header: t('category'),
        cell: (c) => tc(c.getValue() as 'earned'),
        meta: {
          label: t('category'),
          exportValue: (r) => tc((r as LeaveTypeRow).category as 'earned'),
        },
      }),
      helper.display({
        id: 'paid',
        header: t('paid'),
        cell: (c) =>
          c.row.original.version?.paid ? (
            <Badge tone="positive" icon={false}>
              {yes}
            </Badge>
          ) : (
            <Badge tone="warning" icon={false}>
              {no}
            </Badge>
          ),
        meta: { label: t('paid') },
      }),
      helper.display({
        id: 'half',
        header: t('halfDays'),
        cell: (c) => (c.row.original.version?.halfDaysAllowed ? yes : no),
        meta: { label: t('halfDays') },
      }),
      helper.display({
        id: 'accrues',
        header: t('accrues'),
        cell: (c) => (c.row.original.version?.accrues ? yes : no),
        meta: { label: t('accrues') },
      }),
      helper.display({
        id: 'document',
        header: t('document'),
        cell: (c) => {
          const days = c.row.original.version?.documentAfterDays;
          return days === null || days === undefined ? t('never') : t('afterDays', { count: days });
        },
        meta: { label: t('document') },
      }),
      helper.display({
        id: 'active',
        header: t('status'),
        cell: (c) =>
          c.row.original.active ? (
            <Badge tone="positive">{t('active')}</Badge>
          ) : (
            <Badge tone="neutral">{t('inactive')}</Badge>
          ),
        meta: { label: t('status') },
      }),
    ],
    [t, tc, yes, no],
  );

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.typeManage ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setEditing('new')}
              data-testid="new-type"
            >
              {t('new')}
            </Button>
          ) : undefined,
        }}
        above={
          <>
            <LeaveSectionNav />
            {list.isError && <LoadError query={list} title={errorText(list.error)} />}
            <PendingChanges />
          </>
        }
        table={
          list.isLoadingError ? null : !list.isLoading && rows.length === 0 ? (
            <FirstRun
              illustration="documents"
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
              onRowOpen={(r) => setEditing(r)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.name}</span>
                    <span className="block truncate text-callout text-text-2">
                      {r.code} · {tc(r.category as 'earned')}
                    </span>
                  </span>
                  {r.version?.paid ? (
                    <Badge tone="positive" icon={false}>
                      {t('paid')}
                    </Badge>
                  ) : (
                    <Badge tone="warning" icon={false}>
                      {t('unpaid')}
                    </Badge>
                  )}
                </span>
              )}
            />
          )
        }
      />
      {editing && (
        <TypeSheet
          types={rows}
          type={editing === 'new' ? null : editing}
          canEdit={access.typeManage}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

/** Rule changes that move balances or money, waiting for a second person. */
function PendingChanges() {
  const t = useTranslations('leave.types');
  const locale = useLocale();
  const utils = trpc.useUtils();
  const changes = trpc.leave.types.changes.useQuery(undefined, { retry: false });
  const decidable = useDecidable('leave.type_change');
  if ((changes.data ?? []).length === 0) return null;
  return (
    <ul className="mb-4 flex flex-col gap-2" data-testid="type-changes">
      {(changes.data ?? []).map((change) => (
        <li
          key={change.id}
          className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border p-3 text-callout"
        >
          <span>
            {t('pendingChange', {
              name: change.typeName,
              date: formatDay(change.effectiveFrom, locale, 'full'),
            })}
          </span>
          {change.approvalRequestId && decidable.has(change.approvalRequestId) && (
            <DecisionButtons
              requestId={change.approvalRequestId}
              subject={change.typeName}
              onDone={() => void utils.leave.invalidate()}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

function TypeSheet({
  types,
  type,
  canEdit,
  onClose,
}: {
  types: LeaveTypeRow[];
  type: LeaveTypeRow | null;
  canEdit: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('leave.types');
  const tc = useTranslations('leave.categories');
  const te = useTranslations('leave.types.kinds');
  const errorText = useErrorText();
  const today = useOrgToday();
  const utils = trpc.useUtils();
  const save = trpc.leave.types.save.useMutation();
  const v = type?.version;
  const [code, setCode] = useState(type?.code ?? '');
  const [name, setName] = useState(type?.name ?? '');
  const [category, setCategory] = useState<(typeof LEAVE_CATEGORIES)[number]>(
    (type?.category as 'custom') ?? 'custom',
  );
  const [active, setActive] = useState(type?.active ?? true);
  const [from, setFrom] = useState(type ? today : `${today.slice(0, 4)}-01-01`);
  const [paid, setPaid] = useState(v?.paid ?? true);
  const [half, setHalf] = useState(v?.halfDaysAllowed ?? true);
  const [accrues, setAccrues] = useState(v?.accrues ?? false);
  const [docDays, setDocDays] = useState(
    v?.documentAfterDays === null || v?.documentAfterDays === undefined
      ? ''
      : String(v.documentAfterDays),
  );
  const [gender, setGender] = useState<'any' | 'female' | 'male'>(
    (v?.eligibleGender as 'female' | 'male' | null) ?? 'any',
  );
  const [kinds, setKinds] = useState<string[]>(v?.eligibleEmploymentTypes ?? []);
  const [rules, setRules] = useState<TypeRules>(() => readTypeRules(v?.rules));
  const [failure, setFailure] = useState<string | null>(null);

  const send = async () => {
    setFailure(null);
    try {
      const result = await save.mutateAsync({
        ...(type ? { id: type.id } : {}),
        code,
        name,
        category,
        active,
        effectiveFrom: from,
        paid: category === 'unpaid' ? false : paid,
        halfDaysAllowed: half,
        documentAfterDays: docDays === '' ? null : Number(docDays),
        accrues,
        eligibleGender: gender === 'any' ? null : gender,
        eligibleEmploymentTypes: kinds as (typeof EMPLOYMENT_TYPES)[number][],
        rules,
      });
      await utils.leave.invalidate();
      toast({
        tone: 'positive',
        title: result.pending ? t('sentForApproval') : t('saved'),
      });
      onClose();
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={type ? type.name : t('newTitle')}
        description={type ? t('editBody') : t('newBody')}
        width="lg"
        footer={
          canEdit ? (
            <div className="flex w-full justify-end gap-2">
              <Button onClick={onClose}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={save.isPending}
                disabled={!code || name.trim().length < 2}
                onClick={send}
                data-testid="save-type"
              >
                {t('save')}
              </Button>
            </div>
          ) : undefined
        }
      >
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (canEdit) void send();
          }}
          aria-label={type ? type.name : t('newTitle')}
        >
          {failure && <Banner tone="negative" title={failure} />}
          <div className="grid grid-cols-[120px_1fr] gap-3">
            <Field label={t('code')}>
              <Input
                value={code}
                disabled={!!type || !canEdit}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                maxLength={16}
              />
            </Field>
            <Field label={t('name')}>
              <Input
                value={name}
                disabled={!canEdit}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
              />
            </Field>
          </div>
          <Field label={t('category')}>
            <Select
              aria-label={t('category')}
              value={category}
              disabled={!!type || !canEdit}
              onValueChange={(c) => setCategory(c as (typeof LEAVE_CATEGORIES)[number])}
              options={LEAVE_CATEGORIES.map((c) => ({ value: c, label: tc(c) }))}
            />
          </Field>
          <Field label={t('effectiveFrom')} hint={type ? t('effectiveHint') : undefined}>
            <DatePicker
              value={from || null}
              onValueChange={(d) => setFrom(d ?? '')}
              disabled={!canEdit}
              today={today}
            />
          </Field>
          <div className="flex flex-col gap-4">
            <Switch
              label={t('paid')}
              checked={category === 'unpaid' ? false : paid}
              disabled={!canEdit || category === 'unpaid'}
              onCheckedChange={setPaid}
            />
            <Switch
              label={t('halfDays')}
              checked={half}
              disabled={!canEdit}
              onCheckedChange={setHalf}
            />
            <Switch
              label={t('accrues')}
              description={t('accruesHint')}
              checked={accrues}
              disabled={!canEdit}
              onCheckedChange={setAccrues}
            />
            {type && (
              <Switch
                label={t('active')}
                checked={active}
                disabled={!canEdit}
                onCheckedChange={setActive}
              />
            )}
          </div>
          <Field label={t('documentAfter')} hint={t('documentHint')}>
            <Input
              inputMode="numeric"
              value={docDays}
              disabled={!canEdit}
              onChange={(e) => setDocDays(e.target.value.replace(/\D/g, ''))}
              placeholder={t('never')}
            />
          </Field>
          <Field label={t('gender')}>
            <Select
              aria-label={t('gender')}
              value={gender}
              disabled={!canEdit}
              onValueChange={(g) => setGender(g as 'any')}
              options={[
                { value: 'any', label: t('anyone') },
                { value: 'female', label: t('female') },
                { value: 'male', label: t('male') },
              ]}
            />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-callout font-medium">{t('employmentTypes')}</legend>
            <p className="text-callout text-text-2">{t('employmentHint')}</p>
            {EMPLOYMENT_TYPES.map((kind) => (
              <Checkbox
                key={kind}
                label={te(kind)}
                checked={kinds.includes(kind)}
                disabled={!canEdit}
                onCheckedChange={(on) =>
                  setKinds(on ? [...kinds, kind] : kinds.filter((k) => k !== kind))
                }
              />
            ))}
          </fieldset>
          <TypeRulesForm
            value={rules}
            onChange={setRules}
            category={category}
            otherTypes={types
              .filter((x) => x.id !== type?.id && x.active)
              .map((x) => ({ code: x.code, name: x.name }))}
            disabled={!canEdit}
          />
        </form>
      </SheetContent>
    </Sheet>
  );
}
