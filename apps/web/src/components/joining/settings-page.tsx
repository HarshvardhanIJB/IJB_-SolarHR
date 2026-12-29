'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { LoadError } from '../load-error';
import { JoiningSectionNav } from './nav';
import { useJoiningError, useT, type Configuration, type TemplateRow } from './hooks';

const list = (value: string): number[] =>
  value
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number);

/** The numbers of joining and probation, the task templates and the welcome plans (all data, no release needed). */
export function JoiningSettingsPage() {
  const t = useT('settings');
  const query = trpc.joining.settings.get.useQuery(undefined, { retry: false });
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<JoiningSectionNav inHeader />}
      />
      {query.isLoadingError ? (
        <LoadError query={query} />
      ) : query.isLoading || !query.data ? (
        <Skeleton className="h-80 w-full" rounded="card" />
      ) : (
        <div className="flex flex-col gap-6">
          <Numbers config={query.data} />
          <Templates config={query.data} />
          <Plans config={query.data} />
        </div>
      )}
    </Page>
  );
}

function Numbers({ config }: { config: Configuration }) {
  const t = useT('settings');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const s = config.settings;
  const [v, setV] = useState({
    task: s.taskReminderDays.join(', '),
    policy: s.policyReminderDays.join(', '),
    probation: s.probationReminderDays.join(', '),
    soon: String(s.probationDueSoonDays),
    welcome: String(s.welcomeDaysAfterJoining),
    max: String(s.probationMaxTotalMonths),
    signing: String(s.signingWindowDays),
  });
  const save = trpc.joining.settings.update.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.joining.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const field = (key: keyof typeof v, label: string, hint?: string) => (
    <Field label={label} {...(hint ? { hint } : {})}>
      <Input
        value={v[key]}
        onChange={(e) => setV((x) => ({ ...x, [key]: e.target.value }))}
        data-testid={`num-${key}`}
      />
    </Field>
  );
  return (
    <Card padding="md" data-testid="numbers">
      <CardHeader title={t('numbersTitle')} subtitle={t('numbersBody')} />
      <div className="grid gap-4 sm:grid-cols-2">
        {field('task', t('taskReminders'), t('listHint'))}
        {field('policy', t('policyReminders'), t('listHint'))}
        {field('probation', t('probationReminders'), t('listHint'))}
        {field('soon', t('dueSoon'))}
        {field('welcome', t('welcomeDays'))}
        {field('max', t('maxMonths'))}
        {field('signing', t('signingDays'))}
      </div>
      <Button
        className="mt-4"
        variant="primary"
        loading={save.isPending}
        data-testid="save-numbers"
        onClick={() =>
          save.mutate({
            taskReminderDays: list(v.task),
            policyReminderDays: list(v.policy),
            probationReminderDays: list(v.probation),
            probationDueSoonDays: Number(v.soon),
            welcomeDaysAfterJoining: Number(v.welcome),
            probationMaxTotalMonths: Number(v.max),
            signingWindowDays: Number(v.signing),
          })
        }
      >
        {t('save')}
      </Button>
    </Card>
  );
}

