'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  DataTable,
  Field,
  FirstRun,
  Input,
  Page,
  PageHeader,
  Sheet,
  SheetContent,
  Switch,
  createDataTableColumns,
  toast,
  type DataTableColumn,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useErrorText } from './hooks';
import { NoAccess } from './no-access';
import { OrgSectionNav } from './section-nav';
import { LoadError } from '../load-error';

/*
 * Collection + Form for one reference table (departments, grades, designations, cost centres).
 * The page supplies the rows, the columns beyond the shared ones, and the save calls.
 */

export interface MasterField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select';
  required?: boolean;
  hint?: string;
  /** Only editable when creating (codes never change). */
  createOnly?: boolean;
  options?: { value: string; label: string }[];
}

export interface MasterRow {
  id: string;
  active: boolean;
  [key: string]: unknown;
}

export interface MasterPageProps<R extends MasterRow> {
  /** Namespace under `org.master.<id>` in the messages. */
  id: 'grades' | 'designations' | 'costCentres' | 'departments';
  rows: R[] | undefined;
  loading: boolean;
  error?: unknown;
  onRetry: () => unknown;
  forbidden?: boolean;
  canManage: boolean;
  fields: MasterField[];
  columns: DataTableColumn<R>[];
  initial: (row: R | null) => Record<string, string>;
  save: (input: {
    id: string | null;
    values: Record<string, string>;
    active: boolean;
  }) => Promise<unknown>;
  searchPlaceholder: string;
}

export function createMasterColumns<R extends MasterRow>() {
  return createDataTableColumns<R>();
}

/** A reference-data screen: table, "New" and edit in a sheet form, active switch instead of delete. */
export function MasterPage<R extends MasterRow>({
  id,
  rows,
  loading,
  error,
  onRetry,
  forbidden,
  canManage,
  fields,
  columns,
  initial,
  save,
  searchPlaceholder,
}: MasterPageProps<R>) {
  const t = useTranslations(`org.master.${id}`);
  const tc = useTranslations('org.master.common');
  const errorText = useErrorText();
  const [editing, setEditing] = useState<{ row: R | null } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [active, setActive] = useState(true);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (editing) {
      setValues(initial(editing.row));
      setActive(editing.row?.active ?? true);
      setTouched(false);
      setFailure(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const allColumns = useMemo(() => columns, [columns]);
  if (forbidden) {
    return (
      <Page>
        <PageHeader title={t('title')} tabs={<OrgSectionNav inHeader />} />
        <NoAccess />
      </Page>
    );
  }
  const missing = fields.some(
    (f) => f.required && !(f.createOnly && editing?.row) && !values[f.key]?.trim(),
  );
  const submit = async () => {
    setTouched(true);
    if (missing) return;
    setSaving(true);
    setFailure(null);
    try {
      await save({ id: editing?.row?.id ?? null, values, active });
      toast({ title: tc('saved'), tone: 'positive' });
      setEditing(null);
    } catch (e) {
      setFailure(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const input = (f: MasterField): ReactNode => {
    const disabled = f.createOnly && editing?.row !== null && editing !== null;
    const invalid = touched && f.required && !disabled && !values[f.key]?.trim();
    return (
      <Field
        key={f.key}
        label={f.label}
        {...(f.hint ? { hint: f.hint } : {})}
        required={Boolean(f.required && !disabled)}
        {...(invalid ? { error: tc('required') } : {})}
      >
        <Input
          type={f.type === 'number' ? 'number' : 'text'}
          inputMode={f.type === 'number' ? 'numeric' : undefined}
          value={values[f.key] ?? ''}
          disabled={Boolean(disabled)}
          onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
        />
      </Field>
    );
  };

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          tabs: <OrgSectionNav inHeader />,
          actions: canManage ? (
            <Button variant="primary" leading={<Plus />} onClick={() => setEditing({ row: null })}>
              {t('new')}
            </Button>
          ) : undefined,
        }}
        above={
          error ? (
            <LoadError query={{ refetch: onRetry }} title={tc('loadFailed')}>
              {errorText(error)}
            </LoadError>
          ) : undefined
        }
        table={
          error && !rows ? null : !loading && (rows ?? []).length === 0 ? (
            <FirstRun
              illustration="org"
              title={t('emptyTitle')}
              description={t('emptyBody')}
              {...(canManage
                ? {
                    action: (
                      <Button
                        variant="primary"
                        leading={<Plus />}
                        onClick={() => setEditing({ row: null })}
                      >
                        {t('new')}
                      </Button>
                    ),
                  }
                : {})}
            />
          ) : (
            <DataTable
              label={t('title')}
              data={rows ?? []}
              columns={allColumns}
              getRowId={(r) => r.id}
              loading={loading}
              selectable={false}
              maxHeight="fill"
              searchPlaceholder={searchPlaceholder}
              {...(canManage ? { onRowOpen: (row: R) => setEditing({ row }) } : {})}
            />
          )
        }
      />
      <Sheet open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent
          title={editing?.row ? t('editTitle') : t('newTitle')}
          footer={
            <>
              <Button onClick={() => setEditing(null)}>{tc('cancel')}</Button>
              <Button variant="primary" type="submit" form="master-form" loading={saving}>
                {tc('save')}
              </Button>
            </>
          }
        >
          <form
            id="master-form"
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {fields.map(input)}
            {editing?.row && (
              <Switch
                label={tc('active')}
                description={tc('activeHint')}
                checked={active}
                onCheckedChange={setActive}
              />
            )}
            {failure && <Banner tone="negative" title={failure} />}
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}

export function ActiveBadge({ active }: { active: boolean }) {
  const t = useTranslations('org.master.common');
  return (
    <Badge tone={active ? 'positive' : 'neutral'}>
      {active ? t('activeLabel') : t('inactiveLabel')}
    </Badge>
  );
}
