'use client';

import {
  Banner,
  Button,
  Card,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  MoneyInput,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { BookOpen, Plus, SlidersHorizontal } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, useFail, useMoney, usePettyAccess, type FloatView } from './hooks';
import { StatusBadge } from './parts';

/** Every float the person may see: the one they hold, or all of them for accounts. */
export function FloatsPage() {
  const t = useTranslations('pettyCash.floats');
  const access = usePettyAccess();
  const errorText = useErrorText();
  const list = trpc.pettyCash.floats.list.useQuery(undefined, { retry: false });
  const [opening, setOpening] = useState(false);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            {access.manage && (
              <Button variant="primary" leading={<Plus />} onClick={() => setOpening(true)}>
                {t('open')}
              </Button>
            )}
            <Button asChild leading={<BookOpen />}>
              <Link href="/staff/petty-cash/register">{t('register')}</Link>
            </Button>
            {access.settings && (
              <Button asChild leading={<SlidersHorizontal />}>
                <Link href="/staff/petty-cash/settings">{t('limits')}</Link>
              </Button>
            )}
          </>
        }
      />
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data?.handovers.map((h) => (
        <Banner
          key={h.changeId}
          tone="warning"
          title={t('handoverTitle')}
          className="mb-4"
          action={
            <Button asChild>
              <Link href={`/staff/petty-cash/changes/${h.changeId}`}>{t('handoverOpen')}</Link>
            </Button>
          }
        >
          {t('handoverText', { float: `${h.floatCode} · ${h.floatName}` })}
        </Banner>
      ))}
      {list.isLoading ? (
        <Skeleton className="h-48" rounded="card" />
      ) : list.data && list.data.floats.length === 0 ? (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <ul aria-label={t('title')} className="grid gap-3 md:grid-cols-2">
          {list.data?.floats.map((float) => (
            <FloatCard key={float.id} float={float} />
          ))}
        </ul>
      )}
      {access.manage && <OpenFloatDialog open={opening} onOpenChange={setOpening} />}
    </Page>
  );
}

function FloatCard({ float }: { float: FloatView }) {
  const money = useMoney();
  const c = useTranslations('pettyCash.common');
  return (
    <li data-testid="float-card" data-code={float.code}>
      <Card padding="md">
        <Link
          href={`/staff/petty-cash/${float.id}`}
          className="flex items-start justify-between gap-3 focus-visible:outline-2"
        >
          <span className="flex min-w-0 flex-col">
            <span className="text-headline">{float.name}</span>
            <span className="text-caption text-text-2">
              {float.code} · {float.entity} · {float.location}
            </span>
            <span className="text-caption text-text-2">
              {c('custodian')}: {float.custodian}
            </span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1">
            <span className="num text-headline" data-testid="float-balance">
              {money(float.balancePaise)}
            </span>
            <StatusBadge status={float.status} prefix="float_" />
          </span>
        </Link>
      </Card>
    </li>
  );
}

function OpenFloatDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('pettyCash.floats');
  const c = useTranslations('pettyCash.common');
  const fail = useFail();
  const utils = trpc.useUtils();
  const options = trpc.pettyCash.floats.options.useQuery(undefined, { enabled: open });
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [entity, setEntity] = useState('');
  const [location, setLocation] = useState('');
  const [custodian, setCustodian] = useState('');
  const [limit, setLimit] = useState<bigint | null>(null);
  const [opening, setOpening] = useState<bigint | null>(null);
  const propose = trpc.pettyCash.floats.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      onOpenChange(false);
      void utils.pettyCash.floats.list.invalidate();
    },
    onError: fail,
  });
  const ready =
    code && name && entity && location && custodian && limit !== null && opening !== null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('formTitle')}
        description={t('formText')}
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              {c('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!ready}
              loading={propose.isPending}
              onClick={() =>
                propose.mutate({
                  code,
                  name,
                  legalEntityId: entity,
                  locationId: location,
                  custodianPersonId: custodian,
                  limitPaise: String(limit),
                  openingPaise: String(opening),
                })
              }
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('code')} hint={t('codeHint')} required>
            <Input value={code} maxLength={12} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <Field label={t('name')} required>
            <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={c('entity')} required>
            <Select
              aria-label={c('entity')}
              value={entity}
              onValueChange={(v) => {
                setEntity(v);
                setLocation('');
              }}
              options={(options.data?.entities ?? []).map((e) => ({
                value: e.id,
                label: `${e.code} · ${e.name}`,
              }))}
            />
          </Field>
          <Field label={c('location')} required>
            <Select
              aria-label={c('location')}
              value={location}
              onValueChange={setLocation}
              options={(options.data?.locations ?? [])
                .filter((l) => l.legalEntityId === entity)
                .map((l) => ({ value: l.id, label: l.name }))}
            />
          </Field>
          <Field label={c('custodian')} required>
            <Select
              aria-label={c('custodian')}
              value={custodian}
              onValueChange={setCustodian}
              options={(options.data?.custodians ?? []).map((p) => ({
                value: p.id,
                label: p.name,
              }))}
            />
          </Field>
          <Field label={c('limit')} required>
            <MoneyInput value={limit} onValueChange={setLimit} />
          </Field>
          <Field label={t('opening')} required>
            <MoneyInput value={opening} onValueChange={setOpening} />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
