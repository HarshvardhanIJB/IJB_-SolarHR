'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  TabPanel,
  Tabs,
  toast,
} from '@solarhr/ui';
import { ExternalLink, Pencil, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useDay, useErrorText, useExpenseAccess } from './hooks';
import type { DimensionRow } from './hooks';
import { ReaderSettings } from './reader-settings';

const CREDIT_KEYS = [
  'credit:salary',
  'credit:bank_transfer',
  'credit:upi',
  'credit:cheque',
  'credit:cash',
];
/** Ledgers that are neither a category nor a way of paying: what a trip posts to (WP-42). */
const TRIP_KEYS = ['STAFF_ADVANCE', 'DAILY_ALLOWANCE'];

/**
 * Settings of expenses: categories, projects and cost centres (data with effective dates), the
 * ledger each category and way of paying posts to in the Tally file, and a way to the policy in the
 * rules studio (limits by grade, windows, thresholds live there, with its own review and dates).
 */
export function SettingsPage() {
  const t = useTranslations('expenses.settings');
  const access = useExpenseAccess();
  const errorText = useErrorText();
  const tr = useTranslations('expenses.reader');
  const tab = useSearchParams().get('tab');
  const overview = trpc.expenses.settings.overview.useQuery(undefined, { retry: false });
  const today = overview.data?.today ?? '';
  return (
    <Page width="full">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        back={{ href: '/staff/expenses', label: t('back') }}
      />
      {overview.isError && (
        <div className="mb-6">
          <LoadError query={overview} title={errorText(overview.error)} />
        </div>
      )}
      <Tabs
        aria-label={t('title')}
        defaultValue={tab === 'photos' ? 'photos' : 'lists'}
        items={[
          { value: 'lists', label: t('lists') },
          { value: 'ledgers', label: t('ledgers') },
          { value: 'policy', label: t('policy') },
          { value: 'photos', label: tr('tab') },
        ]}
      >
        <TabPanel value="lists">
          <div className="flex flex-col gap-8">
            {(['category', 'project', 'cost_centre'] as const).map((kind) => (
              <section
                key={kind}
                aria-labelledby={`settings-${kind}`}
                className="flex flex-col gap-3"
              >
                <h2 id={`settings-${kind}`} className="text-title-3">
                  {t(`list_${kind}` as never)}
                </h2>
                <DimensionTable kind={kind} today={today} canManage={access.manage} />
              </section>
            ))}
          </div>
        </TabPanel>
        <TabPanel value="ledgers">
          <LedgerTable today={today} canManage={access.manage} />
        </TabPanel>
        <TabPanel value="policy">
          <Card padding="md" data-testid="policy-card">
            <h2 className="text-headline">{t('policyTitle')}</h2>
            <p className="mt-1 text-callout text-text-2">{t('policyText')}</p>
            <div className="mt-4">
              {access.rules ? (
                <Button asChild leading={<ExternalLink />}>
                  <Link
                    href={`/staff/settings/rules/${overview.data?.policyPack ?? 'expense_policy'}`}
                  >
                    {t('openPolicy')}
                  </Link>
                </Button>
              ) : (
                <Banner tone="info" title={t('noRulesRight')} />
              )}
            </div>
          </Card>
        </TabPanel>
        <TabPanel value="photos">
          <ReaderSettings />
        </TabPanel>
      </Tabs>
    </Page>
  );
}

