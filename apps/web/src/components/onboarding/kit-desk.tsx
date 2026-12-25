'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DatePicker,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  formatDate,
  toast,
} from '@solarhr/ui';
import { useCallback, useState } from 'react';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { ONBOARDING_PATHS, useCan, useOnboardingError, useT } from './hooks';
import {
  KitStatusBadge,
  MissingList,
  PagePreview,
  PendingFile,
  QuestionFields,
  ScanUpload,
  SlotRow,
  useAnswers,
  useWhilePreparing,
  type KitForm,
  type KitView,
} from './kit-shared';

/*
 * HR's view of one joiner's kit: the index with which forms apply and where each stands, what is
 * missing and from whom, HR's own questions and signature, the checklist with its remarks and due
 * dates, witnesses, scans, the verification tick and printing. Identity numbers are never here.
 */

export function DeskKitPage({ caseId }: { caseId: string }) {
  const t = useT('kit.desk');
  const query = trpc.joiningKit.desk.get.useQuery({ caseId }, { retry: false });
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  const view = query.data;
  return (
    <Page>
      <PageHeader
        title={view?.configured ? t('titleFor', { name: view.joinerName }) : t('title')}
        {...(view?.configured
          ? { subtitle: t('joining', { date: formatDate(view.joiningDate) }) }
          : {})}
        back={{ href: ONBOARDING_PATHS.case(caseId), label: t('back') }}
      />
      {query.isLoadingError ? (
        <LoadError query={query} />
      ) : !view ? (
        <Skeleton className="h-96 w-full" rounded="card" />
      ) : !view.configured ? (
        <Card>
          <EmptyState illustration="inbox" title={t('noneTitle')} description={t('noneBody')} />
        </Card>
      ) : (
        <Kit caseId={caseId} view={view} />
      )}
    </Page>
  );
}

function useRefresh(caseId: string) {
  const utils = trpc.useUtils();
  return useCallback(() => void utils.joiningKit.desk.get.invalidate({ caseId }), [utils, caseId]);
}

