'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DatePicker,
  DescriptionList,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Eye, Pencil, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { useFormState, IFSC } from './form';
import { useErrorText, type BankOverview, type IdentifiersOverview } from './hooks';
import { RevealDialog } from './reveal-dialog';

type Kind = 'aadhaar' | 'pan' | 'uan' | 'esic';
const KINDS: Kind[] = ['pan', 'aadhaar', 'uan', 'esic'];
type IdentifierView = NonNullable<IdentifiersOverview['kinds'][Kind]['current']>;
type BankView = NonNullable<BankOverview['current']>;

const groupAadhaar = (value: string) => value.replace(/(\d{4})(?=\d)/g, '$1 ');

/** Per-kind rules checked while typing; the server repeats them (Aadhaar's checksum is checked there). */
const shape: Record<Kind, RegExp> = {
  aadhaar: /^[2-9]\d{11}$/,
  pan: /^[A-Z]{5}\d{4}[A-Z]$/,
  uan: /^\d{12}$/,
  esic: /^\d{10}$/,
};
const normalise = (kind: Kind, value: string) =>
  kind === 'pan' ? value.replace(/\s/g, '').toUpperCase() : value.replace(/[\s-]/g, '');

const statusTone = {
  pending: 'warning',
  active: 'positive',
  superseded: 'neutral',
  rejected: 'negative',
  withdrawn: 'neutral',
} as const;

/** Identifiers and bank: masked values, a reveal that asks for a reason, pending changes, history. */
export function IdentifiersTab({
  personId,
  personName,
  showIdentifiers,
  showBank,
}: {
  personId: string;
  personName: string;
  /** The viewer may read identifiers (people.identifier.read). */
  showIdentifiers: boolean;
  /** The viewer may read the bank account (people.bank.read). */
  showBank: boolean;
}) {
  const t = useTranslations('people.identifiers');
  const errorText = useErrorText();
  const identifiers = trpc.people.identifiers.list.useQuery(
    { personId },
    { retry: false, enabled: showIdentifiers },
  );
  const bank = trpc.people.bank.list.useQuery({ personId }, { retry: false, enabled: showBank });
  if (identifiers.isLoading || bank.isLoading) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {(identifiers.isError || bank.isError) && (
        <LoadError
          query={{
            // Only what failed is asked for again.
            refetch: () =>
              Promise.all([
                identifiers.isError ? identifiers.refetch() : null,
                bank.isError ? bank.refetch() : null,
              ]),
          }}
          title={t('loadFailed')}
        >
          {errorText(identifiers.error ?? bank.error)}
        </LoadError>
      )}
      <p className="text-callout text-text-2">{t('intro')}</p>
      {identifiers.data &&
        KINDS.map((kind) => (
          <IdentifierCard
            key={kind}
            kind={kind}
            personId={personId}
            personName={personName}
            overview={identifiers.data}
          />
        ))}
      {bank.data && <BankCard personId={personId} personName={personName} overview={bank.data} />}
    </div>
  );
}

