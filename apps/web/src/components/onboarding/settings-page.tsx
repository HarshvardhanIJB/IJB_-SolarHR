'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { FileText, Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { FACTS } from '@solarhr/module-onboarding/client';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { HiringSectionNav } from '../hiring/section-nav';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { BOX, useRowKeys } from './fields';
import { KIT_PATHS } from './kit-shared';
import { ONBOARDING_PATHS, useCan, useOnboardingError, useT, type Configuration } from './hooks';

/*
 * What HR changes without a release: the numbers, the checklist (with its conditions), the wording of the
 * consents, the heads of the tax declaration and who may be covered by insurance. Checklist, tax and
 * insurance changes start on a date; what a case was given before that date stays as it was.
 */

type ChecklistRow = Configuration['checklist']['current'][number];
const OPS = ['eq', 'neq', 'in', 'not_in', 'gte', 'lte'] as const;
const SECTION_OPTIONS = [
  'personal',
  'address',
  'emergency',
  'family',
  'education',
  'experience',
  'references',
  'identity',
  'bank',
  'tax',
];

export function SettingsPage() {
  const t = useT('settings');
  const query = trpc.onboarding.settings.get.useQuery(undefined, { retry: false });
  const { can } = useCan();
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  const config = query.data;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        back={{ href: ONBOARDING_PATHS.queue, label: t('back') }}
        {...(can('onboarding.settings.manage')
          ? {
              actions: (
                <Button asChild variant="secondary" leading={<FileText aria-hidden="true" />}>
                  <Link href={KIT_PATHS.designer} data-testid="company-forms-designer">
                    {t('companyForms')}
                  </Link>
                </Button>
              ),
            }
          : {})}
      />
      <div className="mb-6">
        <HiringSectionNav />
      </div>
      {query.isLoadingError ? (
        <LoadError query={query} />
      ) : !config ? (
        <Skeleton className="h-96 w-full" rounded="card" />
      ) : (
        <div className="flex flex-col gap-8">
          {!can('onboarding.settings.manage') && (
            <Banner tone="info" title={t('readOnlyTitle')}>
              {t('readOnlyBody')}
            </Banner>
          )}
          <NumbersCard config={config} canEdit={can('onboarding.settings.manage')} />
          <ChecklistCard config={config} canEdit={can('onboarding.settings.manage')} />
          <WordingsCard config={config} canEdit={can('onboarding.settings.manage')} />
          <TaxHeadsCard config={config} canEdit={can('onboarding.settings.manage')} />
          <InsuranceCard config={config} canEdit={can('onboarding.settings.manage')} />
        </div>
      )}
    </Page>
  );
}

function useSave() {
  const errorText = useOnboardingError();
  const utils = trpc.useUtils();
  return {
    done: (message: string) => {
      toast({ title: message, tone: 'positive' });
      void utils.onboarding.settings.invalidate();
    },
    fail: (error: unknown) => toast({ title: errorText(error), tone: 'negative' }),
  };
}

// ------------------------------------------------------------------------------------ numbers

const STATUTORY_FORMS = [
  'pf_declaration',
  'pf_nomination',
  'gratuity_nomination',
  'esi_declaration',
] as const;

