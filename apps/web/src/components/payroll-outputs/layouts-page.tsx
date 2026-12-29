'use client';

import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { BANK_FORMATS } from '@solarhr/module-payroll-outputs/client';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { PayrollSectionNav } from '../payroll-run/section-nav';
import { LoadError } from '../load-error';
import { useErrorText, useOutputsAccess, type LayoutRow } from './hooks';
import { SettingsLinks } from './settings-links';

/** Bank file layouts: data, not code. A new bank is a new layout; a change is a new version and never touches files already made. */
export function LayoutsPage() {
  const t = useTranslations('payrollOutputs.layouts');
  const errorText = useErrorText();
  const access = useOutputsAccess();
  const list = trpc.payrollOutputs.layouts.list.useQuery(undefined, { retry: false });
  const [editing, setEditing] = useState<LayoutRow | 'new' | null>(null);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.layouts ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setEditing('new')}
              data-testid="add-layout"
            >
              {t('add')}
            </Button>
          ) : undefined
        }
        tabs={<PayrollSectionNav inHeader />}
      />
      <SettingsLinks />
      {list.isLoading && <Skeleton className="h-48" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      <ul
        className="divide-y divide-border rounded-card border border-border bg-surface empty:hidden"
        data-testid="layouts"
      >
        {(list.data ?? []).map((l) => (
          <li key={l.id} className="px-4 py-3" data-testid="layout-row">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-headline">{l.name}</p>
                <p className="text-callout text-text-2">
                  {t(`kind.${l.kind}`)} · {t('version', { n: l.version })} ·{' '}
                  {t('columns', { count: l.definition.detail.length })}
                  {l.definition.response ? ` · ${t('hasResponse')}` : ''}
                </p>
              </div>
              <Badge tone={l.active ? 'positive' : 'neutral'}>
                {l.active ? t('active') : t('inactive')}
              </Badge>
              {access.layouts && (
                <Button size="sm" onClick={() => setEditing(l)}>
                  {t('edit')}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {editing && (
        <LayoutDialog
          layout={editing === 'new' ? null : editing}
          all={list.data ?? []}
          onClose={() => setEditing(null)}
        />
      )}
    </Page>
  );
}

function LayoutDialog({
  layout,
  all,
  onClose,
}: {
  layout: LayoutRow | null;
  all: LayoutRow[];
  onClose: () => void;
}) {
  const t = useTranslations('payrollOutputs.layouts.dialog');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [name, setName] = useState(layout?.name ?? '');
  const [key, setKey] = useState(layout?.key ?? '');
  const [active, setActive] = useState(layout?.active ?? true);
  // A new layout starts from a format of the registry or from a layout the company already has.
  const starts = [
    ...BANK_FORMATS.map((f) => ({ value: f.key, label: f.name, definition: f.definition })),
    ...all.map((l) => ({ value: l.id, label: l.name, definition: l.definition })),
  ];
  const [from, setFrom] = useState(all[0]?.id ?? starts[0]!.value);
  const start = layout?.definition ?? starts.find((l) => l.value === from)?.definition ?? null;
  const [text, setText] = useState(layout ? JSON.stringify(layout.definition, null, 2) : '');
  const [parseError, setParseError] = useState(false);
  const save = trpc.payrollOutputs.layouts.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.payrollOutputs.layouts.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const submit = () => {
    let definition: unknown;
    try {
      definition = JSON.parse(text);
    } catch {
      setParseError(true);
      return;
    }
    setParseError(false);
    save.mutate({
      ...(layout ? { id: layout.id } : {}),
      key: layout?.key ?? key,
      name,
      definition,
      active,
    });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={layout ? t('editTitle') : t('addTitle')}
        description={t('text')}
        size="lg"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={
                name.trim().length < 2 ||
                (!layout && !/^[a-z][a-z0-9_]{1,40}$/.test(key)) ||
                text.trim() === ''
              }
              loading={save.isPending}
              onClick={submit}
              data-testid="layout-save"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('name')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </Field>
          {!layout && (
            <Field label={t('key')} hint={t('keyHint')}>
              <Input
                value={key}
                onChange={(e) => setKey(e.target.value)}
                maxLength={40}
                spellCheck={false}
                autoComplete="off"
              />
            </Field>
          )}
          {!layout && (
            <Field label={t('startFrom')}>
              <Select
                aria-label={t('startFrom')}
                value={from}
                onValueChange={(v) => {
                  setFrom(v);
                  const def = starts.find((l) => l.value === v)?.definition;
                  if (def) setText(JSON.stringify(def, null, 2));
                }}
                options={starts.map(({ value, label }) => ({ value, label }))}
              />
            </Field>
          )}
          {!layout && text === '' && start && (
            <Button onClick={() => setText(JSON.stringify(start, null, 2))}>
              {t('useTemplate')}
            </Button>
          )}
          <Field label={t('definition')} hint={t('definitionHint')}>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={14}
              className="font-mono text-caption"
              spellCheck={false}
              data-testid="layout-json"
            />
          </Field>
          {parseError && <Banner tone="negative" title={t('notJson')} />}
          <Checkbox
            checked={active}
            onCheckedChange={(v) => setActive(v === true)}
            label={t('activeLabel')}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
