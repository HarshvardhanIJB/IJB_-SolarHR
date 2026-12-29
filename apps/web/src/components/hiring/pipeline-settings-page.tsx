'use client';

import {
  Badge,
  Banner,
  Button,
  Combobox,
  EmptyState,
  Field,
  IconButton,
  Input,
  Page,
  PageHeader,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  Switch,
  TabPanel,
  Tabs,
  Tag,
  Textarea,
  toast,
} from '@solarhr/ui';
import {
  candidateStatusKeys,
  mergeFields,
  messageChannels,
  messagePurposes,
  stageKinds,
  stageSetIssues,
  type StageKind,
} from '@solarhr/module-recruitment/client';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { useEscapeClose } from '../org-chart/use-escape';
import { NoAccess } from './no-access';
import { usePipelineErrorText, useCan, type RouterOutputs } from './pipeline-hooks';
import { HiringSectionNav } from './section-nav';
import {
  candidateStatusForm,
  isFirstStageSet,
  statusAfterSave,
  type StatusLabels,
} from './settings-forms';
import { loadErrorKind } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';
import { RecordSection } from '../org/record-section';

type Template = RouterOutputs['pipeline']['settings']['templates']['list']['templates'][number];

/** Hiring → Stage and message settings: stage sets, reasons, tags, templates, candidate status, resume reading. */
export function PipelineSettingsPage() {
  const t = useTranslations('pipeline.settings');
  const params = useSearchParams();
  const { can } = useCan();
  const allowed = can('recruitment.pipeline.settings');
  const tab = params.get('tab') ?? 'stages';
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<HiringSectionNav inHeader />}
      />
      {!allowed ? (
        <NoAccess />
      ) : (
        <Tabs
          aria-label={t('title')}
          variant="segmented"
          defaultValue={
            ['stages', 'reasons', 'tags', 'messages', 'status', 'extraction'].includes(tab)
              ? tab
              : 'stages'
          }
          items={[
            { value: 'stages', label: t('tabs.stages') },
            { value: 'reasons', label: t('tabs.reasons') },
            { value: 'tags', label: t('tabs.tags') },
            { value: 'messages', label: t('tabs.messages') },
            { value: 'status', label: t('tabs.status') },
            { value: 'extraction', label: t('tabs.extraction') },
          ]}
        >
          <TabPanel value="stages">
            <StageSets />
          </TabPanel>
          <TabPanel value="reasons">
            <Reasons />
          </TabPanel>
          <TabPanel value="tags">
            <TagList />
          </TabPanel>
          <TabPanel value="messages">
            <MessageTemplates />
          </TabPanel>
          <TabPanel value="status">
            <StatusMap />
          </TabPanel>
          <TabPanel value="extraction">
            <Organisation />
          </TabPanel>
        </Tabs>
      )}
    </Page>
  );
}

// ── stage sets ───────────────────────────────────────────────────────────────────────────────────

interface Row {
  key: string;
  name: string;
  kind: string;
}

const keyFrom = (name: string, taken: Set<string>) => {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 30) || 'stage';
  let key = /^[a-z]/.test(base) ? base : `s_${base}`;
  for (let n = 2; taken.has(key); n += 1) key = `${base}_${n}`;
  return key;
};

