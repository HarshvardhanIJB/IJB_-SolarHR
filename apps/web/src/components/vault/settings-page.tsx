'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { CHECK_SOURCE_KINDS, EMPLOYMENT_TYPES } from '@solarhr/module-vault/client';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { useCan, type RouterOutputs } from '../org/hooks';
import { useNs } from '../records/shared';
import { useVaultFail, VaultLinks } from './shared';

type Methods = { typed: boolean; drawn: boolean; paper: boolean };
type PaperForm = RouterOutputs['vault']['policy']['get']['paperForms'][number];

/** The choices a company usually wants, each one click. */
const PRESETS: { key: string; methods: Methods }[] = [
  { key: 'all', methods: { typed: true, drawn: true, paper: true } },
  // A person's own hand, on screen or on paper: a typed name is not accepted.
  { key: 'ownHand', methods: { typed: false, drawn: true, paper: true } },
  { key: 'screenOnly', methods: { typed: false, drawn: true, paper: false } },
];

export function VaultSettingsPage() {
  const t = useNs('vault.settings');
  const { can } = useCan();
  return (
    <Page width="reading">
      <PageHeader title={t('title')} tabs={<VaultLinks can={can} inHeader />} />
      <div className="flex flex-col gap-6">
        <Policy />
        <Checklist mayEdit={can('vault.checklist.manage')} />
      </div>
    </Page>
  );
}