function NumbersCard({ config, canEdit }: { config: Configuration; canEdit: boolean }) {
  const t = useT('settings.numbers');
  const s = config.settings;
  const [toFollow, setToFollow] = useState(String(s.toFollowDays));
  const [due, setDue] = useState(String(s.dueDaysBeforeJoining));
  const [reminders, setReminders] = useState(s.reminderDays.join(', '));
  const [fy, setFy] = useState(String(s.fyStartMonth));
  const [minor, setMinor] = useState(String(s.minorAgeYears));
  const [confirmed, setConfirmed] = useState<string[]>(s.confirmedForms);
  const update = trpc.onboarding.settings.update.useMutation();
  const { done, fail } = useSave();
  return (
    <Card className="flex flex-col gap-4" data-testid="settings-numbers">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('toFollow')} hint={t('toFollowHint')}>
          <Input
            value={toFollow}
            onChange={(e) => setToFollow(e.target.value)}
            inputMode="numeric"
            boxClassName={BOX}
            data-testid="set-to-follow"
            disabled={!canEdit}
          />
        </Field>
        <Field label={t('due')} hint={t('dueHint')}>
          <Input
            value={due}
            onChange={(e) => setDue(e.target.value)}
            inputMode="numeric"
            boxClassName={BOX}
            disabled={!canEdit}
          />
        </Field>
        <Field label={t('reminders')} hint={t('remindersHint')}>
          <Input
            value={reminders}
            onChange={(e) => setReminders(e.target.value)}
            boxClassName={BOX}
            disabled={!canEdit}
          />
        </Field>
        <Field label={t('fy')} hint={t('fyHint')}>
          <Input
            value={fy}
            onChange={(e) => setFy(e.target.value)}
            inputMode="numeric"
            boxClassName={BOX}
            disabled={!canEdit}
          />
        </Field>
        <Field label={t('minor')} hint={t('minorHint')}>
          <Input
            value={minor}
            onChange={(e) => setMinor(e.target.value)}
            inputMode="numeric"
            boxClassName={BOX}
            disabled={!canEdit}
          />
        </Field>
      </div>
      <fieldset className="flex flex-col gap-2" data-testid="settings-confirmed-forms">
        <legend className="text-callout font-medium">{t('confirmed')}</legend>
        <p className="text-caption text-text-2">{t('confirmedHint')}</p>
        {STATUTORY_FORMS.map((kind) => (
          <Checkbox
            key={kind}
            checked={confirmed.includes(kind)}
            disabled={!canEdit}
            onCheckedChange={(v) =>
              setConfirmed((list) =>
                v === true ? [...list, kind] : list.filter((k) => k !== kind),
              )
            }
            label={t(`statutory.${kind}`)}
          />
        ))}
      </fieldset>
      {canEdit && (
        <Button
          variant="primary"
          className="self-end"
          loading={update.isPending}
          onClick={() =>
            update
              .mutateAsync({
                confirmedForms: confirmed as (typeof STATUTORY_FORMS)[number][],
                toFollowDays: Number(toFollow),
                dueDaysBeforeJoining: Number(due),
                reminderDays: reminders
                  .split(/[,\s]+/)
                  .filter(Boolean)
                  .map(Number),
                fyStartMonth: Number(fy),
                minorAgeYears: Number(minor),
              })
              .then((row) => {
                // A new tick waits for a second person: the boxes show what is in force.
                setConfirmed(row.confirmedForms);
                done(t('saved'));
              }, fail)
          }
          data-testid="save-numbers"
        >
          {t('save')}
        </Button>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------- checklist

interface ConditionRow {
  fact: (typeof FACTS)[number];
  op: (typeof OPS)[number];
  value: string;
}

function conditionValue(
  fact: string,
  op: string,
  raw: string,
): string | number | boolean | (string | number)[] {
  const v = raw.trim();
  if (op === 'in' || op === 'not_in')
    return v
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => (fact === 'gradeRank' ? Number(x) : x));
  if (['firstJob', 'joinsMidYear', 'esiApplies'].includes(fact)) return v === 'true';
  if (fact === 'gradeRank') return Number(v);
  return v;
}

function ChecklistCard({ config, canEdit }: { config: Configuration; canEdit: boolean }) {
  const t = useT('settings.checklist');
  const [editing, setEditing] = useState<ChecklistRow | 'new' | null>(null);
  const retire = trpc.onboarding.settings.retireChecklistItem.useMutation();
  const today = useOrgToday();
  const { done, fail } = useSave();
  const list = config.checklist;
  return (
    <Card className="flex flex-col gap-4" data-testid="settings-checklist">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          canEdit ? (
            <Button
              variant="secondary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => setEditing('new')}
              data-testid="add-item"
            >
              {t('add')}
            </Button>
          ) : undefined
        }
      />
      <ul className="flex flex-col divide-y divide-border">
        {list.current.map((row) => (
          <li
            key={row.id}
            className="flex flex-wrap items-center gap-3 py-3"
            data-testid={`checklist-${row.key}`}
          >
            <div className="min-w-0 flex-1">
              <p className="text-body font-medium">{row.label}</p>
              <p className="text-callout text-text-2">
                {row.mandatory ? t('mandatory') : t('optional')}
                {row.originalRequired ? ` · ${t('original')}` : ''}
                {row.toFollowAllowed ? ` · ${t('toFollow')}` : ''}
                {row.conditions.length > 0
                  ? ` · ${t('conditions', { count: row.conditions.length })}`
                  : ` · ${t('everyone')}`}
              </p>
              <p className="text-caption text-text-2">
                {t('since', { date: formatDate(row.effectiveFrom) })}
              </p>
            </div>
            {canEdit && (
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setEditing(row)}
                  data-testid={`edit-${row.key}`}
                >
                  {t('edit')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    void retire
                      .mutateAsync({ key: row.key, effectiveTo: today })
                      .then(() => done(t('retired')), fail)
                  }
                >
                  {t('retire')}
                </Button>
              </div>
            )}
          </li>
        ))}
        {list.upcoming.map((row) => (
          <li key={row.id} className="flex items-center gap-3 py-3 text-callout text-text-2">
            <Badge tone="accent">{t('upcoming', { date: formatDate(row.effectiveFrom) })}</Badge>
            <span>{row.label}</span>
          </li>
        ))}
      </ul>
      <ChecklistDialog editing={editing} onClose={() => setEditing(null)} today={today} />
    </Card>
  );
}