function Templates({ config }: { config: Configuration }) {
  const t = useT('settings');
  const to = useT('owners');
  const [edit, setEdit] = useState<TemplateRow | 'new' | null>(null);
  return (
    <Card padding="md" data-testid="templates">
      <CardHeader
        title={t('tasksTitle')}
        subtitle={t('tasksBody')}
        action={<Button onClick={() => setEdit('new')}>{t('addTask')}</Button>}
      />
      {config.taskTemplates.length === 0 ? (
        <EmptyState illustration="inbox" title={t('noTasksTitle')} description={t('noTasksBody')} />
      ) : (
        <ul>
          {config.taskTemplates.map((tpl) => (
            <li
              key={tpl.id}
              className="flex items-center gap-3 border-b border-border py-3 last:border-b-0"
              data-testid="template-row"
            >
              <div className="min-w-0 flex-1">
                <p className="text-body font-medium">{tpl.title}</p>
                <p className="flex flex-wrap items-center gap-2 text-callout text-text-2">
                  <span>{to(tpl.ownerKind)}</span>
                  <span>
                    {tpl.dueOffsetDays < 0
                      ? t('daysBefore', { count: -tpl.dueOffsetDays })
                      : tpl.dueOffsetDays === 0
                        ? t('onTheDay')
                        : t('daysAfter', { count: tpl.dueOffsetDays })}
                  </span>
                  {tpl.blocksConversion && <Badge tone="warning">{t('blocks')}</Badge>}
                  {Array.isArray(tpl.conditions) && tpl.conditions.length > 0 && (
                    <Badge tone="neutral">{t('conditional')}</Badge>
                  )}
                </p>
              </div>
              <Button size="sm" onClick={() => setEdit(tpl)}>
                {t('edit')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <TemplateDialog
        key={typeof edit === 'string' ? edit : (edit?.id ?? 'none')}
        edit={edit}
        config={config}
        onClose={() => setEdit(null)}
      />
    </Card>
  );
}

function TemplateDialog({
  edit,
  config,
  onClose,
}: {
  edit: TemplateRow | 'new' | null;
  config: Configuration;
  onClose: () => void;
}) {
  const t = useT('settings');
  const to = useT('owners');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const current = edit && edit !== 'new' ? edit : null;
  const [key, setKey] = useState(current?.key ?? '');
  const [title, setTitle] = useState(current?.title ?? '');
  const [description, setDescription] = useState(current?.description ?? '');
  const [ownerKind, setOwnerKind] = useState<string>(current?.ownerKind ?? 'hr');
  const [role, setRole] = useState(current?.ownerRoleKey ?? '');
  const [offset, setOffset] = useState(String(current?.dueOffsetDays ?? -1));
  const [blocks, setBlocks] = useState(current?.blocksConversion ?? false);
  const save = trpc.joining.settings.saveTaskTemplate.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.joining.invalidate();
      onClose();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const offsetNumber = Number(offset);
  const valid =
    title.trim().length >= 2 &&
    /^[a-z][a-z0-9_]{1,59}$/.test(key) &&
    Number.isInteger(offsetNumber) &&
    (ownerKind !== 'role' || role);
  return (
    <Dialog open={edit !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={current ? t('editTask') : t('addTask')}
        description={t('editTaskBody')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!valid}
              loading={save.isPending}
              data-testid="save-template"
              onClick={() =>
                save.mutate({
                  key,
                  title: title.trim(),
                  description: description.trim(),
                  ownerKind: ownerKind as 'hr',
                  ...(ownerKind === 'role' ? { ownerRoleKey: role } : {}),
                  dueOffsetDays: offsetNumber,
                  conditions: (current?.conditions ?? []) as never,
                  blocksConversion: blocks,
                  sortOrder: current?.sortOrder ?? 500,
                  effectiveFrom: config.today,
                })
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {!current && (
            <Field label={t('key')} hint={t('keyHint')}>
              <Input value={key} onChange={(e) => setKey(e.target.value)} />
            </Field>
          )}
          <Field label={t('taskTitle')}>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              data-testid="tpl-title"
            />
          </Field>
          <Field label={t('taskDescription')} optionalLabel={t('optional')}>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
            />
          </Field>
          <Field label={t('owner')}>
            <Select
              aria-label={t('owner')}
              value={ownerKind}
              onValueChange={setOwnerKind}
              options={(['hr', 'reporting_manager', 'role', 'buddy', 'joiner'] as const).map(
                (k) => ({ value: k, label: to(k) }),
              )}
            />
          </Field>
          {ownerKind === 'role' && (
            <Field label={t('role')}>
              <Select
                aria-label={t('role')}
                value={role}
                onValueChange={setRole}
                placeholder={t('chooseRole')}
                options={config.roles.map((r) => ({ value: r.key, label: r.name }))}
              />
            </Field>
          )}
          <Field label={t('dueOffset')} hint={t('dueOffsetHint')}>
            <Input type="number" value={offset} onChange={(e) => setOffset(e.target.value)} />
          </Field>
          <Field label={t('blocksLabel')} inline>
            <Switch checked={blocks} onCheckedChange={setBlocks} aria-label={t('blocksLabel')} />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Plans({ config }: { config: Configuration }) {
  const t = useT('settings');
  return (
    <Card padding="md" data-testid="plans">
      <CardHeader title={t('plansTitle')} subtitle={t('plansBody')} />
      {config.plans.length === 0 ? (
        <Banner tone="info" title={t('noPlans')} />
      ) : (
        <ul>
          {config.plans.map((p) => (
            <li key={p.id} className="border-b border-border py-3 last:border-b-0">
              <p className="text-body font-medium">{p.title}</p>
              <p className="text-callout text-text-2">
                {p.locationKind
                  ? t('forKind', { kind: p.locationKind.replace('_', ' ') })
                  : t('forEveryone')}{' '}
                · {t('itemsCount', { count: Array.isArray(p.items) ? p.items.length : 0 })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
