'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  Field,
  FirstRun,
  Input,
  Select,
  Sheet,
  SheetContent,
  Switch,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { CompensationSectionNav } from './section-nav';
import { NoAccess } from './no-access';
import { useCan, useCompError, type ComponentRow, type CompOutputs } from './hooks';
import { LoadError } from '../load-error';

type Flags = CompOutputs['components']['flags'];
const helper = createDataTableColumns<ComponentRow>();

/** The derived wage flags of a category: read-only chips, never switches. */
export function FlagChips({ flags }: { flags: Flags['flags'][string] | null | undefined }) {
  const t = useTranslations('compensation.components');
  if (!flags) return <span className="text-text-2">{t('flags.unknown')}</span>;
  return (
    <span className="flex flex-wrap gap-1" data-testid="wage-flags">
      {(['pf', 'esi', 'bonus'] as const).map((key) => (
        <Badge key={key} tone={flags[key] ? 'positive' : 'neutral'}>
          {t(`flags.${key}`)}: {flags[key] ? t('flags.counts') : t('flags.no')}
        </Badge>
      ))}
      {flags.shareLimited && <Badge tone="warning">{t('flags.shareLimited')}</Badge>}
    </span>
  );
}

/** Salary component library: code, formula, category; PF, ESI and bonus treatment derived from the rules. */
export function ComponentsPage() {
  const t = useTranslations('compensation.components');
  const { can } = useCan();
  const list = trpc.compensation.components.list.useQuery(undefined, { retry: false });
  const flags = trpc.compensation.components.flags.useQuery(undefined, { retry: false });
  const [editing, setEditing] = useState<ComponentRow | 'new' | null>(null);

  const columns = useMemo(
    () => [
      helper.accessor('code', {
        header: t('cols.component'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="font-medium">{c.row.original.label}</span>
            <span className="font-mono text-caption text-text-2">{c.getValue()}</span>
          </span>
        ),
        meta: { label: t('cols.component') },
      }),
      helper.accessor('category', {
        header: t('cols.category'),
        cell: (c) => t(`categories.${c.getValue()}` as never) || c.getValue(),
        meta: { label: t('cols.category') },
      }),
      helper.accessor('paid', {
        header: t('cols.kind'),
        cell: (c) => (
          <Badge tone={c.getValue() ? 'accent' : 'neutral'}>
            {c.getValue() ? t('paid') : t('working')}
          </Badge>
        ),
        meta: {
          label: t('cols.kind'),
          exportValue: (r) => ((r as ComponentRow).paid ? 'paid' : 'working'),
        },
      }),
      helper.accessor((r) => `${r.taxable ? 'T' : ''}${r.prorate ? 'P' : ''}`, {
        id: 'treatment',
        header: t('cols.treatment'),
        cell: (c) => (
          <span className="text-callout text-text-2">
            {[
              c.row.original.taxable ? t('taxable') : t('nonTaxable'),
              c.row.original.prorate ? t('prorated') : t('notProrated'),
            ].join(' · ')}
          </span>
        ),
        meta: { label: t('cols.treatment') },
      }),
      helper.accessor((r) => r.category, {
        id: 'derived',
        header: t('cols.derived'),
        enableSorting: false,
        cell: (c) => <FlagChips flags={flags.data?.flags[c.getValue()]} />,
        meta: {
          label: t('cols.derived'),
          exportValue: (r) => {
            const f = flags.data?.flags[(r as ComponentRow).category];
            return f
              ? `PF ${f.pf ? 'yes' : 'no'}, ESI ${f.esi ? 'yes' : 'no'}, bonus ${f.bonus ? 'yes' : 'no'}`
              : '';
          },
        },
      }),
      helper.accessor('revision', {
        header: t('cols.revision'),
        cell: (c) => <span className="num">{c.getValue()}</span>,
        meta: { label: t('cols.revision') },
      }),
    ],
    [t, flags.data],
  );

  if (list.isError && list.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  const rows = list.data ?? [];
  const regime = flags.data
    ? (Object.values(flags.data.flags).find((f) => f?.regime)?.regime ?? null)
    : null;

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: can('compensation.component.manage') ? (
            <Button variant="primary" leading={<Plus />} onClick={() => setEditing('new')}>
              {t('new')}
            </Button>
          ) : undefined,
        }}
        above={
          <div className="flex flex-col gap-4">
            <CompensationSectionNav />
            {/* A refresh that failed leaves the list on screen with the error above it. */}
            {list.isError && !list.isLoadingError && <LoadError query={list} />}
            <Banner tone="info" title={t('derivedTitle')}>
              {regime
                ? t('derivedBody', {
                    regime: t(`regimes.${regime}` as never),
                    date: flags.data!.date,
                  })
                : t('derivedBodyNone')}
            </Banner>
          </div>
        }
        table={
          list.isLoadingError ? (
            <LoadError query={list} />
          ) : !list.isLoading && rows.length === 0 && !list.isError ? (
            <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.code}
              loading={list.isLoading}
              searchPlaceholder={t('search')}
              exportFileName="salary-components"
              selectable={false}
              onRowOpen={(r) => setEditing(r)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.label}</span>
                    <span className="block truncate font-mono text-caption text-text-2">
                      {r.code}
                    </span>
                  </span>
                  <Badge tone={r.paid ? 'accent' : 'neutral'}>
                    {r.paid ? t('paid') : t('working')}
                  </Badge>
                </span>
              )}
            />
          )
        }
      />
      <ComponentSheet
        key={
          editing === null
            ? 'closed'
            : editing === 'new'
              ? 'new'
              : `${editing.code}@${editing.revision}`
        }
        target={editing}
        categories={flags.data ? Object.keys(flags.data.flags) : []}
        flags={flags.data}
        canManage={can('compensation.component.manage')}
        onClose={() => setEditing(null)}
      />
    </>
  );
}