function IdentifierCard({
  kind,
  personId,
  personName,
  overview,
}: {
  kind: Kind;
  personId: string;
  personName: string;
  overview: IdentifiersOverview;
}) {
  const t = useTranslations('people.identifiers');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const data = overview.kinds[kind];
  const [revealing, setRevealing] = useState<IdentifierView | null>(null);
  const [editing, setEditing] = useState(false);
  const reveal = trpc.people.identifiers.reveal.useMutation();
  const label = t(`kinds.${kind}`);
  return (
    <Card>
      <CardHeader
        title={label}
        subtitle={t(`hints.${kind}`)}
        action={
          overview.canManage ? (
            <Button
              size="sm"
              leading={data.current ? <Pencil /> : <Plus />}
              onClick={() => setEditing(true)}
              disabled={data.pending !== null}
            >
              {data.current ? t('change') : t('add')}
              <span className="sr-only"> {label}</span>
            </Button>
          ) : undefined
        }
      />
      {data.current ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="num text-title-2" data-testid={`masked-${kind}`}>
              {data.current.masked}
            </p>
            <p className="text-callout text-text-2">
              {t('inForce', { date: formatDate(data.current.effectiveFrom) })}
            </p>
          </div>
          {overview.canReveal[kind] && (
            <Button size="sm" leading={<Eye />} onClick={() => setRevealing(data.current)}>
              {t('reveal')}
              <span className="sr-only"> {label}</span>
            </Button>
          )}
        </div>
      ) : (
        <p className="text-body text-text-2">{t('notOnFile')}</p>
      )}
      {kind === 'aadhaar' && !overview.aadhaarConsent && (
        <p className="mt-3 text-callout text-text-2">{t('noConsent')}</p>
      )}
      {data.pending && (
        <div className="mt-4 flex flex-col gap-3">
          <Banner tone="warning" title={t('pendingTitle')}>
            {t('pendingBody', {
              masked: data.pending.masked,
              date: formatDate(data.pending.effectiveFrom),
            })}
          </Banner>
          {data.pending.approvalRequestId && (
            <ApprovalPanel
              requestId={data.pending.approvalRequestId}
              onDecided={() => void utils.people.invalidate()}
            />
          )}
        </div>
      )}
      {data.history.length > 0 && <History rows={data.history} />}
      <RevealDialog
        open={revealing !== null}
        onOpenChange={(open) => !open && setRevealing(null)}
        label={label}
        subject={personName}
        {...(kind === 'aadhaar' ? { format: groupAadhaar } : {})}
        errorText={errorText}
        reveal={async (reason) => {
          const result = await reveal.mutateAsync({
            personId,
            identifierId: revealing!.id,
            reason,
          });
          void utils.people.profile.activity.invalidate({ personId });
          return result.value;
        }}
      />
      <IdentifierSheet
        open={editing}
        onOpenChange={setEditing}
        kind={kind}
        personId={personId}
        consentGiven={overview.aadhaarConsent}
      />
    </Card>
  );
}