function DimensionTable({
  kind,
  today,
  canManage,
}: {
  kind: 'category' | 'project' | 'cost_centre';
  today: string;
  canManage: boolean;
}) {
  const t = useTranslations('expenses.settings');
  const day = useDay();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const list = trpc.expenses.settings.dimensions.list.useQuery(
    { kind, ...(today ? { on: today } : {}) },
    { retry: false },
  );
  const [editing, setEditing] = useState<DimensionRow | 'new' | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const save = trpc.expenses.settings.dimensions.save.useMutation({
    onSuccess: () => {
      setEditing(null);
      toast({ title: t('saved'), tone: 'positive' });
      void utils.expenses.settings.dimensions.list.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const open = (row: DimensionRow | 'new') => {
    setEditing(row);
    if (row === 'new') {
      setCode('');
      setName('');
      setFrom(today);
      setTo(null);
    } else {
      setCode(row.code);
      setName(row.name);
      setFrom(row.effectiveFrom);
      setTo(row.effectiveTo);
    }
  };
  return (
    <div className="flex flex-col gap-3" data-testid={`dimension-${kind}`}>
      {canManage && (
        <div>
          <Button leading={<Plus />} onClick={() => open('new')} data-testid="add-dimension">
            {t(`add_${kind}` as never)}
          </Button>
        </div>
      )}
      {list.isLoading && <Skeleton className="h-32" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {list.data && list.data.length > 0 && (
        <Card padding="none" className="min-w-0">
          <div
            className="relative overflow-x-auto"
            role="region"
            aria-label={t('title')}
            tabIndex={0}
          >
            <table className="w-full min-w-[640px] text-callout">
              <thead>
                <tr className="text-left text-text-2">
                  <th scope="col" className="px-4 py-3 font-normal">
                    {t('code')}
                  </th>
                  <th scope="col" className="px-4 py-3 font-normal">
                    {t('name')}
                  </th>
                  <th scope="col" className="px-4 py-3 font-normal">
                    {t('effectiveFrom')}
                  </th>
                  <th scope="col" className="px-4 py-3 font-normal">
                    {t('effectiveTo')}
                  </th>
                  <th scope="col" className="px-4 py-3 font-normal">
                    {t('state')}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    <span className="sr-only">{t('actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((row) => (
                  <tr
                    key={row.id}
                    className="border-t border-border"
                    data-testid="dimension-row"
                    data-code={row.code}
                  >
                    <td className="px-4 py-2.5" data-code>
                      {row.code}
                    </td>
                    <td className="px-4 py-2.5">{row.name}</td>
                    <td className="px-4 py-2.5">{day(row.effectiveFrom)}</td>
                    <td className="px-4 py-2.5">{row.effectiveTo ? day(row.effectiveTo) : '—'}</td>
                    <td className="px-4 py-2.5">
                      <Badge tone={row.active ? 'positive' : 'neutral'} icon={false}>
                        {row.active ? t('inForce') : t('notInForce')}
                      </Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {canManage && (
                        <Button
                          size="sm"
                          variant="ghost"
                          leading={<Pencil />}
                          onClick={() => open(row)}
                          aria-label={t('edit', { name: row.name })}
                        >
                          {t('editShort')}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent
          title={editing === 'new' ? t(`add_${kind}` as never) : t('editTitle')}
          footer={
            <>
              <Button variant="ghost" onClick={() => setEditing(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                loading={save.isPending}
                disabled={
                  name.trim().length < 2 || !from || (editing === 'new' && code.trim().length < 2)
                }
                onClick={() =>
                  from &&
                  save.mutate({
                    ...(editing && editing !== 'new' ? { id: editing.id } : {}),
                    kind,
                    code,
                    name,
                    effectiveFrom: from,
                    effectiveTo: to,
                  })
                }
                data-testid="save-dimension"
              >
                {t('save')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <Field label={t('code')} hint={t('codeHint')}>
              <Input
                value={code}
                disabled={editing !== 'new'}
                maxLength={32}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                data-testid="dimension-code"
              />
            </Field>
            <Field label={t('name')} required>
              <Input
                value={name}
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
                data-testid="dimension-name"
              />
            </Field>
            <Field label={t('effectiveFrom')} required>
              <DatePicker
                aria-label={t('effectiveFrom')}
                value={from}
                today={today}
                onValueChange={setFrom}
              />
            </Field>
            <Field label={t('effectiveTo')} optionalLabel={t('optional')}>
              <DatePicker
                aria-label={t('effectiveTo')}
                value={to}
                today={today}
                onValueChange={setTo}
              />
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function LedgerTable({ today, canManage }: { today: string; canManage: boolean }) {
  const t = useTranslations('expenses.settings');
  const day = useDay();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const list = trpc.expenses.settings.mappings.list.useQuery(undefined, { retry: false });
  const categories = trpc.expenses.settings.dimensions.list.useQuery(
    { kind: 'category' },
    { retry: false },
  );
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [ledger, setLedger] = useState('');
  const [from, setFrom] = useState<string | null>(null);
  const save = trpc.expenses.settings.mappings.save.useMutation({
    onSuccess: () => {
      setOpen(false);
      toast({ title: t('saved'), tone: 'positive' });
      void utils.expenses.settings.mappings.list.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const keyLabel = (k: string) =>
    k.startsWith('credit:')
      ? t(`credit_${k.slice(7)}` as never)
      : TRIP_KEYS.includes(k)
        ? t(`trip_${k}` as never)
        : (categories.data?.find((c) => c.code === k)?.name ?? k);
  const current = (list.data ?? []).filter((m) => m.effectiveTo === null || m.effectiveTo >= today);
  return (
    <div className="flex flex-col gap-3" data-testid="ledger-table">
      <p className="text-callout text-text-2">{t('ledgersText')}</p>
      {canManage && (
        <div>
          <Button
            leading={<Plus />}
            onClick={() => {
              setOpen(true);
              setKey('');
              setLedger('');
              setFrom(today);
            }}
            data-testid="add-mapping"
          >
            {t('addMapping')}
          </Button>
        </div>
      )}
      {list.isLoading && <Skeleton className="h-32" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && (
        <Card padding="none" className="min-w-0">
          <div
            className="relative overflow-x-auto"
            role="region"
            aria-label={t('ledgers')}
            tabIndex={0}
          >
            <table className="w-full min-w-[560px] text-callout">
              <thead>
                <tr className="text-left text-text-2">
                  <th scope="col" className="px-4 py-3 font-normal">
                    {t('mappingFor')}
                  </th>
                  <th scope="col" className="px-4 py-3 font-normal">
                    {t('ledger')}
                  </th>
                  <th scope="col" className="px-4 py-3 font-normal">
                    {t('effectiveFrom')}
                  </th>
                  <th scope="col" className="px-4 py-3 font-normal">
                    {t('effectiveTo')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {(list.data ?? []).map((m) => (
                  <tr
                    key={m.id}
                    className="border-t border-border"
                    data-testid="mapping-row"
                    data-key={m.mappingKey}
                  >
                    <td className="px-4 py-2.5">{keyLabel(m.mappingKey)}</td>
                    <td className="px-4 py-2.5">{m.ledger}</td>
                    <td className="px-4 py-2.5">{day(m.effectiveFrom)}</td>
                    <td className="px-4 py-2.5">{m.effectiveTo ? day(m.effectiveTo) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {current.length === 0 && (
            <p className="p-4 text-callout text-text-2">{t('noMappings')}</p>
          )}
        </Card>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={t('addMapping')}
          description={t('mappingHint')}
          footer={
            <>
              <Button variant="ghost" onClick={() => setOpen(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                loading={save.isPending}
                disabled={!key || ledger.trim().length < 2 || !from}
                onClick={() =>
                  from && save.mutate({ mappingKey: key, ledger, effectiveFrom: from })
                }
                data-testid="save-mapping"
              >
                {t('save')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <Field label={t('mappingFor')} required>
              <Select
                aria-label={t('mappingFor')}
                placeholder={t('chooseKey')}
                options={[
                  ...(categories.data ?? []).map((c) => ({ value: c.code, label: c.name })),
                  ...[...CREDIT_KEYS, ...TRIP_KEYS].map((k) => ({ value: k, label: keyLabel(k) })),
                ]}
                {...(key ? { value: key } : {})}
                onValueChange={setKey}
              />
            </Field>
            <Field label={t('ledger')} required>
              <Input
                value={ledger}
                maxLength={120}
                onChange={(e) => setLedger(e.target.value)}
                data-testid="mapping-ledger"
              />
            </Field>
            <Field label={t('effectiveFrom')} required>
              <DatePicker
                aria-label={t('effectiveFrom')}
                value={from}
                today={today}
                onValueChange={setFrom}
              />
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