function StageSets() {
  const t = useTranslations('pipeline.settings.stages');
  const tk = useTranslations('pipeline.kind');
  const list = trpc.pipeline.settings.templates.list.useQuery(undefined, { retry: false });
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const grades = list.data?.grades ?? [];
  return (
    <div>
      <Banner tone="info" title={t('copyTitle')} className="mb-4">
        {t('copyBody')}
      </Banner>
      <div className="mb-4 flex justify-end">
        <Button variant="primary" leading={<Plus />} onClick={() => setEditing('new')}>
          {t('new')}
        </Button>
      </div>
      {list.isLoading && <Skeleton className="h-40" rounded="card" />}
      {list.isError && <LoadError query={list} />}
      {(list.data?.templates ?? []).map((tpl) => (
        <RecordSection
          key={tpl.id}
          data-testid="stage-set"
          title={tpl.name}
          subtitle={
            tpl.isDefault
              ? t('defaultFor')
              : tpl.gradeIds.length
                ? t('forGrades', {
                    grades: tpl.gradeIds
                      .map((g) => grades.find((x) => x.id === g)?.name.split(' · ')[0] ?? '')
                      .join(', '),
                  })
                : t('noGrades')
          }
          action={<Button onClick={() => setEditing(tpl)}>{t('edit')}</Button>}
        >
          <ol className="flex flex-wrap items-center gap-2">
            {tpl.stages.map((s) => (
              <li key={s.key}>
                <Tag {...(s.tint ? { tint: s.tint as 1 } : {})}>
                  {s.name} · {tk(s.kind)}
                </Tag>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-caption text-text-2">
            {t('usedBy', { count: tpl.openingsUsing })}
            {!tpl.active ? ` · ${t('inactive')}` : ''}
          </p>
        </RecordSection>
      ))}
      <StageSetSheet
        template={editing === 'new' ? null : editing}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        grades={grades}
        isFirst={isFirstStageSet(list.data)}
      />
    </div>
  );
}

function StageSetSheet({
  template,
  open,
  onOpenChange,
  grades,
  isFirst,
}: {
  template: Template | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  grades: { id: string; name: string }[];
  isFirst: boolean;
}) {
  const t = useTranslations('pipeline.settings.stages');
  const tc = useTranslations('pipeline.common');
  const tk = useTranslations('pipeline.kind');
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [gradeIds, setGradeIds] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    if (!open) return;
    setName(template?.name ?? '');
    setIsDefault(template?.isDefault ?? isFirst);
    setGradeIds(template?.gradeIds ?? []);
    setRows(
      template
        ? template.stages.map((s) => ({ key: s.key, name: s.name, kind: s.kind }))
        : [
            { key: 'new', name: 'New', kind: 'new' },
            { key: 'rejected', name: 'Rejected', kind: 'rejected' },
            { key: 'withdrawn', name: 'Withdrawn', kind: 'withdrawn' },
          ],
    );
  }, [open, template, isFirst]);
  const save = trpc.pipeline.settings.templates.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.pipeline.settings.templates.list.invalidate();
      onOpenChange(false);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const setActiveMutation = trpc.pipeline.settings.templates.setActive.useMutation({
    onSuccess: () => {
      void utils.pipeline.settings.templates.list.invalidate();
      onOpenChange(false);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  useEscapeClose(open, () => onOpenChange(false));
  const issues = stageSetIssues(rows);
  const update = (index: number, patch: Partial<Row>) =>
    setRows((r) => r.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const swap = (a: number, b: number) =>
    setRows((r) => {
      if (b < 0 || b >= r.length) return r;
      const next = [...r];
      [next[a], next[b]] = [next[b]!, next[a]!];
      return next;
    });
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        width="lg"
        title={template ? t('editTitle', { name: template.name }) : t('newTitle')}
        description={t('editBody')}
        footer={
          <>
            {template && !template.isDefault && (
              <Button
                variant="ghost"
                onClick={() =>
                  setActiveMutation.mutate({ id: template.id, active: !template.active })
                }
              >
                {template.active ? t('deactivate') : t('activate')}
              </Button>
            )}
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={name.trim().length < 2 || issues.length > 0}
              onClick={() =>
                save.mutate({
                  id: template?.id ?? null,
                  template: {
                    name: name.trim(),
                    isDefault,
                    gradeIds: isDefault ? [] : gradeIds,
                    stages: rows,
                  },
                })
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          <Field label={t('name')} required>
            <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Switch
            label={t('isDefault')}
            description={t('isDefaultHint')}
            checked={isDefault}
            onCheckedChange={setIsDefault}
            disabled={template?.isDefault === true}
          />
          {!isDefault && (
            <Field label={t('grades')} hint={t('gradesHint')}>
              <Combobox
                multiple
                value={gradeIds}
                onValueChange={setGradeIds}
                aria-label={t('grades')}
                placeholder={t('gradesPlaceholder')}
                options={grades.map((g) => ({ value: g.id, label: g.name }))}
              />
            </Field>
          )}
          <section aria-label={t('stages')} className="flex flex-col gap-2">
            <h3 className="text-callout font-semibold">{t('stages')}</h3>
            <ol className="flex flex-col gap-2">
              {rows.map((row, i) => (
                <li
                  key={row.key}
                  className="flex flex-wrap items-center gap-2 rounded-control border border-border p-2"
                  data-testid="stage-row"
                >
                  <span className="num w-5 text-caption text-text-2">{i + 1}</span>
                  <Input
                    aria-label={t('stageName', { n: i + 1 })}
                    value={row.name}
                    maxLength={40}
                    onChange={(e) => update(i, { name: e.target.value })}
                    className="min-w-0 flex-1 basis-36"
                  />
                  <div className="w-40 shrink-0 max-sm:flex-1">
                    <Select
                      aria-label={t('stageKind', { n: i + 1 })}
                      value={row.kind}
                      onValueChange={(kind) => update(i, { kind })}
                      options={stageKinds.map((k) => ({ value: k, label: tk(k) }))}
                    />
                  </div>
                  <span className="flex shrink-0 gap-1">
                    <IconButton
                      size="sm"
                      label={t('up')}
                      icon={<ArrowUp />}
                      disabled={i === 0}
                      onClick={() => swap(i, i - 1)}
                    />
                    <IconButton
                      size="sm"
                      label={t('down')}
                      icon={<ArrowDown />}
                      disabled={i === rows.length - 1}
                      onClick={() => swap(i, i + 1)}
                    />
                    <IconButton
                      size="sm"
                      label={t('remove')}
                      icon={<Trash2 />}
                      disabled={rows.length <= 3}
                      onClick={() => setRows((r) => r.filter((_, x) => x !== i))}
                    />
                  </span>
                </li>
              ))}
            </ol>
            <div>
              <Button
                size="sm"
                leading={<Plus />}
                onClick={() =>
                  setRows((r) => [
                    ...r.slice(0, -2),
                    {
                      key: keyFrom('stage', new Set(r.map((x) => x.key))),
                      name: t('newStageName'),
                      kind: 'screening',
                    },
                    ...r.slice(-2),
                  ])
                }
              >
                {t('addStage')}
              </Button>
            </div>
            {issues.length > 0 && (
              <Banner tone="warning" title={t('issuesTitle')}>
                <ul className="list-disc pl-5">
                  {issues.map((issue) => (
                    <li key={issue}>{t(`issues.${issue as 'size'}`)}</li>
                  ))}
                </ul>
              </Banner>
            )}
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ── reasons and tags: one simple list editor ─────────────────────────────────────────────────────

function ListEditor({
  title,
  subtitle,
  placeholder,
  rows,
  loading,
  failure,
  unloaded,
  onSave,
  onActive,
  pending,
  emptyText,
  testId,
}: {
  title: string;
  subtitle: string;
  placeholder: string;
  rows: { id: string; name: string; active: boolean }[];
  loading: boolean;
  /** The error of a failed load or refresh, shown above the list. */
  failure: ReactNode;
  /** The first load failed: there are no rows to show, and "none yet" would not be true. */
  unloaded: boolean;
  onSave: (id: string | null, name: string) => Promise<unknown>;
  onActive: (id: string, active: boolean) => void;
  pending: boolean;
  emptyText: string;
  testId: string;
}) {
  const t = useTranslations('pipeline.settings.list');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  return (
    <RecordSection title={title} subtitle={subtitle} className="max-w-3xl">
      <form
        className="mb-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim().length >= 2) void onSave(null, draft.trim()).then(() => setDraft(''));
        }}
      >
        <Input
          aria-label={placeholder}
          placeholder={placeholder}
          value={draft}
          maxLength={80}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button
          type="submit"
          variant="primary"
          loading={pending}
          disabled={draft.trim().length < 2}
          leading={<Plus />}
        >
          {t('add')}
        </Button>
      </form>
      {failure}
      {unloaded ? null : loading ? (
        <Skeleton className="h-24" />
      ) : rows.length === 0 ? (
        <EmptyState illustration="inbox" title={emptyText} />
      ) : (
        <ul className="flex flex-col divide-y divide-border" data-testid={testId}>
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-2 py-2">
              {editing?.id === r.id ? (
                <form
                  className="flex flex-1 gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void onSave(r.id, editing.name.trim()).then(() => setEditing(null));
                  }}
                >
                  <Input
                    aria-label={t('rename')}
                    value={editing.name}
                    maxLength={80}
                    onChange={(e) => setEditing({ id: r.id, name: e.target.value })}
                    autoFocus
                  />
                  <Button
                    type="submit"
                    size="sm"
                    variant="primary"
                    disabled={editing.name.trim().length < 2}
                  >
                    {t('save')}
                  </Button>
                  <Button size="sm" onClick={() => setEditing(null)}>
                    {t('cancel')}
                  </Button>
                </form>
              ) : (
                <>
                  <span
                    className={`min-w-0 flex-1 truncate ${r.active ? '' : 'text-text-2 line-through'}`}
                  >
                    {r.name}
                  </span>
                  {!r.active && <Badge tone="neutral">{t('inactive')}</Badge>}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditing({ id: r.id, name: r.name })}
                  >
                    {t('rename')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onActive(r.id, !r.active)}>
                    {r.active ? t('deactivate') : t('activate')}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </RecordSection>
  );
}

function Reasons() {
  const t = useTranslations('pipeline.settings.reasons');
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const list = trpc.pipeline.settings.reasons.list.useQuery({ all: true }, { retry: false });
  const refresh = () => void utils.pipeline.settings.reasons.list.invalidate();
  const save = trpc.pipeline.settings.reasons.save.useMutation({
    onSuccess: refresh,
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const active = trpc.pipeline.settings.reasons.setActive.useMutation({
    onSuccess: refresh,
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  return (
    <ListEditor
      title={t('title')}
      subtitle={t('subtitle')}
      placeholder={t('placeholder')}
      rows={list.data ?? []}
      loading={list.isPending}
      failure={list.isError && <LoadError query={list} />}
      unloaded={list.isLoadingError}
      pending={save.isPending}
      emptyText={t('empty')}
      testId="reasons-list"
      onSave={(id, name) => save.mutateAsync({ id, reason: { name } })}
      onActive={(id, a) => active.mutate({ id, active: a })}
    />
  );
}

function TagList() {
  const t = useTranslations('pipeline.settings.tagList');
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const list = trpc.pipeline.settings.tags.list.useQuery({ all: true }, { retry: false });
  const refresh = () => void utils.pipeline.settings.tags.list.invalidate();
  const save = trpc.pipeline.settings.tags.save.useMutation({
    onSuccess: refresh,
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const active = trpc.pipeline.settings.tags.setActive.useMutation({
    onSuccess: refresh,
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  return (
    <ListEditor
      title={t('title')}
      subtitle={t('subtitle')}
      placeholder={t('placeholder')}
      rows={list.data ?? []}
      loading={list.isPending}
      failure={list.isError && <LoadError query={list} />}
      unloaded={list.isLoadingError}
      pending={save.isPending}
      emptyText={t('empty')}
      testId="tags-list"
      onSave={(id, name) => save.mutateAsync({ id, tag: { name } })}
      onActive={(id, a) => active.mutate({ id, active: a })}
    />
  );
}

// ── message templates ────────────────────────────────────────────────────────────────────────────

type MessageTemplate = RouterOutputs['pipeline']['settings']['messageTemplates']['list'][number];

function MessageTemplates() {
  const t = useTranslations('pipeline.settings.messages');
  const tm = useTranslations('pipeline.message');
  const list = trpc.pipeline.settings.messageTemplates.list.useQuery(
    { all: true },
    { retry: false },
  );
  const [editing, setEditing] = useState<MessageTemplate | 'new' | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <Banner tone="info" title={t('fieldsTitle')}>
        {t('fieldsBody', { fields: mergeFields.map((f) => `{{${f}}}`).join(' ') })}
      </Banner>
      <div className="flex justify-end">
        <Button variant="primary" leading={<Plus />} onClick={() => setEditing('new')}>
          {t('new')}
        </Button>
      </div>
      {list.isLoading && <Skeleton className="h-32" rounded="card" />}
      {list.isError && <LoadError query={list} />}
      <ul className="divide-y divide-border" data-testid="message-templates">
        {(list.data ?? []).map((tpl) => (
          <li key={tpl.id} className="py-4 first:pt-0">
            <RecordSection
              title={tpl.name}
              subtitle={`${tm(`channel.${tpl.channel}`)} · ${t(`purposes.${tpl.purpose as 'general'}`)}`}
              action={<Button onClick={() => setEditing(tpl)}>{t('edit')}</Button>}
            >
              {tpl.subject && <p className="text-callout font-medium">{tpl.subject}</p>}
              <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-callout text-text-2">
                {tpl.body}
              </p>
              {!tpl.active && (
                <Badge tone="neutral" className="mt-2">
                  {t('inactive')}
                </Badge>
              )}
            </RecordSection>
          </li>
        ))}
      </ul>
      <TemplateSheet
        template={editing === 'new' ? null : editing}
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
      />
    </div>
  );
}

function TemplateSheet({
  template,
  open,
  onOpenChange,
}: {
  template: MessageTemplate | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('pipeline.settings.messages');
  const tm = useTranslations('pipeline.message');
  const tc = useTranslations('pipeline.common');
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<'email' | 'sms'>('email');
  const [purpose, setPurpose] = useState<string>('general');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  useEffect(() => {
    if (!open) return;
    setName(template?.name ?? '');
    setChannel(template?.channel ?? 'email');
    setPurpose(template?.purpose ?? 'general');
    setSubject(template?.subject ?? '');
    setBody(template?.body ?? '');
  }, [open, template]);
  const refresh = () => {
    void utils.pipeline.settings.messageTemplates.list.invalidate();
    onOpenChange(false);
  };
  const save = trpc.pipeline.settings.messageTemplates.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      refresh();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  useEscapeClose(open, () => onOpenChange(false));
  const active = trpc.pipeline.settings.messageTemplates.setActive.useMutation({
    onSuccess: refresh,
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        width="lg"
        title={template ? t('editTitle', { name: template.name }) : t('newTitle')}
        footer={
          <>
            {template && (
              <Button
                variant="ghost"
                onClick={() => active.mutate({ id: template.id, active: !template.active })}
              >
                {template.active ? t('deactivate') : t('activate')}
              </Button>
            )}
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={
                name.trim().length < 2 ||
                body.trim().length === 0 ||
                (channel === 'email' && subject.trim().length === 0)
              }
              onClick={() =>
                save.mutate({
                  id: template?.id ?? null,
                  template: {
                    name: name.trim(),
                    channel,
                    purpose: purpose as 'general',
                    subject: channel === 'email' ? subject.trim() : null,
                    body: body.trim(),
                  },
                })
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('name')} required>
            <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('channel')}>
              <Select
                aria-label={t('channel')}
                value={channel}
                onValueChange={(v) => setChannel(v as 'email')}
                options={messageChannels.map((c) => ({ value: c, label: tm(`channel.${c}`) }))}
              />
            </Field>
            <Field label={t('purpose')}>
              <Select
                aria-label={t('purpose')}
                value={purpose}
                onValueChange={setPurpose}
                options={messagePurposes.map((p) => ({ value: p, label: t(`purposes.${p}`) }))}
              />
            </Field>
          </div>
          {channel === 'email' && (
            <Field label={t('subject')} required>
              <Input value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
            </Field>
          )}
          <Field label={t('body')} required hint={channel === 'sms' ? t('smsHint') : undefined}>
            <Textarea
              rows={8}
              value={body}
              maxLength={channel === 'sms' ? 480 : 5000}
              onChange={(e) => setBody(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-1.5" aria-label={t('insert')}>
            {mergeFields.map((f) => (
              <Button
                key={f}
                size="sm"
                variant="ghost"
                onClick={() => setBody((b) => `${b}{{${f}}}`)}
              >
                {`{{${f}}}`}
              </Button>
            ))}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ── candidate status labels ──────────────────────────────────────────────────────────────────────

function StatusMap() {
  const t = useTranslations('pipeline.settings.status');
  const tk = useTranslations('pipeline.kind');
  const tcs = useTranslations('pipeline.candidateStatus');
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const query = trpc.pipeline.settings.statusMap.get.useQuery(undefined, { retry: false });
  // Only what the person changed; shown on top of the saved labels, never on top of defaults.
  const [edits, setEdits] = useState<Partial<StatusLabels>>({});
  const values = candidateStatusForm(query.data, edits);
  const save = trpc.pipeline.settings.statusMap.set.useMutation({
    onSuccess: (_result, written) => {
      toast({ title: t('saved'), tone: 'positive' });
      // What was written goes into the cache before the edits are cleared (same render), so the form
      // never falls back to the labels from before this save while the refetch is on its way.
      utils.pipeline.settings.statusMap.get.setData(undefined, (saved) =>
        statusAfterSave(saved, written),
      );
      setEdits({});
      void utils.pipeline.settings.statusMap.get.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <RecordSection title={t('title')} subtitle={t('subtitle')} className="max-w-3xl">
      {query.isError && !query.isLoadingError && <LoadError query={query} />}
      {query.isLoadingError ? (
        <LoadError query={query} />
      ) : !values ? (
        <Skeleton className="h-48" />
      ) : (
        <ul className="flex flex-col divide-y divide-border" data-testid="status-map">
          {stageKinds.map((kind) => (
            <li key={kind} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1 text-callout">{tk(kind)}</span>
              <div className="w-56">
                <Select
                  aria-label={t('showAs', { kind: tk(kind) })}
                  value={values[kind]}
                  onValueChange={(v) => setEdits((d) => ({ ...d, [kind]: v }))}
                  options={candidateStatusKeys.map((k) => ({ value: k, label: tcs(k) }))}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end">
        <Button
          variant="primary"
          loading={save.isPending}
          disabled={!values}
          onClick={() => {
            // Never from a form whose saved labels did not load: that would write defaults over them.
            if (!values) return;
            save.mutate(values as Record<StageKind, never>);
          }}
        >
          {t('save')}
        </Button>
      </div>
    </RecordSection>
  );
}

// ── resume reading and retention ─────────────────────────────────────────────────────────────────

function Organisation() {
  const t = useTranslations('pipeline.settings.extraction');
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const query = trpc.pipeline.settings.organisation.get.useQuery(undefined, { retry: false });
  const update = trpc.pipeline.settings.organisation.update.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.pipeline.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const [months, setMonths] = useState('');
  useEffect(() => {
    if (query.data)
      setMonths(
        query.data.poolRetentionMonths === null ? '' : String(query.data.poolRetentionMonths),
      );
  }, [query.data]);
  if (query.isLoading) return <Skeleton className="h-48" rounded="card" />;
  const d = query.data;
  if (!d) {
    // "No access" only when the server said so (FORBIDDEN / NOT_FOUND); any other failure says what
    // happened and offers a retry.
    return query.isError && loadErrorKind(query.error) !== 'noAccess' ? (
      <LoadError query={query} />
    ) : (
      <NoAccess />
    );
  }
  return (
    <div className="max-w-3xl">
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} />
        </div>
      )}
      <RecordSection title={t('title')} subtitle={t('subtitle')}>
        {d.availability === 'not_configured' && (
          <Banner tone="info" title={t('notConfigured')}>
            {t('notConfiguredBody')}
          </Banner>
        )}
        <div className="mt-4 flex flex-col gap-4">
          <Switch
            label={t('switch')}
            description={t('switchHint')}
            checked={d.extractionEnabled}
            disabled={!d.canManage || update.isPending}
            onCheckedChange={(on) => update.mutate({ extractionEnabled: on })}
          />
          {!d.canManage && <p className="text-caption text-text-2">{t('adminOnly')}</p>}
          <Banner tone="warning" title={t('consentTitle')}>
            {t('consentBody')}
          </Banner>
        </div>
      </RecordSection>
      <RecordSection title={t('retentionTitle')} subtitle={t('retentionSubtitle')}>
        <div className="flex items-end gap-3">
          <Field label={t('retentionMonths')} hint={t('retentionHint')} className="w-56">
            <Input
              inputMode="numeric"
              value={months}
              disabled={!d.canManage}
              onChange={(e) => setMonths(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
          <Button
            variant="primary"
            disabled={!d.canManage}
            loading={update.isPending}
            onClick={() =>
              update.mutate({ poolRetentionMonths: months === '' ? null : Number(months) })
            }
          >
            {t('saveRetention')}
          </Button>
        </div>
      </RecordSection>
    </div>
  );
}