function History({
  rows,
}: {
  rows: {
    id: string;
    masked: string;
    status: keyof typeof statusTone;
    effectiveFrom: string;
    effectiveTo: string | null;
  }[];
}) {
  const t = useTranslations('people.identifiers');
  return (
    <details className="mt-4 text-callout">
      <summary className="cursor-pointer rounded-control py-1 font-medium text-text-2 outline-none focus-visible:ring-3 focus-visible:ring-accent-soft">
        {t('history', { count: rows.length })}
      </summary>
      <ul className="mt-2 flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="num">{row.masked}</span>
            <span className="flex items-center gap-2 text-text-2">
              <span className="num">
                {formatDate(row.effectiveFrom)}
                {row.effectiveTo ? ` → ${formatDate(row.effectiveTo)}` : ''}
              </span>
              <Badge tone={statusTone[row.status]}>{t(`status.${row.status}`)}</Badge>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function IdentifierSheet({
  open,
  onOpenChange,
  kind,
  personId,
  consentGiven,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: Kind;
  personId: string;
  consentGiven: boolean;
}) {
  const today = useOrgToday();
  const t = useTranslations('people.identifiers');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const propose = trpc.people.identifiers.propose.useMutation();
  const consentMutation = trpc.people.documents.recordConsent.useMutation();
  const [failure, setFailure] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const form = useFormState(
    { value: '', effectiveFrom: today },
    {
      value: (v) => {
        const text = normalise(kind, v);
        if (text === '') return 'required';
        return shape[kind].test(text) ? undefined : `bad.${kind}`;
      },
    },
  );
  const needsConsent = kind === 'aadhaar' && !consentGiven;
  const submit = async () => {
    setFailure(null);
    if (!form.attempt() || (needsConsent && !consent)) return;
    try {
      if (needsConsent) {
        await consentMutation.mutateAsync({
          personId,
          typeKey: 'identity_proof',
          text: t('consentText'),
        });
      }
      await propose.mutateAsync({
        personId,
        kind,
        value: normalise(kind, form.values.value),
        effectiveFrom: form.values.effectiveFrom,
      });
      toast({ title: t('proposed'), description: t('proposedBody'), tone: 'positive' });
      form.reset({ value: '', effectiveFrom: today });
      setConsent(false);
      onOpenChange(false);
      void utils.people.invalidate();
    } catch (error) {
      setFailure(errorText(error));
    }
  };
  const valueError = form.error('value');
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('sheetTitle', { label: t(`kinds.${kind}`) })}
        description={t('approvalNote')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={propose.isPending || consentMutation.isPending}
              onClick={() => void submit()}
            >
              {t('sendForApproval')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {failure && <Banner tone="negative" title={failure} />}
          <Field
            label={t(`kinds.${kind}`)}
            required
            hint={t(`format.${kind}`)}
            error={valueError ? t(`errors.${valueError}` as never) : undefined}
          >
            <Input
              value={form.values.value}
              autoComplete="off"
              inputMode={kind === 'pan' ? 'text' : 'numeric'}
              spellCheck={false}
              onChange={(event) => form.set('value', event.target.value)}
            />
          </Field>
          <Field label={t('effectiveFrom')} required>
            <DatePicker
              clearable={false}
              value={form.values.effectiveFrom}
              onValueChange={(v) => form.set('effectiveFrom', v ?? today)}
            />
          </Field>
          {needsConsent && (
            <div className="flex flex-col gap-2 rounded-card border border-border bg-surface-2 p-4">
              <p className="text-callout font-medium">{t('consentTitle')}</p>
              <p className="text-callout text-text-2">{t('consentText')}</p>
              <Checkbox
                checked={consent}
                onCheckedChange={(v) => setConsent(v === true)}
                label={t('consentAccept')}
              />
            </div>
          )}
        </form>
      </SheetContent>
    </Sheet>
  );
}

function BankCard({
  personId,
  personName,
  overview,
}: {
  personId: string;
  personName: string;
  overview: BankOverview;
}) {
  const t = useTranslations('people.bank');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [revealing, setRevealing] = useState<BankView | null>(null);
  const [editing, setEditing] = useState(false);
  const reveal = trpc.people.bank.reveal.useMutation();
  return (
    <Card>
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          overview.canManage ? (
            <Button
              size="sm"
              leading={overview.current ? <Pencil /> : <Plus />}
              onClick={() => setEditing(true)}
              disabled={overview.pending !== null}
            >
              {overview.current ? t('change') : t('add')}
            </Button>
          ) : undefined
        }
      />
      {overview.current ? (
        <div className="flex flex-col gap-4">
          <DescriptionList
            columns={2}
            items={[
              { label: t('holder'), value: overview.current.accountHolderName },
              { label: t('bankName'), value: overview.current.bankName },
              { label: t('ifsc'), value: <span className="num">{overview.current.ifsc}</span> },
              {
                label: t('accountType'),
                value: t(`types.${overview.current.accountType}` as never),
              },
              {
                label: t('account'),
                value: (
                  <span className="flex items-center gap-3">
                    <span className="num" data-testid="masked-bank">
                      {overview.current.masked}
                    </span>
                    {overview.canReveal && (
                      <Button
                        size="sm"
                        leading={<Eye />}
                        onClick={() => setRevealing(overview.current)}
                      >
                        {t('reveal')}
                      </Button>
                    )}
                  </span>
                ),
              },
              {
                label: t('effectiveFrom'),
                value: <span className="num">{formatDate(overview.current.effectiveFrom)}</span>,
              },
            ]}
          />
        </div>
      ) : (
        <p className="text-body text-text-2">{t('notOnFile')}</p>
      )}
      {overview.pending && (
        <div className="mt-4 flex flex-col gap-3">
          <Banner tone="warning" title={t('pendingTitle')}>
            {t('pendingBody', {
              bank: overview.pending.bankName,
              masked: overview.pending.masked,
              date: formatDate(overview.pending.effectiveFrom),
            })}
          </Banner>
          {overview.pending.approvalRequestId && (
            <ApprovalPanel
              requestId={overview.pending.approvalRequestId}
              onDecided={() => void utils.people.invalidate()}
            />
          )}
        </div>
      )}
      {overview.history.length > 0 && (
        <details className="mt-4 text-callout">
          <summary className="cursor-pointer rounded-control py-1 font-medium text-text-2 outline-none focus-visible:ring-3 focus-visible:ring-accent-soft">
            {t('history', { count: overview.history.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {overview.history.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {row.bankName} · <span className="num">{row.masked}</span>
                </span>
                <span className="flex items-center gap-2 text-text-2">
                  <span className="num">
                    {formatDate(row.effectiveFrom)}
                    {row.effectiveTo ? ` → ${formatDate(row.effectiveTo)}` : ''}
                  </span>
                  <Badge tone={statusTone[row.status]}>{t(`status.${row.status}` as never)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <RevealDialog
        open={revealing !== null}
        onOpenChange={(open) => !open && setRevealing(null)}
        label={t('account')}
        subject={personName}
        errorText={errorText}
        reveal={async (reason) => {
          const result = await reveal.mutateAsync({ personId, accountId: revealing!.id, reason });
          void utils.people.profile.activity.invalidate({ personId });
          return result.value;
        }}
      />
      <BankSheet
        open={editing}
        onOpenChange={setEditing}
        personId={personId}
        defaultHolder={personName}
      />
    </Card>
  );
}

function BankSheet({
  open,
  onOpenChange,
  personId,
  defaultHolder,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  personId: string;
  defaultHolder: string;
}) {
  const today = useOrgToday();
  const t = useTranslations('people.bank');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const propose = trpc.people.bank.propose.useMutation();
  const [failure, setFailure] = useState<string | null>(null);
  const initial = {
    accountHolderName: defaultHolder,
    bankName: '',
    branch: '',
    ifsc: '',
    accountType: 'savings',
    accountNumber: '',
    confirmNumber: '',
    effectiveFrom: today,
  };
  const form = useFormState(initial, {
    accountHolderName: (v) => (v.trim() ? undefined : 'required'),
    bankName: (v) => (v.trim() ? undefined : 'required'),
    ifsc: (v) => (IFSC.test(v.trim().toUpperCase()) ? undefined : 'badIfsc'),
    accountNumber: (v) =>
      /^[0-9A-Za-z]{6,20}$/.test(v.replace(/[\s-]/g, '')) ? undefined : 'badAccount',
    confirmNumber: (v, all) =>
      v.replace(/[\s-]/g, '') === all.accountNumber.replace(/[\s-]/g, '') ? undefined : 'mismatch',
  });
  const submit = async () => {
    setFailure(null);
    if (!form.attempt()) return;
    try {
      await propose.mutateAsync({
        personId,
        values: {
          accountHolderName: form.values.accountHolderName,
          bankName: form.values.bankName,
          branch: form.values.branch,
          ifsc: form.values.ifsc,
          accountType: form.values.accountType,
          accountNumber: form.values.accountNumber,
          effectiveFrom: form.values.effectiveFrom,
        },
      });
      toast({ title: t('proposed'), description: t('proposedBody'), tone: 'positive' });
      form.reset(initial);
      onOpenChange(false);
      void utils.people.invalidate();
    } catch (error) {
      setFailure(errorText(error));
    }
  };
  const err = (key: keyof typeof initial) => {
    const message = form.error(key);
    return message ? t(`errors.${message}` as never) : undefined;
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('sheetTitle')}
        description={t('approvalNote')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button variant="primary" loading={propose.isPending} onClick={() => void submit()}>
              {t('sendForApproval')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('holder')} required error={err('accountHolderName')}>
            <Input
              value={form.values.accountHolderName}
              onChange={(e) => form.set('accountHolderName', e.target.value)}
            />
          </Field>
          <Field label={t('bankName')} required error={err('bankName')}>
            <Input
              value={form.values.bankName}
              onChange={(e) => form.set('bankName', e.target.value)}
            />
          </Field>
          <Field label={t('branch')} optionalLabel={t('optional')}>
            <Input
              value={form.values.branch}
              onChange={(e) => form.set('branch', e.target.value)}
            />
          </Field>
          <Field label={t('ifsc')} required hint={t('ifscHint')} error={err('ifsc')}>
            <Input
              value={form.values.ifsc}
              autoComplete="off"
              onChange={(e) => form.set('ifsc', e.target.value.toUpperCase())}
            />
          </Field>
          <Field label={t('accountType')} required>
            <Select
              value={form.values.accountType}
              onValueChange={(v) => form.set('accountType', v)}
              options={[
                { value: 'savings', label: t('types.savings') },
                { value: 'current', label: t('types.current') },
              ]}
            />
          </Field>
          <Field label={t('accountNumber')} required error={err('accountNumber')}>
            <Input
              value={form.values.accountNumber}
              autoComplete="off"
              inputMode="numeric"
              onChange={(e) => form.set('accountNumber', e.target.value)}
            />
          </Field>
          <Field label={t('confirmNumber')} required error={err('confirmNumber')}>
            <Input
              value={form.values.confirmNumber}
              autoComplete="off"
              inputMode="numeric"
              onChange={(e) => form.set('confirmNumber', e.target.value)}
            />
          </Field>
          <Field label={t('effectiveFrom')} required>
            <DatePicker
              clearable={false}
              value={form.values.effectiveFrom}
              onValueChange={(v) => form.set('effectiveFrom', v ?? today)}
            />
          </Field>
        </form>
      </SheetContent>
    </Sheet>
  );
}
