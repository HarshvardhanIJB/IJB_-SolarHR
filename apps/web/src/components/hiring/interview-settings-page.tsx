'use client';

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  IconButton,
  Input,
  Page,
  PageHeader,
  Select,
  SegmentedControl,
  Skeleton,
  Switch,
  Textarea,
  Combobox,
  toast,
} from '@solarhr/ui';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  ModeBadge,
  useCan,
  useInterviewErrorText,
  type Mode,
  type RouterOutputs,
} from './interviews-hooks';
import { NoAccess } from './no-access';
import { HiringSectionNav } from './section-nav';
import { referencesAfterSave, referencesOrganisation } from './settings-forms';
import { LoadError } from '../load-error';
import { RecordSection } from '../org/record-section';

type Round = RouterOutputs['interviews']['rounds']['list'][number];
type Template = RouterOutputs['interviews']['templates']['list']['templates'][number];
type Question = RouterOutputs['interviews']['screening']['list'][number];

const ORG = '__org__';
type Tab = 'rounds' | 'scorecards' | 'screening' | 'references';

/** Hiring → Interview settings: rounds, scorecard templates, screening questions and how many references a decision needs. */
export function InterviewSettingsPage() {
  const t = useTranslations('interviews.settings');
  const { can, ready } = useCan();
  const [tab, setTab] = useState<Tab>('rounds');
  if (ready && !can('recruitment.interview.settings')) {
    return (
      <Page>
        <NoAccess />
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<HiringSectionNav inHeader />}
      />
      <div className="scrollbar-none -mx-1 mb-5 max-w-full overflow-x-auto px-1">
        <SegmentedControl
          aria-label={t('sections')}
          value={tab}
          onValueChange={setTab}
          options={(['rounds', 'scorecards', 'screening', 'references'] as const).map((v) => ({
            value: v,
            label: t(`tabs.${v}`),
          }))}
        />
      </div>
      {tab === 'rounds' && <RoundsSection />}
      {tab === 'scorecards' && <ScorecardsSection />}
      {tab === 'screening' && <ScreeningSection />}
      {tab === 'references' && <ReferencesSection />}
    </Page>
  );
}

/** Openings for the pickers: the organisation's own defaults come first. */
function useOpeningOptions() {
  const t = useTranslations('interviews.settings');
  const openings = trpc.hiring.openings.list.useQuery(undefined, { retry: false });
  return [
    { value: ORG, label: t('orgDefaults') },
    ...(openings.data ?? []).map((o) => ({ value: o.id, label: o.publicTitle })),
  ];
}

// ── rounds ───────────────────────────────────────────────────────────────────────────────────────

