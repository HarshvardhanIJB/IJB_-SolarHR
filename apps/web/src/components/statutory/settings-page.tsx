'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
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
  Textarea,
  toast,
} from '@solarhr/ui';
import { OBLIGATION_KINDS, type ObligationKind } from '@solarhr/module-statutory/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  STATE_NAMES,
  useDayLabel,
  useErrorText,
  useStatutoryAccess,
  type LayoutRow,
  type SettingsView,
  type TemplateRow,
} from './hooks';
import { LoadError } from '../load-error';
import { useAsk } from '../payroll-run/use-ask';
import { ComplianceNav } from './section-nav';

/** Registrations (read from the entities), owners, reminders, file layouts, register formats and the questions for the consultant. */
export function SettingsPage() {
  const t = useTranslations('statutory.settings');
  const tu = useTranslations('statutory.unverified');
  const errorText = useErrorText();
  const settings = trpc.statutory.settings.get.useQuery(undefined, { retry: false });
  const today = trpc.statutory.calendar.today.useQuery(undefined, { retry: false });
  const access = useStatutoryAccess();
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <ComplianceNav />
      {settings.isLoading && <Skeleton className="h-64" rounded="card" />}
      {settings.isError && <LoadError query={settings} title={errorText(settings.error)} />}
      {today.isError && <LoadError query={today} title={errorText(today.error)} />}
      {settings.data && today.data && (
        <div className="flex flex-col gap-8">
          <Banner tone="warning" title={tu('title')}>
            {tu('text')}
          </Banner>
          <Registrations data={settings.data} />
          <Owners data={settings.data} canManage={access.settings} />
          <Reminders data={settings.data} canManage={access.settings} />
          <Layouts today={today.data} canManage={access.settings} />
          <Templates today={today.data} canManage={access.settings} />
          <Questions data={settings.data} />
        </div>
      )}
    </Page>
  );
}

function Section({
  id,
  title,
  text,
  children,
}: {
  id: string;
  title: string;
  text?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3" data-testid={`section-${id}`}>
      <div>
        <h2 id={id} className="text-title-3">
          {title}
        </h2>
        {text && <p className="text-callout text-text-2">{text}</p>}
      </div>
      {children}
    </section>
  );
}

