'use client';

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  SectionHeader,
  Select,
  Skeleton,
  Switch,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText, useRunAccess, type AdjustmentType } from './hooks';
import { SettingsLinks } from '../payroll-outputs/settings-links';
import { LoadError } from '../load-error';
import { PayrollSectionNav } from './section-nav';

/** The catalogue of one-off earnings and deductions, and the way into the payroll policy (a rule pack). */
export function SettingsPage() {
  const t = useTranslations('payrollRun.settings');
  const access = useRunAccess();
  const errorText = useErrorText();
  const types = trpc.payrollRun.adjustments.types.useQuery(undefined, {
    retry: false,
    enabled: access.adjustmentRead,
  });
  const [editing, setEditing] = useState<{ type: AdjustmentType | null } | null>(null);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<PayrollSectionNav inHeader />}
      />
      <SettingsLinks />
      <div className="flex flex-col gap-8">
        <section data-testid="catalogue">
          <SectionHeader
            title={t('catalogue.title')}
            description={t('catalogue.text')}
            action={
              access.catalogue ? (
                <Button
                  leading={<Plus />}
                  size="sm"
                  onClick={() => setEditing({ type: null })}
                  data-testid="add-type"
                >
                  {t('catalogue.add')}
                </Button>
              ) : undefined
            }
          />
          {types.isLoading && <Skeleton className="h-32" rounded="card" />}
          {types.isError && <LoadError query={types} title={errorText(types.error)} />}
          {types.data && types.data.length === 0 && (
            <EmptyState illustration="documents" title={t('catalogue.title')} />
          )}
          {types.data && types.data.length > 0 && (
            <ul className="divide-y divide-border rounded-card border border-border bg-surface">
              {types.data.map((type) => (
                <TypeRow
                  key={type.id}
                  type={type}
                  canManage={access.catalogue}
                  onEdit={() => setEditing({ type })}
                />
              ))}
            </ul>
          )}
        </section>
        <section data-testid="policy">
          <SectionHeader title={t('policy.title')} description={t('policy.text')} />
          {access.rules && (
            <Button asChild>
              <Link href="/staff/settings/rules/payroll_policy">{t('policy.open')}</Link>
            </Button>
          )}
        </section>
      </div>
      {editing && <TypeDialog type={editing.type} onClose={() => setEditing(null)} />}
    </Page>
  );
}

function TypeRow({
  type,
  canManage,
  onEdit,
}: {
  type: AdjustmentType;
  canManage: boolean;
  onEdit: () => void;
}) {
  const t = useTranslations('payrollRun.settings.catalogue');
  return (
    <li
      className="flex flex-wrap items-center gap-3 px-4 py-2"
      data-testid="type"
      data-key={type.key}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium">{type.label}</span>
        <span className="block text-callout text-text-2">
          {t(`kind_${type.kind}` as never)}
          {type.kind === 'earning'
            ? ` · ${t('taxable')}: ${type.taxable ? t('yes') : t('no')}`
            : ''}
        </span>
      </span>
      {!type.active && <Badge tone="neutral">{t('inactive')}</Badge>}
      {canManage && (
        <Button size="sm" variant="ghost" onClick={onEdit}>
          {t('edit')}
        </Button>
      )}
    </li>
  );
}

function TypeDialog({ type, onClose }: { type: AdjustmentType | null; onClose: () => void }) {
  const t = useTranslations('payrollRun.settings.catalogue');
  const tc = useTranslations('payrollRun.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [key, setKey] = useState(type?.key ?? '');
  const [label, setLabel] = useState(type?.label ?? '');
  const [kind, setKind] = useState<'earning' | 'deduction' | 'recovery'>(
    (type?.kind as 'earning') ?? 'earning',
  );
  const [category, setCategory] = useState(type?.category ?? 'other_allowances');
  const [taxable, setTaxable] = useState(type?.taxable ?? true);
  const [recoveryType, setRecoveryType] = useState(type?.recoveryType ?? 'other');
  const [active, setActive] = useState(type?.active ?? true);
  const save = trpc.payrollRun.adjustments.saveType.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.payrollRun.adjustments.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('dialogTitle')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={key.trim().length < 2 || label.trim().length < 2}
              onClick={() =>
                save.mutate({
                  key: key.trim(),
                  label: label.trim(),
                  kind,
                  ...(kind === 'earning' ? { category, taxable } : { recoveryType }),
                  active,
                })
              }
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('name')}>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} />
          </Field>
          <Field label={t('key')} hint={t('keyHint')}>
            <Input
              value={key}
              onChange={(e) => setKey(e.target.value)}
              disabled={!!type}
              maxLength={40}
            />
          </Field>
          <Field label={t('kind')}>
            <Select
              value={kind}
              onValueChange={(v) => setKind(v as typeof kind)}
              disabled={!!type}
              options={(['earning', 'deduction', 'recovery'] as const).map((k) => ({
                value: k,
                label: t(`kind_${k}` as never),
              }))}
              aria-label={t('kind')}
            />
          </Field>
          {kind === 'earning' ? (
            <>
              <Field label={t('category')} hint={t('categoryHint')}>
                <Input value={category} onChange={(e) => setCategory(e.target.value)} />
              </Field>
              <Switch checked={taxable} onCheckedChange={setTaxable} label={t('taxable')} />
            </>
          ) : (
            <Field label={t('recoveryType')} hint={t('recoveryHint')}>
              <Input value={recoveryType} onChange={(e) => setRecoveryType(e.target.value)} />
            </Field>
          )}
          <Switch
            checked={active}
            onCheckedChange={setActive}
            label={active ? t('switchOff') : t('switchOn')}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
