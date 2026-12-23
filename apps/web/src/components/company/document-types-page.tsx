'use client';

import {
  Badge,
  Banner,
  Button,
  Checkbox,
  CollectionPage,
  ConfirmDialog,
  DataTable,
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
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCan, type RouterOutputs } from '../org/hooks';
import { CompanySectionNav, NoAccess, forbidden, useCompanyErrorText } from './shared';

type DocType = RouterOutputs['documents']['types']['list'][number];
const helper = createDataTableColumns<DocType>();
const MEDIA = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
  'text/csv',
] as const;
const MB = 1024 * 1024;
const NONE = '-';

interface Values {
  name: string;
  readPermission: string;
  expires: boolean;
  reminders: string;
  retention: string;
  sensitive: boolean;
  media: string[];
  maxMb: string;
  active: boolean;
}

const empty: Values = {
  name: '',
  readPermission: NONE,
  expires: false,
  reminders: '',
  retention: '',
  sensitive: false,
  media: ['application/pdf', 'image/png', 'image/jpeg'],
  maxMb: '5',
  active: true,
};

const keyOf = (name: string): string => {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return /^[a-z]/.test(slug) ? slug.slice(0, 60) : `type_${slug}`.slice(0, 60);
};

const fromType = (type: DocType): Values => ({
  name: type.name,
  readPermission: type.readPermission ?? NONE,
  expires: type.expires,
  reminders: type.reminderLeadDays.join(', '),
  retention: type.retentionDays ? String(type.retentionDays) : '',
  sensitive: type.sensitive,
  media: [...type.allowedMediaTypes],
  maxMb: String(Math.max(1, Math.round(type.maxSizeBytes / MB))),
  active: type.active,
});