function Registrations({ data }: { data: SettingsView }) {
  const t = useTranslations('statutory.settings.registrations');
  const day = useDayLabel();
  return (
    <Section id="registrations" title={t('title')} text={t('text')}>
      {data.registrations.length === 0 ? (
        <p className="text-callout text-text-2">{t('empty')}</p>
      ) : (
        <Card padding="none">
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t('title')}>
            <table
              className="w-full min-w-[40rem] border-collapse text-callout"
              data-testid="registrations"
            >
              <thead>
                <tr className="text-left text-caption text-text-2">
                  <th scope="col" className="px-4 py-2">
                    {t('entity')}
                  </th>
                  <th scope="col" className="px-4 py-2">
                    {t('kind')}
                  </th>
                  <th scope="col" className="px-4 py-2">
                    {t('state')}
                  </th>
                  <th scope="col" className="px-4 py-2">
                    {t('number')}
                  </th>
                  <th scope="col" className="px-4 py-2">
                    {t('from')}
                  </th>
                  <th scope="col" className="px-4 py-2">
                    {t('to')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.registrations.map((r) => (
                  <tr key={r.id} className="border-t border-border">
                    <td className="px-4 py-2">{r.entityName}</td>
                    <td className="px-4 py-2">{t(`kinds.${r.kind}` as never)}</td>
                    <td className="px-4 py-2">
                      {r.stateCode ? (STATE_NAMES[r.stateCode] ?? r.stateCode) : ''}
                    </td>
                    <td className="px-4 py-2">{r.registrationNumber}</td>
                    <td className="px-4 py-2">{day(r.effectiveFrom)}</td>
                    <td className="px-4 py-2">{r.effectiveTo ? day(r.effectiveTo) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </Section>
  );
}

function Owners({ data, canManage }: { data: SettingsView; canManage: boolean }) {
  const t = useTranslations('statutory.settings.owners');
  const tk = useTranslations('statutory.kinds');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const entities = [
    ...new Map(data.registrations.map((r) => [r.legalEntityId, r.entityName])).entries(),
  ];
  const [entity, setEntity] = useState(entities[0]?.[0] ?? '');
  const [kind, setKind] = useState<'all' | ObligationKind>('all');
  const [type, setType] = useState<'role' | 'user'>('role');
  const [role, setRole] = useState(data.settings.fallbackRoleKey);
  const [person, setPerson] = useState(data.staff[0]?.id ?? '');
  const done = (title: string) => {
    toast({ title, tone: 'positive' });
    void utils.statutory.settings.get.invalidate();
    void utils.statutory.calendar.get.invalidate();
  };
  const set = trpc.statutory.settings.setEntityOwner.useMutation({
    onSuccess: (_r, v) => done(v.owner ? t('saved') : t('cleared')),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const entityName = (id: string) => entities.find(([i]) => i === id)?.[1] ?? '';
  const clearing = useAsk<SettingsView['owners'][number]>();
  return (
    <Section id="owners" title={t('title')} text={t('text')}>
      <ul className="flex flex-col gap-2" data-testid="owners">
        {data.owners.length === 0 && (
          <li className="text-callout text-text-2">
            {t('fallback', {
              role: data.roles.find((r) => r.key === data.settings.fallbackRoleKey)?.name ?? '',
            })}
          </li>
        )}
        {data.owners.map((o) => (
          <Card key={o.id} as="li" padding="md" data-testid="owner-row">
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 basis-56 text-callout">
                <span className="font-medium">
                  {entityName(o.legalEntityId) || o.legalEntityId}
                </span>{' '}
                · {o.kind ? tk(o.kind) : t('allKinds')} · {o.label}
              </p>
              {canManage && (
                <Button size="sm" onClick={() => clearing.ask(o)}>
                  {t('clear')}
                </Button>
              )}
            </div>
          </Card>
        ))}
      </ul>
      <ConfirmDialog
        open={clearing.asked !== null}
        onOpenChange={clearing.onOpenChange}
        title={t('clearTitle')}
        description={t('clearText', {
          owner: clearing.asked?.label ?? '',
          entity: clearing.asked ? entityName(clearing.asked.legalEntityId) : '',
          kind: clearing.asked?.kind ? tk(clearing.asked.kind) : t('allKinds'),
          role: data.roles.find((r) => r.key === data.settings.fallbackRoleKey)?.name ?? '',
        })}
        confirmLabel={t('clear')}
        cancelLabel={t('keep')}
        destructive
        onConfirm={() =>
          clearing.asked &&
          set.mutate({
            legalEntityId: clearing.asked.legalEntityId,
            kind: clearing.asked.kind,
            owner: null,
          })
        }
      />
      {canManage && entities.length > 0 && (
        <Card padding="md">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label={t('entity')}>
              <Select
                aria-label={t('entity')}
                value={entity}
                onValueChange={setEntity}
                options={entities.map(([id, name]) => ({ value: id, label: name }))}
              />
            </Field>
            <Field label={t('kind')}>
              <Select
                aria-label={t('kind')}
                value={kind}
                onValueChange={(v) => setKind(v as 'all' | ObligationKind)}
                options={[
                  { value: 'all', label: t('allKinds') },
                  ...OBLIGATION_KINDS.map((k) => ({ value: k, label: tk(k) })),
                ]}
              />
            </Field>
            <Field label={t('owner')}>
              <Select
                aria-label={t('owner')}
                value={type}
                onValueChange={(v) => setType(v as 'role' | 'user')}
                options={[
                  { value: 'role', label: t('typeRole') },
                  { value: 'user', label: t('typeUser') },
                ]}
              />
            </Field>
            {type === 'role' ? (
              <Field label={t('role')}>
                <Select
                  aria-label={t('role')}
                  value={role}
                  onValueChange={setRole}
                  options={data.roles.map((r) => ({ value: r.key, label: r.name }))}
                />
              </Field>
            ) : (
              <Field label={t('person')}>
                <Select
                  aria-label={t('person')}
                  value={person}
                  onValueChange={setPerson}
                  options={data.staff.map((p) => ({ value: p.id, label: p.name }))}
                />
              </Field>
            )}
          </div>
          <div className="mt-4">
            <Button
              variant="primary"
              loading={set.isPending}
              onClick={() =>
                set.mutate({
                  legalEntityId: entity,
                  kind: kind === 'all' ? null : kind,
                  owner: { type, ref: type === 'role' ? role : person },
                })
              }
              data-testid="owner-save"
            >
              {t('set')}
            </Button>
          </div>
        </Card>
      )}
    </Section>
  );
}

function Reminders({ data, canManage }: { data: SettingsView; canManage: boolean }) {
  const t = useTranslations('statutory.settings.reminders');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [lead, setLead] = useState(data.settings.leadDays.join(', '));
  const [soon, setSoon] = useState(String(data.settings.dueSoonDays));
  const [role, setRole] = useState(data.settings.fallbackRoleKey);
  const save = trpc.statutory.settings.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.statutory.settings.get.invalidate();
      void utils.statutory.calendar.get.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Section id="reminders" title={t('title')} text={t('text')}>
      <Card padding="md">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label={t('leadDays')}>
            <Input
              value={lead}
              onChange={(e) => setLead(e.target.value)}
              disabled={!canManage}
              data-testid="lead-days"
            />
          </Field>
          <Field label={t('dueSoon')}>
            <Input
              value={soon}
              onChange={(e) => setSoon(e.target.value)}
              disabled={!canManage}
              inputMode="numeric"
              data-testid="due-soon"
            />
          </Field>
          <Field label={t('fallback')}>
            <Select
              aria-label={t('fallback')}
              value={role}
              onValueChange={setRole}
              disabled={!canManage}
              options={data.roles.map((r) => ({ value: r.key, label: r.name }))}
            />
          </Field>
        </div>
        {canManage && (
          <div className="mt-4">
            <Button
              variant="primary"
              loading={save.isPending}
              onClick={() =>
                save.mutate({
                  leadDays: lead
                    .split(/[,\s]+/)
                    .filter(Boolean)
                    .map((n) => Number(n))
                    .filter((n) => Number.isInteger(n)),
                  dueSoonDays: Number(soon),
                  fallbackRoleKey: role,
                })
              }
              data-testid="reminders-save"
            >
              {t('save')}
            </Button>
          </div>
        )}
      </Card>
    </Section>
  );
}

function Layouts({ today, canManage }: { today: string; canManage: boolean }) {
  const t = useTranslations('statutory.settings.layouts');
  const errorText = useErrorText();
  const list = trpc.statutory.settings.layouts.useQuery(undefined, { retry: false });
  const day = useDayLabel();
  const [editing, setEditing] = useState<LayoutRow | null>(null);
  return (
    <Section id="layouts" title={t('title')} text={t('text')}>
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <EmptyState compact illustration="documents" title={t('empty')} />
      )}
      <ul className="flex flex-col gap-3" data-testid="layouts">
        {(list.data ?? []).map((l) => (
          <Card key={l.id} as="li" padding="md" data-testid="layout-row" data-key={l.key}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-headline">{l.name}</p>
                <p className="text-callout text-text-2">
                  {t(`kinds.${l.kind}`)} · {t('version', { n: l.version })} ·{' '}
                  {t('from', { date: day(l.effectiveFrom) })}
                  {l.effectiveTo ? ` ${t('until', { date: day(l.effectiveTo) })}` : ''} ·{' '}
                  {t('columns', { count: l.definition.columns.length })}
                  {l.stateCode
                    ? ` · ${t('state', { state: STATE_NAMES[l.stateCode] ?? l.stateCode })}`
                    : ''}
                </p>
              </div>
              <Badge tone={l.verified ? 'positive' : 'warning'}>
                {l.verified ? t('verified') : t('unverified')}
              </Badge>
              {canManage && !l.effectiveTo && (
                <Button size="sm" onClick={() => setEditing(l)} data-testid="layout-new-version">
                  {t('newVersion')}
                </Button>
              )}
            </div>
          </Card>
        ))}
      </ul>
      {editing && (
        <VersionDialog
          name={editing.name}
          keyName={editing.key}
          stateCode={editing.stateCode}
          definition={editing.definition}
          today={today}
          kind="layout"
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  );
}

function Templates({ today, canManage }: { today: string; canManage: boolean }) {
  const t = useTranslations('statutory.settings.templates');
  const tl = useTranslations('statutory.settings.layouts');
  const errorText = useErrorText();
  const list = trpc.statutory.registers.templates.useQuery(undefined, { retry: false });
  const day = useDayLabel();
  const [editing, setEditing] = useState<TemplateRow | null>(null);
  return (
    <Section id="templates" title={t('title')} text={t('text')}>
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      <ul className="flex flex-col gap-3" data-testid="templates">
        {(list.data ?? []).map((r) => (
          <Card key={r.id} as="li" padding="md" data-testid="template-row" data-key={r.key}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-headline">{r.name}</p>
                <p className="text-callout text-text-2">
                  {t(`kinds.${r.kind}`)} · {tl('version', { n: r.version })} ·{' '}
                  {tl('from', { date: day(r.effectiveFrom) })}
                  {r.effectiveTo ? ` ${tl('until', { date: day(r.effectiveTo) })}` : ''}
                </p>
              </div>
              <Badge tone={r.verified ? 'positive' : 'warning'}>
                {r.verified ? tl('verified') : tl('unverified')}
              </Badge>
              {canManage && !r.effectiveTo && (
                <Button size="sm" onClick={() => setEditing(r)} data-testid="template-new-version">
                  {tl('newVersion')}
                </Button>
              )}
            </div>
          </Card>
        ))}
      </ul>
      {editing && (
        <VersionDialog
          name={editing.name}
          keyName={editing.key}
          stateCode={editing.stateCode}
          definition={editing.definition}
          today={today}
          kind="template"
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  );
}

function VersionDialog({
  name,
  keyName,
  stateCode,
  definition,
  today,
  kind,
  onClose,
}: {
  name: string;
  keyName: string;
  stateCode: string | null;
  definition: unknown;
  today: string;
  kind: 'layout' | 'template';
  onClose: () => void;
}) {
  const t = useTranslations('statutory.settings.layouts');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [text, setText] = useState(JSON.stringify(definition, null, 2));
  const [from, setFrom] = useState<string | null>(today);
  const [verified, setVerified] = useState(false);
  const [notJson, setNotJson] = useState(false);
  const onSuccess = () => {
    toast({ title: t('saved'), tone: 'positive' });
    void utils.statutory.settings.layouts.invalidate();
    void utils.statutory.registers.templates.invalidate();
    onClose();
  };
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const saveLayout = trpc.statutory.settings.saveLayout.useMutation({ onSuccess, onError });
  const saveTemplate = trpc.statutory.settings.saveRegisterTemplate.useMutation({
    onSuccess,
    onError,
  });
  const submit = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setNotJson(true);
      return;
    }
    setNotJson(false);
    const input = {
      key: keyName,
      name,
      stateCode,
      effectiveFrom: from!,
      definition: parsed,
      verified,
    };
    if (kind === 'layout') saveLayout.mutate(input);
    else saveTemplate.mutate(input);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('dialogTitle', { name })}
        description={t('dialogText')}
        size="lg"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!from || text.trim() === ''}
              loading={saveLayout.isPending || saveTemplate.isPending}
              onClick={submit}
              data-testid="version-save"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('effectiveFrom')}>
            <DatePicker
              aria-label={t('effectiveFrom')}
              value={from}
              onValueChange={setFrom}
              today={today}
            />
          </Field>
          <Field label={t('definition')}>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={14}
              className="font-mono text-caption"
              spellCheck={false}
              data-testid="version-json"
            />
          </Field>
          {notJson && <Banner tone="negative" title={t('notJson')} />}
          <Checkbox
            checked={verified}
            onCheckedChange={(v) => setVerified(v === true)}
            label={t('confirmed')}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Questions({ data }: { data: SettingsView }) {
  const t = useTranslations('statutory.settings.questions');
  const tq = useTranslations('statutory.questions');
  return (
    <Section id="questions" title={t('title')} text={t('text')}>
      <ol className="flex list-decimal flex-col gap-3 pl-5 text-callout" data-testid="questions">
        {data.questions.map((q) => (
          <li key={q}>{tq(q as never)}</li>
        ))}
      </ol>
    </Section>
  );
}