/** What switching paper off stops, said wherever the switch is set or approved. */
function PaperWarning({ forms }: { forms: PaperForm[] }) {
  const t = useNs('vault.policy');
  return (
    <div className="text-callout text-text-2" data-testid="paper-warning">
      <p>{t('noPaper')}</p>
      {forms.length > 0 && (
        <>
          <p className="mt-1">{t('affected')}</p>
          <ul className="list-disc pl-5">
            {forms.map((form) => (
              <li key={form.code}>
                {[
                  `${form.code} ${form.title}`,
                  form.paperOnly ? t('paperOnly') : null,
                  form.exitReturn ? t('exitReturn') : null,
                ]
                  .filter(Boolean)
                  .join(', ')}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Policy() {
  const t = useNs('vault.policy');
  const fail = useVaultFail();
  const utils = trpc.useUtils();
  const view = trpc.vault.policy.get.useQuery(undefined, { retry: false });
  const [draft, setDraft] = useState<Methods | null>(null);
  const [reason, setReason] = useState('');
  const propose = trpc.vault.policy.propose.useMutation({
    onSuccess: () => {
      setDraft(null);
      setReason('');
      toast({ title: t('proposed'), tone: 'positive' });
      void utils.vault.policy.invalidate();
    },
    onError: fail,
  });
  if (!view.data) {
    // Only a first load that failed stands in for the card; a failed refresh keeps it.
    if (view.isLoadingError) return <LoadError query={view} />;
    return <Skeleton className="h-48 w-full" rounded="card" />;
  }
  const { current, pending, mayPropose, paperForms } = view.data;
  const shown = draft ?? current;
  const same = (a: Methods, b: Methods) =>
    a.typed === b.typed && a.drawn === b.drawn && a.paper === b.paper;
  const words = (methods: Methods) =>
    (['typed', 'drawn', 'paper'] as const)
      .filter((method) => methods[method])
      .map((method) => t(method))
      .join(', ');
  return (
    <Card as="section" data-testid="signature-policy">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      {view.isError && <LoadError query={view} />}
      <p className="mb-3 text-body">{t('current', { methods: words(current) })}</p>
      {pending && (
        <Banner tone="info" title={t('waiting', { methods: words(pending) })} className="mb-3">
          {t('waitingBy', { name: pending.proposedBy, reason: pending.reason })}
        </Banner>
      )}
      {pending && !pending.paper && (
        <div className="mb-3">
          <PaperWarning forms={paperForms} />
        </div>
      )}
      {pending?.approvalRequestId && (
        <div className="mb-3">
          <ApprovalPanel
            requestId={pending.approvalRequestId}
            onDecided={() => void utils.vault.invalidate()}
            allowSendBack={false}
          />
        </div>
      )}
      {mayPropose && !pending && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((preset) => (
              <Button
                key={preset.key}
                size="sm"
                aria-pressed={same(shown, preset.methods)}
                onClick={() => setDraft(preset.methods)}
                data-testid={`preset-${preset.key}`}
              >
                {t(`preset_${preset.key}`)}
              </Button>
            ))}
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="sr-only">{t('title')}</legend>
            {(['typed', 'drawn', 'paper'] as const).map((method) => (
              <Checkbox
                key={method}
                checked={shown[method]}
                onCheckedChange={(value) => setDraft({ ...shown, [method]: value === true })}
                label={t(method)}
              />
            ))}
          </fieldset>
          <PaperWarning forms={paperForms} />
          {!shown.typed && !shown.drawn && (
            <p className="text-callout text-negative" role="alert">
              {t('needOnline')}
            </p>
          )}
          <Field label={t('reason')} required>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </Field>
          <Button
            variant="primary"
            loading={propose.isPending}
            disabled={
              same(shown, current) || (!shown.typed && !shown.drawn) || reason.trim().length < 5
            }
            onClick={() => propose.mutate({ ...shown, reason: reason.trim() })}
            data-testid="propose-policy"
          >
            {t('propose')}
          </Button>
        </div>
      )}
    </Card>
  );
}

function Checklist({ mayEdit }: { mayEdit: boolean }) {
  const t = useNs('vault.checklist');
  const te = useNs('vault.employment');
  const fail = useVaultFail();
  const utils = trpc.useUtils();
  const list = trpc.vault.checklist.list.useQuery(undefined, { retry: false });
  const sources = trpc.vault.checklist.sources.useQuery(undefined, {
    retry: false,
    enabled: mayEdit,
  });
  const [kind, setKind] = useState<(typeof EMPLOYMENT_TYPES)[number]>('permanent');
  const [source, setSource] = useState('');
  const [label, setLabel] = useState('');
  const [signature, setSignature] = useState(false);
  const [verification, setVerification] = useState(false);
  const chosen = sources.data?.find((one) => `${one.kind}:${one.key}` === source);
  const refresh = () => {
    void utils.vault.checklist.invalidate();
    void utils.vault.overview.invalidate();
  };
  const save = trpc.vault.checklist.save.useMutation({
    onSuccess: () => {
      setSource('');
      setLabel('');
      refresh();
    },
    onError: fail,
  });
  const remove = trpc.vault.checklist.remove.useMutation({ onSuccess: refresh, onError: fail });
  const lines = (list.data ?? []).filter((line) => line.employmentType === kind);
  const checked = chosen && chosen.kind !== CHECK_SOURCE_KINDS[0];
  return (
    <Card as="section" data-testid="checklist-settings">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      <Field label={t('kind')} className="mb-4">
        <Select
          value={kind}
          onValueChange={(value) => setKind(value as typeof kind)}
          options={EMPLOYMENT_TYPES.map((value) => ({ value, label: te(value) }))}
        />
      </Field>
      {list.isError && <LoadError query={list} />}
      {list.data && lines.length === 0 && (
        <p className="mb-3 text-callout text-text-2">{t('empty')}</p>
      )}
      <ul className="mb-4 divide-y divide-border">
        {lines.map((line) => (
          <li key={line.id} className="flex items-center justify-between gap-3 py-2">
            <span className="text-body">
              {line.label}
              <span className="block text-callout text-text-2">
                {[
                  line.needsSignature ? t('signature') : null,
                  line.needsVerification ? t('verification') : null,
                ]
                  .filter(Boolean)
                  .join(', ')}
              </span>
            </span>
            {mayEdit && (
              <Button
                size="sm"
                aria-label={t('removeNamed', { label: line.label })}
                onClick={() => remove.mutate({ id: line.id })}
              >
                {t('remove')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {mayEdit && (
        <div className="flex flex-col gap-3">
          <Field label={t('source')}>
            <Select
              value={source}
              onValueChange={(value) => {
                setSource(value);
                setLabel(
                  sources.data?.find((one) => `${one.kind}:${one.key}` === value)?.label ?? '',
                );
              }}
              placeholder={t('choose')}
              options={(sources.data ?? []).map((one) => ({
                value: `${one.kind}:${one.key}`,
                label: one.label,
                meta: t(one.kind),
              }))}
            />
          </Field>
          <Field label={t('name')}>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} />
          </Field>
          <Checkbox
            checked={signature}
            onCheckedChange={(value) => setSignature(value === true)}
            label={t('signature')}
          />
          {checked && (
            <Checkbox
              checked={verification}
              onCheckedChange={(value) => setVerification(value === true)}
              label={t('verification')}
            />
          )}
          <Button
            loading={save.isPending}
            disabled={!chosen || label.trim().length < 2}
            onClick={() =>
              save.mutate({
                employmentType: kind,
                sourceKind: chosen!.kind,
                sourceKey: chosen!.key,
                label: label.trim(),
                needsSignature: signature,
                needsVerification: !!checked && verification,
              })
            }
            data-testid="add-line"
          >
            {t('add')}
          </Button>
        </div>
      )}
    </Card>
  );
}