/** Settings › Document types: the kinds of document the company keeps (a Collection with a Form). */
export function DocumentTypesPage() {
  const t = useTranslations('company.documentTypes');
  const tf = useTranslations('company.documentTypes.form');
  const tm = useTranslations('company.documentTypes.media');
  const tc = useTranslations('company.common');
  const { can } = useCan();
  const errorText = useCompanyErrorText();
  const utils = trpc.useUtils();
  const list = trpc.documents.types.list.useQuery(undefined, { retry: false });
  const permissions = trpc.documents.types.readPermissions.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  const upsert = trpc.documents.types.upsert.useMutation();
  const remove = trpc.documents.types.remove.useMutation();
  const [editing, setEditing] = useState<{ row: DocType | null } | null>(null);
  const [values, setValues] = useState<Values>(empty);
  const [touched, setTouched] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const canManage = can('documents.type.manage');
  const row = editing?.row ?? null;

  useEffect(() => {
    if (editing) {
      setValues(editing.row ? fromType(editing.row) : empty);
      setTouched(false);
      setFailure(null);
    }
  }, [editing]);

  const permissionLabel = (key: string | null) =>
    key ? (permissions.data?.find((p) => p.key === key)?.description ?? key) : t('everyone');
  const columns = useMemo(
    () => [
      helper.accessor('name', {
        header: t('cols.name'),
        meta: { label: t('cols.name'), primary: true },
        enableHiding: false,
      }),
      helper.accessor('readPermission', {
        header: t('cols.readers'),
        meta: { label: t('cols.readers') },
        cell: (c) => permissionLabel(c.getValue()),
      }),
      helper.accessor('expires', {
        header: t('cols.expires'),
        meta: { label: t('cols.expires') },
        cell: (c) => (c.getValue() ? t('expiresYes') : t('expiresNo')),
      }),
      helper.accessor('retentionDays', {
        header: t('cols.retention'),
        meta: { label: t('cols.retention') },
        cell: (c) => (c.getValue() ? t('days', { count: c.getValue() as number }) : t('forever')),
      }),
      helper.accessor('active', {
        header: t('cols.status'),
        meta: { label: t('cols.status') },
        cell: (c) =>
          c.getValue() ? (
            <Badge tone="positive">{tc('active')}</Badge>
          ) : (
            <Badge tone="neutral">{t('stopped')}</Badge>
          ),
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, tc, permissions.data],
  );

  if (forbidden(list.error)) {
    return (
      <>
        <CompanySectionNav />
        <NoAccess />
      </>
    );
  }

  const set = <K extends keyof Values>(key: K, value: Values[K]) =>
    setValues((v) => ({ ...v, [key]: value }));
  const leadDays = values.reminders
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .map(Number);
  const badDays = leadDays.some((n) => !Number.isInteger(n) || n <= 0);
  const retentionDays = values.retention.trim() ? Number(values.retention) : null;
  const badRetention =
    retentionDays !== null && (!Number.isInteger(retentionDays) || retentionDays <= 0);
  const maxMb = Number(values.maxMb);
  const badSize = !Number.isFinite(maxMb) || maxMb < 1 || maxMb > 100;
  const key = row ? '' : keyOf(values.name);
  const taken = !row && key !== '' && (list.data ?? []).some((d) => d.key === key);
  const missing =
    !values.name.trim() || values.media.length === 0 || badDays || badRetention || badSize || taken;

  const submit = async () => {
    setTouched(true);
    setFailure(null);
    if (missing) return;
    try {
      await upsert.mutateAsync({
        key: row ? row.key : key,
        name: values.name.trim(),
        allowedMediaTypes: values.media,
        maxSizeBytes: Math.round(maxMb * MB),
        expires: values.expires,
        reminderLeadDays: values.expires ? leadDays : [],
        retentionDays,
        sensitive: values.sensitive,
        readPermission: values.readPermission === NONE ? null : values.readPermission,
        active: values.active,
      });
      toast({ title: tc('save'), tone: 'positive' });
      setEditing(null);
      void utils.documents.types.invalidate();
    } catch (e) {
      setFailure(errorText(e));
    }
  };
  const sendRemove = () =>
    row &&
    remove.mutate(
      { key: row.key },
      {
        onSuccess: () => {
          setRemoving(false);
          setEditing(null);
          void utils.documents.types.invalidate();
        },
        onError: (e) => {
          setRemoving(false);
          setFailure(errorText(e));
        },
      },
    );

  const newButton = canManage ? (
    <Button variant="primary" leading={<Plus />} onClick={() => setEditing({ row: null })}>
      {t('new')}
    </Button>
  ) : undefined;

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          ...(newButton ? { actions: newButton } : {}),
        }}
        above={
          <>
            <CompanySectionNav />
            {Boolean(list.error) && (
              <LoadError query={{ refetch: list.refetch }} title={tc('loadFailed')}>
                {errorText(list.error)}
              </LoadError>
            )}
          </>
        }
        table={
          list.error && !list.data ? null : !list.isLoading && (list.data ?? []).length === 0 ? (
            <FirstRun
              illustration="inbox"
              title={t('emptyTitle')}
              description={t('emptyBody')}
              {...(newButton ? { action: newButton } : {})}
            />
          ) : (
            <DataTable
              label={t('title')}
              data={list.data ?? []}
              columns={columns}
              getRowId={(r) => r.id}
              loading={list.isLoading}
              selectable={false}
              searchPlaceholder={t('search')}
              {...(canManage ? { onRowOpen: (r: DocType) => setEditing({ row: r }) } : {})}
            />
          )
        }
      />
      <Sheet open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent
          width="lg"
          title={row ? tf('editTitle') : tf('newTitle')}
          footer={
            <>
              <Button onClick={() => setEditing(null)}>{tc('cancel')}</Button>
              <Button
                variant="primary"
                type="submit"
                form="doctype-form"
                loading={upsert.isPending}
              >
                {tc('save')}
              </Button>
            </>
          }
        >
          <form
            id="doctype-form"
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Field
              label={tf('name')}
              required
              {...(touched && !values.name.trim()
                ? { error: tc('required') }
                : taken
                  ? { error: tf('nameTaken') }
                  : {})}
            >
              <Input value={values.name} onChange={(e) => set('name', e.target.value)} />
            </Field>
            <Field label={tf('readPermission')} hint={tf('readPermissionHint')}>
              <Select
                options={[
                  { value: NONE, label: tf('readNone') },
                  ...(permissions.data ?? []).map((p) => ({ value: p.key, label: p.description })),
                ]}
                value={values.readPermission}
                onValueChange={(v) => set('readPermission', v)}
              />
            </Field>
            <Switch
              label={tf('expires')}
              checked={values.expires}
              onCheckedChange={(v) => set('expires', v)}
            />
            {values.expires && (
              <Field
                label={tf('reminders')}
                hint={tf('remindersHint')}
                {...(touched && badDays ? { error: tf('badDays') } : {})}
              >
                <Input
                  value={values.reminders}
                  inputMode="numeric"
                  onChange={(e) => set('reminders', e.target.value)}
                />
              </Field>
            )}
            <Field
              label={tf('retention')}
              hint={tf('retentionHint')}
              {...(touched && badRetention ? { error: tf('badDays') } : {})}
            >
              <Input
                value={values.retention}
                inputMode="numeric"
                onChange={(e) => set('retention', e.target.value)}
              />
            </Field>
            <Switch
              label={tf('sensitive')}
              description={tf('sensitiveHint')}
              checked={values.sensitive}
              onCheckedChange={(v) => set('sensitive', v)}
            />
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-callout font-medium">{tf('mediaTypes')}</legend>
              {MEDIA.map((media) => (
                <Checkbox
                  key={media}
                  label={tm(media)}
                  checked={values.media.includes(media)}
                  onCheckedChange={(checked) =>
                    set(
                      'media',
                      checked === true
                        ? [...values.media, media]
                        : values.media.filter((m) => m !== media),
                    )
                  }
                />
              ))}
            </fieldset>
            <Field
              label={tf('maxSize')}
              hint={tf('sizeHint')}
              {...(touched && badSize ? { error: tf('sizeHint') } : {})}
            >
              <Input
                value={values.maxMb}
                inputMode="numeric"
                onChange={(e) => set('maxMb', e.target.value)}
              />
            </Field>
            {row && (
              <Switch
                label={tf('offered')}
                checked={values.active}
                onCheckedChange={(v) => set('active', v)}
              />
            )}
            {row && (
              <div>
                <Button variant="destructive" onClick={() => setRemoving(true)}>
                  {tf('remove')}
                </Button>
              </div>
            )}
            {failure && <Banner tone="negative" title={failure} />}
          </form>
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={tf('removeTitle')}
        description={tf('removeBody')}
        confirmLabel={tf('removeConfirm')}
        destructive
        onConfirm={sendRemove}
      />
    </>
  );
}