function Kit({ caseId, view }: { caseId: string; view: KitView }) {
  const t = useT('kit.desk');
  const refresh = useRefresh(caseId);
  const [selected, setSelected] = useState<string | null>(view.forms[0]?.code ?? null);
  useWhilePreparing(
    view.forms.flatMap((f) => f.slots.filter((s) => s.party === 'hr')),
    refresh,
  );
  const form = view.forms.find((f) => f.code === selected) ?? null;
  return (
    <div className="flex flex-col gap-6" data-testid="kit-desk">
      {view.overruns.length > 0 && (
        <div data-testid="kit-overruns">
          <Banner tone="warning" title={t('overrunTitle')}>
            <ul className="list-disc pl-5">
              {view.overruns.map((o) => (
                <li key={o.code}>
                  {t(o.code ? 'overrun' : 'overrunCover', {
                    code: o.code,
                    pages: o.pages,
                    stated: o.stated,
                  })}
                </li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      <Card className="flex flex-col gap-3">
        <CardHeader title={t('indexTitle')} subtitle={t('progress', view.progress)} />
        <div className="overflow-x-auto">
          <table className="w-full text-left text-callout" data-testid="kit-index">
            <thead>
              <tr className="text-caption text-text-2">
                <th className="py-2 pr-4 font-medium">{t('code')}</th>
                <th className="py-2 pr-4 font-medium">{t('form')}</th>
                <th className="py-2 pr-4 font-medium">{t('applicability')}</th>
                <th className="py-2 pr-4 font-medium">{t('status')}</th>
                <th className="py-2 font-medium">{t('missingCount')}</th>
              </tr>
            </thead>
            <tbody>
              {view.forms.map((f) => (
                <tr
                  key={f.code}
                  className={`border-t border-border ${f.code === selected ? 'bg-accent-soft' : ''}`}
                  data-testid={`index-${f.code}`}
                >
                  <td className="py-2 pr-4 whitespace-nowrap">{f.code}</td>
                  <td className="py-2 pr-4">
                    <button
                      type="button"
                      className="text-left font-medium text-accent-ink underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-accent-soft"
                      onClick={() => setSelected(f.code)}
                      aria-pressed={f.code === selected}
                    >
                      {f.title}
                    </button>
                  </td>
                  <td className="py-2 pr-4">{f.applicability}</td>
                  <td className="py-2 pr-4">
                    <KitStatusBadge status={f.status} />
                  </td>
                  <td className="py-2">{f.applies === 'not' ? '' : f.missing.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="grid gap-6 lg:grid-cols-[1fr_1.2fr]">
        <div className="flex flex-col gap-6">
          <HrQuestions caseId={caseId} view={view} />
          <PrintCard caseId={caseId} code={null} />
        </div>
        <div className="flex flex-col gap-4">
          {form && form.applies !== 'not' && (
            <FormPanel key={form.code} caseId={caseId} form={form} />
          )}
          {form && form.applies === 'not' && (
            <Banner tone="info" title={t('notApplicableTitle')}>
              {t('notApplicableBody', { rule: form.applicability })}
            </Banner>
          )}
        </div>
      </div>
    </div>
  );
}

function HrQuestions({ caseId, view }: { caseId: string; view: KitView }) {
  const t = useT('kit.desk');
  const answers = useAnswers(view.questions);
  const errorText = useOnboardingError();
  const refresh = useRefresh(caseId);
  const { can } = useCan();
  const save = trpc.joiningKit.desk.save.useMutation();
  if (view.questions.length === 0) return null;
  return (
    <Card className="flex flex-col gap-5" data-testid="kit-hr-questions">
      <CardHeader title={t('hrTitle')} subtitle={t('hrBody')} />
      <fieldset
        disabled={!can('onboarding.case.manage')}
        className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0"
      >
        <QuestionFields questions={view.questions} answers={answers} />
      </fieldset>
      <Button
        variant="primary"
        className="self-end"
        loading={save.isPending}
        disabled={!answers.dirty}
        data-testid="kit-hr-save"
        onClick={() =>
          void save
            .mutateAsync({ caseId, values: answers.changes })
            .then(() => {
              answers.clear();
              refresh();
              toast({ title: t('saved'), tone: 'positive' });
            })
            .catch((error: unknown) => toast({ title: errorText(error), tone: 'negative' }))
        }
      >
        {t('save')}
      </Button>
    </Card>
  );
}

function PrintCard({ caseId, code }: { caseId: string; code: string | null }) {
  const t = useT('kit.desk');
  const errorText = useOnboardingError();
  const { can } = useCan();
  const [renderId, setRenderId] = useState<string | null>(null);
  const print = trpc.joiningKit.desk.print.useMutation();
  const file = trpc.joiningKit.desk.file.useMutation();
  const { mutateAsync } = file;
  const ask = useCallback(
    () => mutateAsync({ caseId, renderId: renderId! }),
    [mutateAsync, caseId, renderId],
  );
  if (!can('onboarding.document.read')) return null;
  return (
    <div className="flex flex-col gap-2">
      {renderId ? (
        <PendingFile ask={ask} label={t('download')} />
      ) : (
        <Button
          variant="secondary"
          loading={print.isPending}
          data-testid={`desk-print-${code ?? 'all'}`}
          onClick={() =>
            void print
              .mutateAsync({ caseId, code })
              .then((r) => setRenderId(r.renderId))
              .catch((error: unknown) => toast({ title: errorText(error), tone: 'negative' }))
          }
        >
          {code === null ? t('printAll') : t('printForm')}
        </Button>
      )}
      <p className="text-caption text-text-2">{t('printNote')}</p>
    </div>
  );
}

function FormPanel({ caseId, form }: { caseId: string; form: KitForm }) {
  const t = useT('kit.desk');
  const errorText = useOnboardingError();
  const refresh = useRefresh(caseId);
  const { can } = useCan();
  const [html, setHtml] = useState<string | null>(null);
  const preview = trpc.joiningKit.desk.preview.useMutation();
  const prepare = trpc.joiningKit.desk.prepare.useMutation();
  const sign = trpc.joiningKit.parts.sign.useMutation();
  const partFile = trpc.joiningKit.parts.file.useMutation();
  const signed = trpc.joiningKit.desk.signedForm.useMutation();
  const verify = trpc.joiningKit.desk.verify.useMutation();
  const requestScan = trpc.joiningKit.desk.requestScan.useMutation();
  const completeScan = trpc.joiningKit.desk.completeScan.useMutation();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const manage = can('onboarding.case.manage');
  const joinerSigned = form.slots.some(
    (s) => s.party === 'joiner' && (s.state === 'signed' || s.state === 'paper'),
  );
  return (
    <Card className="flex flex-col gap-4" data-testid={`desk-form-${form.code}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-caption text-text-2">
            {form.code}
            {form.revision ? ` · ${t('revision', { revision: form.revision })}` : ''}
          </p>
          <h2 className="text-title-3">{form.title}</h2>
          <p className="text-caption text-text-2">
            {t('fingerprint', { fingerprint: form.fingerprint })}
          </p>
        </div>
        <KitStatusBadge status={form.status} />
      </div>
      <MissingList missing={form.missing} />
      {form.checklist.length > 0 && <Checklist caseId={caseId} form={form} />}
      {form.slots.map((slot) => (
        <div key={slot.id} className="flex flex-col gap-2">
          <SlotRow
            slot={slot}
            canSign={slot.party === 'hr' && manage}
            prepare={async () => {
              await prepare.mutateAsync({ caseId, code: form.code, slot: slot.id });
              refresh();
            }}
            sign={async (renderId, signature) => {
              await sign.mutateAsync({ caseId, renderId, signature });
              toast({ title: t('signedToast'), tone: 'positive' });
              refresh();
            }}
            openPage={async (renderId) => {
              const result = await partFile.mutateAsync({ caseId, renderId });
              return result.state === 'ready' ? result.url : null;
            }}
          />
          {slot.returnLine && manage && slot.how !== 'online' && slot.state !== 'signed' && (
            <ScanUpload
              line={slot.title}
              request={(f) => requestScan.mutateAsync({ caseId, code: form.code, file: f })}
              complete={async (intentId) => {
                await completeScan.mutateAsync({
                  caseId,
                  code: form.code,
                  intentId,
                  slot: slot.id,
                });
                refresh();
              }}
            />
          )}
          {slot.party === 'witness' && manage && (
            <Witness caseId={caseId} code={form.code} slot={slot.id} chosen={form.witnesses} />
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          loading={preview.isPending}
          onClick={() =>
            void preview
              .mutateAsync({ caseId, code: form.code })
              .then((r) => setHtml(r.html))
              .catch(fail)
          }
          data-testid={`desk-preview-${form.code}`}
        >
          {t('preview')}
        </Button>
        {joinerSigned && form.copyClosed && (
          <p className="w-full text-callout text-text-2" data-testid={`closed-${form.code}`}>
            {t('copyClosed')}
          </p>
        )}
        {joinerSigned && !form.copyClosed && can('onboarding.document.read') && (
          <Button
            variant="secondary"
            onClick={() =>
              void signed
                .mutateAsync({ caseId, code: form.code })
                .then((r) => {
                  if (r.state === 'ready') window.open(r.url, '_blank', 'noopener');
                })
                .catch(fail)
            }
          >
            {t('openSigned')}
          </Button>
        )}
        {can('onboarding.item.verify') && (form.status === 'complete' || form.verified) && (
          <Button
            variant={form.verified ? 'secondary' : 'primary'}
            loading={verify.isPending}
            data-testid={`verify-${form.code}`}
            onClick={() =>
              void verify
                .mutateAsync({ caseId, code: form.code, on: !form.verified, seen: form.seal })
                .then(refresh)
                .catch(fail)
            }
          >
            {form.verified ? t('unverify') : t('verify')}
          </Button>
        )}
      </div>
      {html && <PagePreview html={html} title={form.title} />}
      <PrintCard caseId={caseId} code={form.code} />
      {manage && !form.verified && (
        <ScanUpload
          request={(f) => requestScan.mutateAsync({ caseId, code: form.code, file: f })}
          complete={async (intentId) => {
            await completeScan.mutateAsync({ caseId, code: form.code, intentId });
            refresh();
          }}
        />
      )}
    </Card>
  );
}

function Witness({
  caseId,
  code,
  slot,
  chosen,
}: {
  caseId: string;
  code: string;
  slot: string;
  chosen: Record<string, string>;
}) {
  const t = useT('kit.desk');
  const errorText = useOnboardingError();
  const refresh = useRefresh(caseId);
  const people = trpc.joiningKit.desk.witnessChoices.useQuery();
  const set = trpc.joiningKit.desk.witness.useMutation();
  return (
    <Field label={t('witness')} hint={t('witnessHint')}>
      <Select
        options={[
          { value: 'none', label: t('noWitness') },
          ...(people.data ?? []).map((p) => ({ value: p.userId, label: p.name })),
        ]}
        value={chosen[slot] ?? 'none'}
        onValueChange={(v) =>
          void set
            .mutateAsync({ caseId, code, slot, userId: v === 'none' ? null : v })
            .then(refresh)
            .catch((error: unknown) => toast({ title: errorText(error), tone: 'negative' }))
        }
      />
    </Field>
  );
}

function Checklist({ caseId, form }: { caseId: string; form: KitForm }) {
  const t = useT('kit.checklist');
  return (
    <ol className="flex flex-col gap-3" data-testid="kit-checklist">
      {form.checklist.map((row) => (
        <li key={row.key} className="rounded-card border border-border p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="text-callout font-medium">{row.description}</p>
            <span className="text-caption text-text-2">{row.requirement}</span>
          </div>
          {row.applies ? (
            <ChecklistRowEditor caseId={caseId} code={form.code} row={row} />
          ) : (
            <Badge tone="neutral">{t('notApplicable')}</Badge>
          )}
        </li>
      ))}
    </ol>
  );
}

function ChecklistRowEditor({
  caseId,
  code,
  row,
}: {
  caseId: string;
  code: string;
  row: KitForm['checklist'][number];
}) {
  const t = useT('kit.checklist');
  const errorText = useOnboardingError();
  const refresh = useRefresh(caseId);
  const today = useOrgToday();
  const { can } = useCan();
  const [remarks, setRemarks] = useState('');
  const [due, setDue] = useState<string | null>(null);
  const save = trpc.joiningKit.desk.checklist.useMutation();
  const send = (extra: { submitted?: boolean; verified?: boolean }) =>
    void save
      .mutateAsync({ caseId, code, row: row.key, remarks: remarks.trim() || null, due, ...extra })
      .then(refresh)
      .catch((error: unknown) => toast({ title: errorText(error), tone: 'negative' }));
  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Badge tone={row.submitted ? 'positive' : 'warning'}>
          {row.submitted ? t('submitted') : t('notSubmitted')}
        </Badge>
        <Badge tone={row.verified ? 'positive' : 'neutral'}>
          {row.verified ? t('verified') : t('notVerified')}
        </Badge>
      </div>
      {row.remarks && <p className="text-caption text-text-2">{row.remarks}</p>}
      {row.manual && can('onboarding.item.verify') && (
        <div className="flex flex-wrap gap-4">
          <Checkbox
            checked={row.submitted}
            onCheckedChange={(v) => send({ submitted: v === true })}
            label={t('tickSubmitted')}
          />
          <Checkbox
            checked={row.verified}
            onCheckedChange={(v) => send({ verified: v === true })}
            label={t('tickVerified')}
          />
        </div>
      )}
      {can('onboarding.case.manage') && (
        <div className="grid items-end gap-2 sm:grid-cols-[1fr_auto_auto]">
          <Field label={t('remarks')}>
            <Input value={remarks} onChange={(e) => setRemarks(e.target.value)} />
          </Field>
          <Field label={t('due')}>
            <DatePicker value={due} onValueChange={setDue} {...(today ? { today } : {})} />
          </Field>
          <Button
            variant="secondary"
            size="sm"
            disabled={remarks.trim() === '' && due === null}
            loading={save.isPending}
            onClick={() => send({})}
          >
            {t('save')}
          </Button>
        </div>
      )}
    </div>
  );
}
