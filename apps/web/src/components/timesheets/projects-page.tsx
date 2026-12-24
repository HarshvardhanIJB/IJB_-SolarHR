'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  DatePicker,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useDayLabel, useErrorText, type ProjectRow } from './hooks';

/** The projects time can be logged to, and who may log to each. */
export function ProjectsPage() {
  const t = useTranslations('timesheets.projects');
  const errorText = useErrorText();
  const day = useDayLabel();
  const projects = trpc.timesheets.projects.list.useQuery(undefined, { retry: false });
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  const manage = (me.data?.grants ?? []).some((g) =>
    ['*', 'timesheets.*', 'timesheets.project.manage'].includes(g.permission),
  );
  const [open, setOpen] = useState<ProjectRow | 'new' | null>(null);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          manage ? (
            <Button variant="primary" leading={<Plus />} onClick={() => setOpen('new')}>
              {t('new')}
            </Button>
          ) : undefined
        }
      />
      <div className="mt-6 flex flex-col gap-3">
        {projects.isError && <LoadError query={projects} title={errorText(projects.error)} />}
        {projects.isLoadingError ? null : !projects.data ? (
          <Skeleton className="h-48" rounded="card" />
        ) : projects.data.length === 0 ? (
          <EmptyState
            illustration="documents"
            title={t('emptyTitle')}
            description={t('emptyText')}
          />
        ) : (
          projects.data.map((p) => (
            <Card
              key={p.code}
              padding="md"
              className="flex flex-wrap items-center justify-between gap-3"
            >
              <div className="min-w-0" data-testid="project" data-code={p.code}>
                <p className="text-headline">{p.name}</p>
                <p className="text-caption text-text-2">
                  {[p.code, p.clientName, p.siteName, p.legalEntityName, day.date(p.startsOn)]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <p className="text-callout">
                  {t('access')}: {t(p.access)}
                  {p.tasks.length > 0
                    ? ` · ${t('tasks')}: ${p.tasks
                        .filter((x) => x.active)
                        .map((x) => x.name)
                        .join(', ')}`
                    : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={p.active ? 'positive' : 'neutral'}>
                  {p.active ? t('active') : t('inactive')}
                </Badge>
                {manage ? (
                  <Button size="sm" onClick={() => setOpen(p)}>
                    {t('edit', { name: p.name })}
                  </Button>
                ) : null}
              </div>
            </Card>
          ))
        )}
      </div>
      {open ? <ProjectSheet project={open} onClose={() => setOpen(null)} /> : null}
    </Page>
  );
}

function ProjectSheet({ project, onClose }: { project: ProjectRow | 'new'; onClose: () => void }) {
  const t = useTranslations('timesheets.projects');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const options = trpc.timesheets.projects.options.useQuery(undefined, { retry: false });
  const existing = project === 'new' ? null : project;
  const [form, setForm] = useState(() => ({
    code: existing?.code ?? '',
    name: existing?.name ?? '',
    startsOn: existing?.startsOn ?? null,
    endsOn: existing?.endsOn ?? null,
    legalEntityId: existing?.legalEntityId ?? null,
    clientName: existing?.clientName ?? '',
    siteName: existing?.siteName ?? '',
    access: existing?.access ?? 'everyone',
    teamPositionIds: existing?.teamPositionIds ?? [],
    tasks: (existing?.tasks ?? []) as { id?: string; name: string; active: boolean }[],
  }));
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = trpc.timesheets.projects.save.useMutation({
    onSuccess: async () => {
      toast({ title: t('saved'), tone: 'positive' });
      await utils.timesheets.invalidate();
      onClose();
    },
  });
  return (
    <Sheet open onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent
        title={existing ? t('edit', { name: existing.name }) : t('new')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={!form.code.trim() || !form.name.trim() || !form.startsOn}
              onClick={() =>
                save.mutate({
                  ...form,
                  isNew: !existing,
                  startsOn: form.startsOn!,
                  clientName: form.clientName || null,
                  siteName: form.siteName || null,
                })
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {save.isError ? <Banner tone="negative" title={errorText(save.error)} /> : null}
          <Field label={t('code')} hint={t('codeHint')} required>
            <Input
              value={form.code}
              disabled={Boolean(existing)}
              maxLength={32}
              onChange={(e) => set({ code: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field label={t('name')} required>
            <Input
              value={form.name}
              maxLength={80}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <Field label={t('startsOn')} required>
            <DatePicker value={form.startsOn} onValueChange={(startsOn) => set({ startsOn })} />
          </Field>
          <Field label={t('endsOn')}>
            <DatePicker value={form.endsOn} clearable onValueChange={(endsOn) => set({ endsOn })} />
          </Field>
          <Field label={t('company')}>
            <Select
              value={form.legalEntityId ?? 'none'}
              onValueChange={(v) => set({ legalEntityId: v === 'none' ? null : v })}
              options={[
                { value: 'none', label: t('noCompany') },
                ...(options.data?.legalEntities ?? []).map((o) => ({
                  value: o.id,
                  label: o.name,
                })),
              ]}
            />
          </Field>
          <Field label={t('client')}>
            <Input
              value={form.clientName}
              maxLength={120}
              onChange={(e) => set({ clientName: e.target.value })}
            />
          </Field>
          <Field label={t('site')}>
            <Input
              value={form.siteName}
              maxLength={120}
              onChange={(e) => set({ siteName: e.target.value })}
            />
          </Field>
          <Field label={t('access')}>
            <Select
              value={form.access}
              onValueChange={(v) => set({ access: v as typeof form.access })}
              options={[
                { value: 'everyone', label: t('everyone') },
                { value: 'teams', label: t('teams') },
                { value: 'closed', label: t('closed') },
              ]}
            />
          </Field>
          {form.access === 'teams' ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-caption text-text-2">{t('teamsHint')}</legend>
              {(options.data?.positions ?? []).map((o) => (
                <Checkbox
                  key={o.id}
                  label={o.name}
                  checked={form.teamPositionIds.includes(o.id)}
                  onCheckedChange={(on) =>
                    set({
                      teamPositionIds:
                        on === true
                          ? [...form.teamPositionIds, o.id]
                          : form.teamPositionIds.filter((x) => x !== o.id),
                    })
                  }
                />
              ))}
            </fieldset>
          ) : null}
          <fieldset className="flex flex-col gap-2">
            <legend className="text-headline">{t('tasks')}</legend>
            {form.tasks.map((task, i) => (
              <div key={task.id ?? `new-${i}`} className="flex items-center gap-2">
                <Input
                  aria-label={t('taskName')}
                  value={task.name}
                  maxLength={80}
                  boxClassName="flex-1"
                  onChange={(e) =>
                    set({
                      tasks: form.tasks.map((x, j) =>
                        j === i ? { ...x, name: e.target.value } : x,
                      ),
                    })
                  }
                />
                <Checkbox
                  label={t('taskActive')}
                  checked={task.active}
                  onCheckedChange={(on) =>
                    set({
                      tasks: form.tasks.map((x, j) =>
                        j === i ? { ...x, active: on === true } : x,
                      ),
                    })
                  }
                />
              </div>
            ))}
            <Button
              size="sm"
              leading={<Plus />}
              className="self-start"
              onClick={() => set({ tasks: [...form.tasks, { name: '', active: true }] })}
            >
              {t('addTask')}
            </Button>
          </fieldset>
        </div>
      </SheetContent>
    </Sheet>
  );
}