function ChecklistDialog({
  editing,
  onClose,
  today,
}: {
  editing: ChecklistRow | 'new' | null;
  onClose: () => void;
  today: string;
}) {
  const t = useT('settings.checklist');
  const f = useT('settings.facts');
  const row = editing && editing !== 'new' ? editing : null;
  const [form, setForm] = useState<null | {
    key: string;
    label: string;
    hint: string;
    category: string;
    relatesTo: string;
    mandatory: boolean;
    pdf: boolean;
    image: boolean;
    original: boolean;
    toFollow: boolean;
    effectiveFrom: string;
    conditions: ConditionRow[];
    documentTypeKey: string;
  }>(null);
  const [seed, setSeed] = useState<string | null>(null);
  const save = trpc.onboarding.settings.saveChecklistItem.useMutation();
  const { done, fail } = useSave();
  const conditionKeys = useRowKeys(form?.conditions.length ?? 0);
  const marker = editing === null ? null : row ? row.id : 'new';
  if (marker !== seed) {
    setSeed(marker);
    setForm(
      editing === null
        ? null
        : {
            key: row?.key ?? '',
            label: row?.label ?? '',
            hint: row?.hint ?? '',
            category: row?.category ?? 'other',
            relatesTo: row?.relatesTo ?? '',
            mandatory: row?.mandatory ?? true,
            pdf: row ? row.fileKinds.includes('pdf') : true,
            image: row ? row.fileKinds.includes('image') : true,
            original: row?.originalRequired ?? false,
            toFollow: row?.toFollowAllowed ?? false,
            effectiveFrom: today,
            conditions: (row?.conditions ?? []).map((c) => ({
              fact: c.fact,
              op: c.op,
              value: Array.isArray(c.value) ? c.value.join(', ') : String(c.value),
            })),
            documentTypeKey: row?.documentTypeKey ?? 'onboarding_other',
          },
    );
  }
  if (!form) return null;
  const set = (p: Partial<typeof form>) => setForm({ ...form, ...p });
  const kinds = [...(form.pdf ? ['pdf'] : []), ...(form.image ? ['image'] : [])] as (
    'pdf' | 'image'
  )[];
  return (
    <Dialog open={editing !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={row ? t('editTitle') : t('addTitle')}
        description={t('dialogBody')}
        size="lg"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={kinds.length === 0}
              data-testid="save-item"
              onClick={() =>
                void save
                  .mutateAsync({
                    key: form.key,
                    label: form.label,
                    hint: form.hint,
                    category: form.category as 'other',
                    relatesTo: (form.relatesTo || null) as never,
                    mandatory: form.mandatory,
                    documentTypeKey: form.documentTypeKey,
                    fileKinds: kinds,
                    originalRequired: form.original,
                    toFollowAllowed: form.toFollow,
                    conditions: form.conditions.map((c) => ({
                      fact: c.fact,
                      op: c.op,
                      value: conditionValue(c.fact, c.op, c.value),
                    })),
                    sortOrder: 500,
                    effectiveFrom: form.effectiveFrom,
                  })
                  .then(() => {
                    done(t('saved'));
                    onClose();
                  }, fail)
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1">
          <Field label={t('key')} hint={t('keyHint')}>
            <Input
              value={form.key}
              onChange={(e) => set({ key: e.target.value })}
              boxClassName={BOX}
              disabled={!!row}
              data-testid="item-key"
            />
          </Field>
          <Field label={t('label')}>
            <Input
              value={form.label}
              onChange={(e) => set({ label: e.target.value })}
              boxClassName={BOX}
              data-testid="item-label"
            />
          </Field>
          <Field label={t('hint')}>
            <Textarea rows={2} value={form.hint} onChange={(e) => set({ hint: e.target.value })} />
          </Field>
          <Field label={t('relatesTo')} hint={t('relatesToHint')}>
            <Select
              value={form.relatesTo || 'none'}
              onValueChange={(v) => set({ relatesTo: v === 'none' ? '' : v })}
              options={[
                { value: 'none', label: t('none') },
                ...SECTION_OPTIONS.map((s) => ({ value: s, label: s })),
              ]}
              className="h-12"
            />
          </Field>
          <Checkbox
            checked={form.mandatory}
            onCheckedChange={(v) => set({ mandatory: v === true })}
            label={t('mandatoryLabel')}
          />
          <div className="flex gap-6">
            <Checkbox
              checked={form.pdf}
              onCheckedChange={(v) => set({ pdf: v === true })}
              label={t('pdf')}
            />
            <Checkbox
              checked={form.image}
              onCheckedChange={(v) => set({ image: v === true })}
              label={t('image')}
            />
          </div>
          <Checkbox
            checked={form.original}
            onCheckedChange={(v) => set({ original: v === true })}
            label={t('originalLabel')}
          />
          <Checkbox
            checked={form.toFollow}
            onCheckedChange={(v) => set({ toFollow: v === true })}
            label={t('toFollowLabel')}
          />
          <Field label={t('effectiveFrom')} hint={t('effectiveFromHint')}>
            <DatePicker
              value={form.effectiveFrom || null}
              onValueChange={(d) => set({ effectiveFrom: d ?? '' })}
              today={today}
              className={BOX}
            />
          </Field>
          <div className="flex flex-col gap-3">
            <p className="text-headline">{t('applies')}</p>
            <p className="text-callout text-text-2">{t('appliesHint')}</p>
            {form.conditions.map((c, i) => (
              <div
                key={conditionKeys.keys[i] ?? i}
                className="grid gap-2 rounded-card border border-border p-3 sm:grid-cols-[1fr_1fr_1fr_auto]"
              >
                <Select
                  value={c.fact}
                  onValueChange={(v) =>
                    set({
                      conditions: form.conditions.map((x, j) =>
                        j === i ? { ...x, fact: v as never } : x,
                      ),
                    })
                  }
                  options={FACTS.map((x) => ({ value: x, label: f(x) }))}
                  className="h-11"
                  aria-label={t('fact')}
                />
                <Select
                  value={c.op}
                  onValueChange={(v) =>
                    set({
                      conditions: form.conditions.map((x, j) =>
                        j === i ? { ...x, op: v as never } : x,
                      ),
                    })
                  }
                  options={OPS.map((x) => ({ value: x, label: t(`ops.${x}`) }))}
                  className="h-11"
                  aria-label={t('operator')}
                />
                <Input
                  value={c.value}
                  onChange={(e) =>
                    set({
                      conditions: form.conditions.map((x, j) =>
                        j === i ? { ...x, value: e.target.value } : x,
                      ),
                    })
                  }
                  boxClassName="h-11"
                  aria-label={t('value')}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    conditionKeys.drop(i);
                    set({ conditions: form.conditions.filter((_, j) => j !== i) });
                  }}
                >
                  {t('remove')}
                </Button>
              </div>
            ))}
            <Button
              variant="secondary"
              size="sm"
              className="self-start"
              onClick={() =>
                set({
                  conditions: [...form.conditions, { fact: 'firstJob', op: 'eq', value: 'false' }],
                })
              }
            >
              {t('addCondition')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------------ wordings

function WordingsCard({ config, canEdit }: { config: Configuration; canEdit: boolean }) {
  const t = useT('settings.wordings');
  const tk = useT('wordingKind');
  const today = useOrgToday();
  const add = trpc.onboarding.settings.addWording.useMutation();
  const { done, fail } = useSave();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('background_verification');
  const [version, setVersion] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [from, setFrom] = useState(today);
  return (
    <Card className="flex flex-col gap-4" data-testid="settings-wordings">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          canEdit ? (
            <Button
              variant="secondary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => setOpen(true)}
            >
              {t('add')}
            </Button>
          ) : undefined
        }
      />
      <ul className="flex flex-col divide-y divide-border">
        {config.wordings.map((w) => (
          <li key={w.id} className="py-3">
            <p className="text-body font-medium">
              {tk(w.kind)} · {w.title}
            </p>
            <p className="text-callout text-text-2">
              {t('version', { version: w.version })} ·{' '}
              {t('from', { date: formatDate(w.effectiveFrom) })}
              {w.effectiveTo ? ` – ${formatDate(w.effectiveTo)}` : ''}
            </p>
          </li>
        ))}
      </ul>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={t('addTitle')}
          description={t('addBody')}
          footer={
            <>
              <Button onClick={() => setOpen(false)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={add.isPending}
                onClick={() =>
                  void add
                    .mutateAsync({
                      kind: kind as 'data_protection',
                      version,
                      title,
                      body,
                      effectiveFrom: from,
                    })
                    .then(() => {
                      done(t('saved'));
                      setOpen(false);
                    }, fail)
                }
              >
                {t('save')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <Field label={t('kind')}>
              <Select
                value={kind}
                onValueChange={setKind}
                options={['background_verification', 'data_protection', 'aadhaar'].map((k) => ({
                  value: k,
                  label: tk(k),
                }))}
                className="h-12"
              />
            </Field>
            <Field label={t('versionLabel')}>
              <Input
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                boxClassName={BOX}
              />
            </Field>
            <Field label={t('titleLabel')}>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} boxClassName={BOX} />
            </Field>
            <Field label={t('bodyLabel')}>
              <Textarea rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
            </Field>
            <Field label={t('effectiveFrom')}>
              <DatePicker
                value={from || null}
                onValueChange={(d) => setFrom(d ?? '')}
                today={today}
                className={BOX}
              />
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// --------------------------------------------------------------------------------- tax heads

function TaxHeadsCard({ config, canEdit }: { config: Configuration; canEdit: boolean }) {
  const t = useT('settings.taxHeads');
  const today = useOrgToday();
  const save = trpc.onboarding.settings.saveTaxHead.useMutation();
  const { done, fail } = useSave();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const [hint, setHint] = useState('');
  const [old, setOld] = useState(true);
  const [fresh, setFresh] = useState(false);
  return (
    <Card className="flex flex-col gap-4" data-testid="settings-tax-heads">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          canEdit ? (
            <Button
              variant="secondary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => setOpen(true)}
            >
              {t('add')}
            </Button>
          ) : undefined
        }
      />
      <ul className="flex flex-col divide-y divide-border">
        {config.taxHeads.map((h) => (
          <li key={h.id} className="py-3">
            <p className="text-body font-medium">{h.label}</p>
            <p className="text-callout text-text-2">
              {t('regimes', { list: h.regimes.join(', ') })}
            </p>
          </li>
        ))}
      </ul>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={t('addTitle')}
          footer={
            <>
              <Button onClick={() => setOpen(false)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={save.isPending}
                onClick={() =>
                  void save
                    .mutateAsync({
                      key,
                      label,
                      hint,
                      regimes: [...(old ? ['old'] : []), ...(fresh ? ['new'] : [])],
                      sortOrder: 500,
                      effectiveFrom: today,
                    })
                    .then(() => {
                      done(t('saved'));
                      setOpen(false);
                    }, fail)
                }
              >
                {t('save')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <Field label={t('key')}>
              <Input value={key} onChange={(e) => setKey(e.target.value)} boxClassName={BOX} />
            </Field>
            <Field label={t('label')}>
              <Input value={label} onChange={(e) => setLabel(e.target.value)} boxClassName={BOX} />
            </Field>
            <Field label={t('hint')}>
              <Input value={hint} onChange={(e) => setHint(e.target.value)} boxClassName={BOX} />
            </Field>
            <Checkbox checked={old} onCheckedChange={(v) => setOld(v === true)} label={t('old')} />
            <Checkbox
              checked={fresh}
              onCheckedChange={(v) => setFresh(v === true)}
              label={t('new')}
            />
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ----------------------------------------------------------------------------- insurance rules

function InsuranceCard({ config, canEdit }: { config: Configuration; canEdit: boolean }) {
  const t = useT('settings.insurance');
  const today = useOrgToday();
  const save = trpc.onboarding.settings.saveInsuranceRule.useMutation();
  const { done, fail } = useSave();
  const [open, setOpen] = useState(false);
  const [relation, setRelation] = useState('');
  const [label, setLabel] = useState('');
  const [age, setAge] = useState('');
  const [count, setCount] = useState('');
  return (
    <Card className="flex flex-col gap-4" data-testid="settings-insurance">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          canEdit ? (
            <Button
              variant="secondary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => setOpen(true)}
            >
              {t('add')}
            </Button>
          ) : undefined
        }
      />
      <ul className="flex flex-col divide-y divide-border">
        {config.insuranceRules.map((r) => (
          <li key={r.id} className="py-3">
            <p className="text-body font-medium">{r.label}</p>
            <p className="text-callout text-text-2">
              {r.maxAgeYears !== null ? t('upToAge', { age: r.maxAgeYears }) : t('anyAge')} ·{' '}
              {r.maxCount !== null ? t('upTo', { count: r.maxCount }) : t('noLimit')}
            </p>
          </li>
        ))}
      </ul>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={t('addTitle')}
          footer={
            <>
              <Button onClick={() => setOpen(false)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={save.isPending}
                onClick={() =>
                  void save
                    .mutateAsync({
                      relation,
                      label,
                      maxAgeYears: age ? Number(age) : null,
                      maxCount: count ? Number(count) : null,
                      effectiveFrom: today,
                    })
                    .then(() => {
                      done(t('saved'));
                      setOpen(false);
                    }, fail)
                }
              >
                {t('save')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <Field label={t('relation')} hint={t('relationHint')}>
              <Input
                value={relation}
                onChange={(e) => setRelation(e.target.value)}
                boxClassName={BOX}
              />
            </Field>
            <Field label={t('label')}>
              <Input value={label} onChange={(e) => setLabel(e.target.value)} boxClassName={BOX} />
            </Field>
            <Field label={t('age')}>
              <Input
                value={age}
                onChange={(e) => setAge(e.target.value)}
                inputMode="numeric"
                boxClassName={BOX}
              />
            </Field>
            <Field label={t('count')}>
              <Input
                value={count}
                onChange={(e) => setCount(e.target.value)}
                inputMode="numeric"
                boxClassName={BOX}
              />
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