function ComponentSheet({
  target,
  categories,
  flags,
  canManage,
  onClose,
}: {
  target: ComponentRow | 'new' | null;
  categories: string[];
  flags: Flags | undefined;
  canManage: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('compensation.components');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const utils = trpc.useUtils();
  const existing = target && target !== 'new' ? target : null;
  const [code, setCode] = useState(existing?.code ?? '');
  const [label, setLabel] = useState(existing?.label ?? '');
  const [category, setCategory] = useState(existing?.category ?? categories[0] ?? 'basic');
  const [formula, setFormula] = useState(existing?.formula ?? '');
  const [eligibility, setEligibility] = useState(existing?.eligibility ?? '');
  const [paid, setPaid] = useState(existing?.paid ?? true);
  const [taxable, setTaxable] = useState(existing?.taxable ?? true);
  const [prorate, setProrate] = useState(existing?.prorate ?? true);
  const [description, setDescription] = useState(existing?.description ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = trpc.compensation.components.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.compensation.components.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const history = trpc.compensation.components.history.useQuery(
    { code: existing?.code ?? '' },
    { enabled: !!existing },
  );

  return (
    <Sheet open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={existing ? t('editTitle', { code: existing.code }) : t('newTitle')}
        description={t('sheetBody')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            {canManage && (
              <Button
                variant="primary"
                loading={save.isPending}
                onClick={() => {
                  setError(null);
                  save.mutate({
                    code,
                    label,
                    category,
                    formula,
                    eligibility: eligibility.trim() ? eligibility : null,
                    paid,
                    taxable,
                    prorate,
                    description: description.trim() ? description : null,
                    active: true,
                  });
                }}
              >
                {existing ? t('saveRevision') : t('save')}
              </Button>
            )}
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
          }}
        >
          <Field label={t('fields.code')} hint={t('fields.codeHint')} required>
            <Input
              value={code}
              disabled={!!existing || !canManage}
              onChange={(e) => setCode(e.target.value)}
              className="font-mono"
            />
          </Field>
          <Field label={t('fields.label')} required>
            <Input value={label} disabled={!canManage} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Field label={t('fields.category')} hint={t('fields.categoryHint')} required>
            <Select
              value={category}
              onValueChange={setCategory}
              disabled={!canManage}
              options={categories.map((c) => ({
                value: c,
                label: t(`categories.${c}` as never),
              }))}
            />
          </Field>
          <div className="flex flex-col gap-1">
            <span className="text-callout text-text-2">{t('fields.derived')}</span>
            <FlagChips flags={flags?.flags[category]} />
          </div>
          <Field label={t('fields.formula')} hint={t('fields.formulaHint')} required>
            <Textarea
              rows={3}
              value={formula}
              disabled={!canManage}
              onChange={(e) => setFormula(e.target.value)}
              className="font-mono"
            />
          </Field>
          <Field
            label={t('fields.eligibility')}
            hint={t('fields.eligibilityHint')}
            optionalLabel={tc('optional')}
          >
            <Textarea
              rows={2}
              value={eligibility}
              disabled={!canManage}
              onChange={(e) => setEligibility(e.target.value)}
              className="font-mono"
            />
          </Field>
          <Switch
            checked={paid}
            onCheckedChange={setPaid}
            disabled={!canManage}
            label={t('fields.paid')}
            description={t('fields.paidHint')}
          />
          <Switch
            checked={taxable}
            onCheckedChange={setTaxable}
            disabled={!canManage}
            label={t('fields.taxable')}
          />
          <Switch
            checked={prorate}
            onCheckedChange={setProrate}
            disabled={!canManage}
            label={t('fields.prorate')}
          />
          <Field label={t('fields.description')} optionalLabel={tc('optional')}>
            <Input
              value={description}
              disabled={!canManage}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          {error && <Banner tone="negative" title={error} />}
          {existing && (history.data?.length ?? 0) > 1 && (
            <p className="text-callout text-text-2">
              {t('revisions', { count: history.data?.length ?? 0 })}
            </p>
          )}
        </form>
      </SheetContent>
    </Sheet>
  );
}