function RoundsSection() {
  const t = useTranslations('interviews.settings.rounds');
  const ts = useTranslations('interviews.settings');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const options = useOpeningOptions();
  const [scope, setScope] = useState(ORG);
  const [editing, setEditing] = useState<Round | 'new' | null>(null);
  const rounds = trpc.interviews.rounds.list.useQuery(
    { openingId: scope === ORG ? null : scope, all: true },
    { retry: false },
  );
  const refresh = () => void utils.interviews.rounds.invalidate();
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const move = trpc.interviews.rounds.move.useMutation({ onSuccess: refresh, onError });
  const active = trpc.interviews.rounds.setActive.useMutation({ onSuccess: refresh, onError });
  return (
    <RecordSection
      data-testid="rounds-settings"
      title={t('title')}
      subtitle={t('subtitle')}
      action={
        <Button leading={<Plus />} onClick={() => setEditing('new')}>
          {t('add')}
        </Button>
      }
    >
      <div className="mb-4 max-w-sm">
        <Field label={ts('scope')}>
          <Combobox
            value={scope}
            onValueChange={(v) => setScope(v ?? ORG)}
            options={options}
            aria-label={ts('scope')}
          />
        </Field>
      </div>
      {/* A refresh that failed keeps the rounds on screen, with the error above them. */}
      {rounds.isError && !rounds.isLoadingError && <LoadError query={rounds} />}
      {rounds.isLoadingError ? (
        <LoadError query={rounds} />
      ) : rounds.isLoading ? (
        <Skeleton className="h-24" />
      ) : (rounds.data?.length ?? 0) === 0 ? (
        <EmptyState compact title={t('emptyTitle')} description={t('emptyBody')} />
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {rounds.data!.map((r, index) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
              data-testid="round-row"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{r.name}</span>
                <span className="block text-callout text-text-2">
                  {t('minutes', { value: r.durationMinutes })}
                </span>
              </span>
              <ModeBadge mode={r.mode} />
              {!r.active && <Badge tone="neutral">{t('off')}</Badge>}
              <IconButton
                size="sm"
                label={t('moveUp')}
                icon={<ArrowUp />}
                disabled={index === 0}
                onClick={() => move.mutate({ id: r.id, direction: 'up' })}
              />
              <IconButton
                size="sm"
                label={t('moveDown')}
                icon={<ArrowDown />}
                disabled={index === rounds.data!.length - 1}
                onClick={() => move.mutate({ id: r.id, direction: 'down' })}
              />
              <Switch
                checked={r.active}
                onCheckedChange={(on) => active.mutate({ id: r.id, active: on })}
                aria-label={t('active', { name: r.name })}
              />
              <Button size="sm" onClick={() => setEditing(r)}>
                {t('edit')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <RoundDialog
        value={editing}
        openingId={scope === ORG ? null : scope}
        onClose={() => setEditing(null)}
      />
    </RecordSection>
  );
}

function RoundDialog({
  value,
  openingId,
  onClose,
}: {
  value: Round | 'new' | null;
  openingId: string | null;
  onClose: () => void;
}) {
  const t = useTranslations('interviews.settings.rounds');
  const tm = useTranslations('interviews.mode');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const templates = trpc.interviews.templates.list.useQuery(undefined, {
    enabled: value !== null,
    retry: false,
  });
  const [name, setName] = useState('');
  const [minutes, setMinutes] = useState('45');
  const [mode, setMode] = useState<Mode>('video');
  const [template, setTemplate] = useState('');
  useEffect(() => {
    if (value === null) return;
    if (value === 'new') {
      setName('');
      setMinutes('45');
      setMode('video');
      setTemplate('');
    } else {
      setName(value.name);
      setMinutes(String(value.durationMinutes));
      setMode(value.mode);
      setTemplate(value.scorecardTemplateId ?? '');
    }
  }, [value]);
  const save = trpc.interviews.rounds.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.interviews.rounds.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={value !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={value === 'new' ? t('addTitle') : t('editTitle')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={name.trim().length < 2 || Number(minutes) < 10}
              onClick={() =>
                save.mutate({
                  id: value === 'new' || value === null ? null : value.id,
                  round: {
                    openingId,
                    name: name.trim(),
                    durationMinutes: Number(minutes),
                    mode,
                    ...(template ? { scorecardTemplateId: template } : {}),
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
          <Field label={t('duration')} required>
            <Input
              type="number"
              inputMode="numeric"
              min={10}
              max={480}
              step={5}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
          </Field>
          <Field label={t('mode')} required>
            <SegmentedControl
              aria-label={t('mode')}
              value={mode}
              onValueChange={setMode}
              options={(['in_person', 'video', 'phone'] as const).map((m) => ({
                value: m,
                label: tm(m),
              }))}
            />
          </Field>
          <Field label={t('scorecard')} hint={t('scorecardHint')} optionalLabel={tc('optional')}>
            <Select
              aria-label={t('scorecard')}
              value={template}
              onValueChange={setTemplate}
              placeholder={t('scorecardAuto')}
              options={(templates.data?.templates ?? [])
                .filter((x) => x.active)
                .map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── scorecards ───────────────────────────────────────────────────────────────────────────────────

function ScorecardsSection() {
  const t = useTranslations('interviews.settings.scorecards');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const q = trpc.interviews.templates.list.useQuery(undefined, { retry: false });
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const active = trpc.interviews.templates.setActive.useMutation({
    onSuccess: () => void utils.interviews.templates.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <RecordSection
      data-testid="scorecard-settings"
      title={t('title')}
      subtitle={t('subtitle')}
      action={
        <Button leading={<Plus />} onClick={() => setEditing('new')}>
          {t('add')}
        </Button>
      }
    >
      {q.isError && <LoadError query={q} />}
      {q.isLoading ? (
        <Skeleton className="h-24" />
      ) : q.isLoadingError ? null : (
        <ul className="flex flex-col divide-y divide-border">
          {(q.data?.templates ?? []).map((x) => (
            <li
              key={x.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
              data-testid="template-row"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{x.name}</span>
                <span className="block text-callout text-text-2">
                  {t('summary', { count: x.competencies.length, min: x.scaleMin, max: x.scaleMax })}
                  {x.gradeIds.length + x.designationIds.length > 0
                    ? ` · ${t('chosenFor', { count: x.gradeIds.length + x.designationIds.length })}`
                    : ''}
                </span>
              </span>
              {x.isDefault && (
                <Badge tone="accent" icon={false}>
                  {t('default')}
                </Badge>
              )}
              {!x.active && <Badge tone="neutral">{t('off')}</Badge>}
              <Switch
                checked={x.active}
                onCheckedChange={(on) => active.mutate({ id: x.id, active: on })}
                aria-label={t('active', { name: x.name })}
              />
              <Button size="sm" onClick={() => setEditing(x)}>
                {t('edit')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <TemplateDialog
        value={editing}
        grades={q.data?.grades ?? []}
        designations={q.data?.designations ?? []}
        onClose={() => setEditing(null)}
      />
    </RecordSection>
  );
}

interface CompetencyDraft {
  key?: string;
  name: string;
  description: string;
}

function TemplateDialog({
  value,
  grades,
  designations,
  onClose,
}: {
  value: Template | 'new' | null;
  grades: { id: string; name: string }[];
  designations: { id: string; name: string }[];
  onClose: () => void;
}) {
  const t = useTranslations('interviews.settings.scorecards');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [max, setMax] = useState('5');
  const [labels, setLabels] = useState<string[]>([]);
  const [competencies, setCompetencies] = useState<CompetencyDraft[]>([]);
  const [gradeIds, setGradeIds] = useState<string[]>([]);
  const [designationIds, setDesignationIds] = useState<string[]>([]);
  useEffect(() => {
    if (value === null) return;
    if (value === 'new') {
      setName('');
      setDescription('');
      setIsDefault(false);
      setMax('5');
      setLabels([
        'Poor',
        'Below expectations',
        'Meets expectations',
        'Exceeds expectations',
        'Outstanding',
      ]);
      setCompetencies([{ name: '', description: '' }]);
      setGradeIds([]);
      setDesignationIds([]);
    } else {
      setName(value.name);
      setDescription(value.description ?? '');
      setIsDefault(value.isDefault);
      setMax(String(value.scaleMax));
      setLabels(value.scaleLabels);
      setCompetencies(value.competencies.map((c) => ({ ...c })));
      setGradeIds(value.gradeIds);
      setDesignationIds(value.designationIds);
    }
  }, [value]);
  const levels = Math.max(2, Number(max) || 5);
  // Labels follow the scale: one per level.
  const shown = Array.from({ length: levels }, (_, k) => labels[k] ?? '');
  const save = trpc.interviews.templates.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.interviews.templates.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const valid =
    name.trim().length >= 2 &&
    competencies.length > 0 &&
    competencies.every((c) => c.name.trim().length >= 2) &&
    shown.every((l) => l.trim());
  const setC = (i: number, patch: Partial<CompetencyDraft>) =>
    setCompetencies((list) => list.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  return (
    <Dialog open={value !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={value === 'new' ? t('addTitle') : t('editTitle')}
        description={t('editBody')}
        size="lg"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={!valid}
              onClick={() =>
                save.mutate({
                  id: value === 'new' || value === null ? null : value.id,
                  template: {
                    name: name.trim(),
                    ...(description.trim() ? { description: description.trim() } : {}),
                    isDefault,
                    scaleMin: 1,
                    scaleMax: levels,
                    scaleLabels: shown.map((l) => l.trim()),
                    competencies: competencies.map((c) => ({
                      ...(c.key ? { key: c.key } : {}),
                      name: c.name.trim(),
                      description: c.description.trim(),
                    })),
                    gradeIds,
                    designationIds,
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
          <Field label={t('description')} optionalLabel={tc('optional')}>
            <Input
              value={description}
              maxLength={300}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          <Field label={t('scale')} hint={t('scaleHint')}>
            <Select
              aria-label={t('scale')}
              value={max}
              onValueChange={(v) => setMax(v)}
              options={[3, 4, 5, 6, 7].map((n) => ({
                value: String(n),
                label: t('points', { count: n }),
              }))}
            />
          </Field>
          <fieldset className="flex flex-col gap-2 border-0 p-0">
            <legend className="mb-1 text-callout font-medium">{t('labels')}</legend>
            {shown.map((label, k) => (
              <Input
                key={k}
                aria-label={t('labelFor', { level: k + 1 })}
                leading={<span className="num text-callout">{k + 1}</span>}
                value={label}
                maxLength={30}
                onChange={(e) => setLabels(shown.map((l, i) => (i === k ? e.target.value : l)))}
              />
            ))}
          </fieldset>
          <fieldset className="flex flex-col gap-3 border-0 p-0">
            <legend className="mb-1 text-callout font-medium">{t('competencies')}</legend>
            {competencies.map((c, i) => (
              <div
                key={c.key ?? `new-${i}`}
                className="grid gap-2 rounded-control border border-border p-3 sm:grid-cols-[1fr_2fr_auto]"
              >
                <Input
                  aria-label={t('competencyName', { n: i + 1 })}
                  placeholder={t('competencyName', { n: i + 1 })}
                  value={c.name}
                  maxLength={60}
                  onChange={(e) => setC(i, { name: e.target.value })}
                />
                <Textarea
                  aria-label={t('competencyDescription', { n: i + 1 })}
                  placeholder={t('competencyDescription', { n: i + 1 })}
                  rows={2}
                  maxLength={300}
                  value={c.description}
                  onChange={(e) => setC(i, { description: e.target.value })}
                />
                <IconButton
                  size="sm"
                  label={t('removeCompetency', { n: i + 1 })}
                  icon={<Trash2 />}
                  disabled={competencies.length === 1}
                  onClick={() => setCompetencies((list) => list.filter((_, k) => k !== i))}
                />
              </div>
            ))}
            <div>
              <Button
                size="sm"
                leading={<Plus />}
                disabled={competencies.length >= 12}
                onClick={() => setCompetencies((list) => [...list, { name: '', description: '' }])}
              >
                {t('addCompetency')}
              </Button>
            </div>
          </fieldset>
          <Field label={t('forGrades')} hint={t('forHint')} optionalLabel={tc('optional')}>
            <Combobox
              multiple
              value={gradeIds}
              onValueChange={setGradeIds}
              options={grades.map((g) => ({ value: g.id, label: g.name }))}
              aria-label={t('forGrades')}
            />
          </Field>
          <Field label={t('forDesignations')} optionalLabel={tc('optional')}>
            <Combobox
              multiple
              value={designationIds}
              onValueChange={setDesignationIds}
              options={designations.map((g) => ({ value: g.id, label: g.name }))}
              aria-label={t('forDesignations')}
            />
          </Field>
          <Switch
            checked={isDefault}
            onCheckedChange={setIsDefault}
            label={t('makeDefault')}
            description={t('makeDefaultHint')}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── screening questions ──────────────────────────────────────────────────────────────────────────

interface QuestionDraft {
  key?: string;
  text: string;
  kind: 'text' | 'choice' | 'number' | 'yes_no';
  options: string;
  required: boolean;
  knock: boolean;
  accept: string[];
  min: string;
  max: string;
}

const toDraft = (q: Question): QuestionDraft => ({
  key: q.key,
  text: q.text,
  kind: q.kind,
  options: q.options.join('\n'),
  required: q.required,
  knock: q.knockout !== null,
  accept: q.knockout?.accept ?? [],
  min: q.knockout?.min !== undefined ? String(q.knockout.min) : '',
  max: q.knockout?.max !== undefined ? String(q.knockout.max) : '',
});

function ScreeningSection() {
  const t = useTranslations('interviews.settings.screening');
  const tk = useTranslations('interviews.settings.screening.kind');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const openings = trpc.hiring.openings.list.useQuery(undefined, { retry: false });
  const [openingId, setOpeningId] = useState<string | null>(null);
  const questions = trpc.interviews.screening.list.useQuery(
    { openingId: openingId ?? '' },
    { enabled: Boolean(openingId), retry: false },
  );
  const [draft, setDraft] = useState<QuestionDraft[]>([]);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (questions.data) {
      setDraft(questions.data.map(toDraft));
      setDirty(false);
    }
  }, [questions.data]);
  const save = trpc.interviews.screening.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.interviews.screening.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const set = (i: number, patch: Partial<QuestionDraft>) => {
    setDirty(true);
    setDraft((list) => list.map((q, k) => (k === i ? { ...q, ...patch } : q)));
  };
  const choices = (q: QuestionDraft) =>
    q.kind === 'yes_no'
      ? ['yes', 'no']
      : q.options
          .split('\n')
          .map((o) => o.trim())
          .filter(Boolean);
  const body = draft.map((q) => ({
    ...(q.key ? { key: q.key } : {}),
    text: q.text.trim(),
    kind: q.kind,
    options: q.kind === 'choice' ? choices(q) : [],
    required: q.required,
    knockout:
      !q.knock || q.kind === 'text'
        ? null
        : q.kind === 'number'
          ? {
              ...(q.min !== '' ? { min: Number(q.min) } : {}),
              ...(q.max !== '' ? { max: Number(q.max) } : {}),
            }
          : { accept: q.accept },
  }));
  return (
    <RecordSection data-testid="screening-settings" title={t('title')} subtitle={t('subtitle')}>
      <div className="mb-4 max-w-sm">
        <Field label={t('opening')}>
          <Combobox
            value={openingId}
            onValueChange={setOpeningId}
            placeholder={t('openingPlaceholder')}
            options={(openings.data ?? []).map((o) => ({ value: o.id, label: o.publicTitle }))}
            aria-label={t('opening')}
          />
        </Field>
      </div>
      {!openingId ? (
        <p className="text-callout text-text-2">{t('pick')}</p>
      ) : questions.isLoadingError ? (
        <LoadError query={questions} />
      ) : questions.isLoading ? (
        <Skeleton className="h-24" />
      ) : (
        <div className="flex flex-col gap-4">
          {questions.isError && <LoadError query={questions} />}
          {draft.length === 0 && <p className="text-callout text-text-2">{t('none')}</p>}
          {draft.map((q, i) => (
            <div
              key={q.key ?? `new-${i}`}
              className="flex flex-col gap-3 rounded-card border border-border p-4"
              data-testid="question-row"
            >
              <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                <Field label={t('text')} required>
                  <Input
                    value={q.text}
                    maxLength={300}
                    onChange={(e) => set(i, { text: e.target.value })}
                  />
                </Field>
                <Field label={t('kindLabel')} required>
                  <Select
                    aria-label={t('kindLabel')}
                    value={q.kind}
                    onValueChange={(v) =>
                      set(i, {
                        kind: v as QuestionDraft['kind'],
                        accept: [],
                        knock: v === 'text' ? false : q.knock,
                      })
                    }
                    options={(['yes_no', 'choice', 'number', 'text'] as const).map((k) => ({
                      value: k,
                      label: tk(k),
                    }))}
                  />
                </Field>
              </div>
              {q.kind === 'choice' && (
                <Field label={t('options')} hint={t('optionsHint')} required>
                  <Textarea
                    rows={3}
                    value={q.options}
                    onChange={(e) =>
                      set(i, {
                        options: e.target.value,
                        accept: q.accept.filter((a) =>
                          e.target.value
                            .split('\n')
                            .map((o) => o.trim())
                            .includes(a),
                        ),
                      })
                    }
                  />
                </Field>
              )}
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                <Switch
                  checked={q.required}
                  onCheckedChange={(on) => set(i, { required: on })}
                  label={t('required')}
                />
                {q.kind !== 'text' && (
                  <Switch
                    checked={q.knock}
                    onCheckedChange={(on) => set(i, { knock: on })}
                    label={t('knockout')}
                  />
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  leading={<Trash2 />}
                  onClick={() => {
                    setDirty(true);
                    setDraft((list) => list.filter((_, k) => k !== i));
                  }}
                >
                  {t('remove')}
                </Button>
              </div>
              {q.knock && q.kind === 'number' && (
                <div className="grid max-w-md grid-cols-2 gap-3">
                  <Field label={t('min')} optionalLabel={tc('optional')}>
                    <Input
                      inputMode="decimal"
                      value={q.min}
                      onChange={(e) => set(i, { min: e.target.value })}
                    />
                  </Field>
                  <Field label={t('max')} optionalLabel={tc('optional')}>
                    <Input
                      inputMode="decimal"
                      value={q.max}
                      onChange={(e) => set(i, { max: e.target.value })}
                    />
                  </Field>
                </div>
              )}
              {q.knock && (q.kind === 'yes_no' || q.kind === 'choice') && (
                <Field label={t('accept')} hint={t('acceptHint')}>
                  <Combobox
                    multiple
                    value={q.accept}
                    onValueChange={(v) => set(i, { accept: v })}
                    options={choices(q).map((o) => ({
                      value: o,
                      label: q.kind === 'yes_no' ? tk(o as 'text') : o,
                    }))}
                    aria-label={t('accept')}
                  />
                </Field>
              )}
              {q.knock && <p className="text-callout text-text-2">{t('flagOnly')}</p>}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <Button
              leading={<Plus />}
              disabled={draft.length >= 12}
              onClick={() => {
                setDirty(true);
                setDraft((list) => [
                  ...list,
                  {
                    text: '',
                    kind: 'yes_no',
                    options: '',
                    required: false,
                    knock: false,
                    accept: [],
                    min: '',
                    max: '',
                  },
                ]);
              }}
            >
              {t('add')}
            </Button>
            <Button
              variant="primary"
              className="ml-auto"
              loading={save.isPending}
              disabled={!dirty || draft.some((q) => q.text.trim().length < 3)}
              onClick={() => openingId && save.mutate({ openingId, questions: body })}
            >
              {t('save')}
            </Button>
          </div>
        </div>
      )}
    </RecordSection>
  );
}

// ── references needed ────────────────────────────────────────────────────────────────────────────

function ReferencesSection() {
  const t = useTranslations('interviews.settings.references');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const settings = trpc.interviews.checks.settings.get.useQuery(undefined, { retry: false });
  const openings = trpc.hiring.openings.list.useQuery(undefined, { retry: false });
  // The person's change only; the saved count shows until then, never a default in its place.
  const [orgEdit, setOrg] = useState<string | null>(null);
  const org = referencesOrganisation(settings.data, orgEdit);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [count, setCount] = useState('1');
  const set = trpc.interviews.checks.settings.set.useMutation({
    onSuccess: (_result, written) => {
      // The saved count goes into the cache before the edit is cleared (same render), so the field
      // never shows the count from before this save while the refetch is on its way.
      utils.interviews.checks.settings.get.setData(undefined, (settings) =>
        referencesAfterSave(settings, written),
      );
      setOrg(null);
      toast({ title: t('saved'), tone: 'positive' });
      void utils.interviews.checks.settings.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const numbers = [0, 1, 2, 3, 4, 5].map((n) => ({
    value: String(n),
    label: t('count', { count: n }),
  }));
  return (
    <RecordSection data-testid="reference-settings" title={t('title')} subtitle={t('subtitle')}>
      {settings.isError && !settings.isLoadingError && <LoadError query={settings} />}
      {settings.isLoadingError ? (
        <LoadError query={settings} />
      ) : !settings.data ? (
        <Skeleton className="h-24" />
      ) : (
        <>
          <div className="flex max-w-md flex-col gap-4">
            <Field label={t('organisation')} hint={t('organisationHint')}>
              <div className="flex gap-2">
                <Select
                  aria-label={t('organisation')}
                  value={org ?? ''}
                  onValueChange={setOrg}
                  options={numbers}
                  className="flex-1"
                />
                <Button
                  variant="primary"
                  loading={set.isPending}
                  disabled={org === null}
                  onClick={() => {
                    // Never from a form whose saved count did not load: that would write a default over it.
                    if (org === null) return;
                    set.mutate({ openingId: null, referencesRequired: Number(org) });
                  }}
                >
                  {t('save')}
                </Button>
              </div>
            </Field>
          </div>
          <h3 className="mb-2 mt-6 text-headline">{t('perOpening')}</h3>
          <ul className="mb-4 flex flex-col divide-y divide-border">
            {(settings.data?.openings ?? []).map((o) => (
              <li key={o.openingId} className="flex flex-wrap items-center gap-3 py-2.5">
                <span className="min-w-0 flex-1 truncate">{o.title}</span>
                <Badge tone="neutral" icon={false}>
                  {t('count', { count: o.referencesRequired })}
                </Badge>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    set.mutate({ openingId: o.openingId, referencesRequired: 0, clear: true })
                  }
                >
                  {t('useDefault')}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="flex max-w-xl flex-wrap items-end gap-3">
        <Field label={t('opening')} className="min-w-56 flex-1">
          <Combobox
            value={openingId}
            onValueChange={setOpeningId}
            placeholder={t('openingPlaceholder')}
            options={(openings.data ?? []).map((o) => ({ value: o.id, label: o.publicTitle }))}
            aria-label={t('opening')}
          />
        </Field>
        <Field label={t('needed')} className="w-40">
          <Select
            aria-label={t('needed')}
            value={count}
            onValueChange={setCount}
            options={numbers}
          />
        </Field>
        <Button
          disabled={!openingId}
          loading={set.isPending}
          onClick={() => openingId && set.mutate({ openingId, referencesRequired: Number(count) })}
        >
          {t('setForOpening')}
        </Button>
      </div>
      <p className="mt-4 text-callout text-text-2">{t('note')}</p>
    </RecordSection>
  );
}
