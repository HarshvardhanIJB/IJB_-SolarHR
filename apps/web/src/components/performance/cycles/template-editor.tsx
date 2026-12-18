'use client';

import {
  questionProblems,
  scaleProblems,
  type RatingStep,
  type TemplateQuestion,
} from '@solarhr/module-performance/client';
import {
  Banner,
  Button,
  Card,
  Checkbox,
  Combobox,
  Field,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';
import type { CycleOptions, TemplateView } from './model';

interface ScaleRow {
  value: string;
  label: string;
  description: string;
}

const scaleRowsOf = (scale: readonly RatingStep[]): ScaleRow[] =>
  scale.map((step) => ({
    value: String(step.value),
    label: step.label,
    description: step.description,
  }));

const numberOf = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

/**
 * One template of a draft cycle: a name, the grades it covers (none = the default for every other
 * grade), whether peers are named, the rating scale and the questions. It is checked here with the
 * same functions the server uses; the server's own refusal is shown as it comes.
 */
export function TemplateEditor({
  cycleId,
  template,
  base,
  options,
  takenGradeIds,
  onCancel,
  onSaved,
}: {
  cycleId: string;
  /** The template being edited; null for a new one. */
  template: TemplateView | null;
  /** A template to copy the questions and the scale from when the new one starts. */
  base: TemplateView | null;
  options: CycleOptions | undefined;
  /** Grades another template of the cycle already covers. */
  takenGradeIds: string[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('performanceCycles.templates');
  const errors = useTranslations('performance.errors');
  const common = useTranslations('performance.common');
  const errorText = useErrorText();
  const start = template ?? base;
  const [name, setName] = useState(template?.name ?? '');
  const [gradeIds, setGradeIds] = useState<string[]>(template?.gradeIds ?? []);
  const [peersNamed, setPeersNamed] = useState(start?.peersNamed ?? false);
  const [peersMin, setPeersMin] = useState(String(start?.peersMin ?? 2));
  const [peersMax, setPeersMax] = useState(String(start?.peersMax ?? 5));
  const [anonymousMin, setAnonymousMin] = useState(String(start?.anonymousMin ?? 3));
  const [scaleRows, setScaleRows] = useState<ScaleRow[]>(scaleRowsOf(start?.ratingScale ?? []));
  const [questions, setQuestions] = useState<TemplateQuestion[]>(
    start ? start.questions.map((q) => ({ ...q })) : [],
  );
  const [failure, setFailure] = useState<string | null>(null);

  const scale: RatingStep[] = scaleRows.map((row) => ({
    value: numberOf(row.value),
    label: row.label,
    description: row.description,
  }));
  const min = numberOf(peersMin);
  const max = numberOf(peersMax);
  const anonymous = numberOf(anonymousMin);
  const problems: string[] = [];
  if (name.trim().length < 2 || name.trim().length > 80) problems.push(errors('templateName'));
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < min || max > 10)
    problems.push(errors('templatePeers'));
  if (!peersNamed && (!Number.isInteger(anonymous) || anonymous < 2 || anonymous > 10))
    problems.push(errors('templateAnonymous'));
  for (const code of [...scaleProblems(scale), ...questionProblems(questions)])
    problems.push(errors(`template_${code}` as never));

  const save = trpc.performance.cycles.saveTemplate.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      onSaved();
    },
    onError: (error) => setFailure(errorText(error)),
  });

  const patchScale = (index: number, patch: Partial<ScaleRow>) =>
    setScaleRows((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const patchQuestion = (index: number, patch: Partial<TemplateQuestion>) =>
    setQuestions((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const addStep = () =>
    setScaleRows((rows) => {
      const last = rows[rows.length - 1];
      const next = last ? numberOf(last.value) + 1 : 1;
      return [
        ...rows,
        { value: Number.isFinite(next) ? String(next) : '', label: '', description: '' },
      ];
    });
  const addQuestion = () =>
    setQuestions((rows) => [
      ...rows,
      { key: '', section: 'self', prompt: '', kind: 'text', required: false },
    ]);

  const submit = () => {
    setFailure(null);
    save.mutate({
      cycleId,
      template: {
        ...(template ? { id: template.id } : {}),
        name: name.trim(),
        gradeIds,
        questions,
        ratingScale: scale,
        peersNamed,
        anonymousMin: peersNamed ? (start?.anonymousMin ?? 3) : anonymous,
        peersMin: min,
        peersMax: max,
      },
    });
  };

  const sectionOptions = [
    { value: 'self', label: t('sectionSelf') },
    { value: 'manager', label: t('sectionManager') },
    { value: 'peer', label: t('sectionPeer') },
  ];
  const kindOptions = [
    { value: 'text', label: t('kindText') },
    { value: 'rating', label: t('kindRating') },
  ];
  const gradeOptions = (options?.grades ?? [])
    .filter((g) => !takenGradeIds.includes(g.id))
    .map((g) => ({ value: g.id, label: g.label, hint: g.code }));

  return (
    <Card padding="lg" data-testid="template-editor">
      <h3 className="text-title-2">{template ? t('editorEdit') : t('editorNew')}</h3>
      <div className="mt-4 flex flex-col gap-8">
        {failure && <Banner tone="negative" title={failure} />}

        <div className="grid gap-4 md:grid-cols-2">
          <Field label={t('name')} hint={t('nameHint')} required>
            <Input
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              data-testid="template-name"
            />
          </Field>
          <div data-testid="template-grades">
            <Field label={t('gradesLabel')} hint={t('gradesHint')}>
              <Combobox
                multiple
                options={gradeOptions}
                value={gradeIds}
                onValueChange={setGradeIds}
                placeholder={t('gradesPlaceholder')}
              />
            </Field>
          </div>
        </div>

        <section className="flex flex-col gap-3" aria-labelledby="template-peers">
          <h4 id="template-peers" className="text-headline">
            {t('peersSection')}
          </h4>
          <SegmentedControl
            aria-label={t('peersVisibility')}
            value={peersNamed ? 'named' : 'anonymous'}
            onValueChange={(value) => setPeersNamed(value === 'named')}
            options={[
              { value: 'anonymous', label: t('peersAnonymous') },
              { value: 'named', label: t('peersNamed') },
            ]}
          />
          <p className="text-callout text-text-2" data-testid="template-peers-note">
            {peersNamed ? t('peersNamedHint') : t('peersAnonymousHint')}
          </p>
          <div className="grid max-w-sm grid-cols-2 gap-4">
            <Field label={t('peersMin')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                max={10}
                value={peersMin}
                onChange={(e) => setPeersMin(e.target.value)}
                data-testid="template-peers-min"
              />
            </Field>
            <Field label={t('peersMax')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                max={10}
                value={peersMax}
                onChange={(e) => setPeersMax(e.target.value)}
                data-testid="template-peers-max"
              />
            </Field>
            {!peersNamed && (
              <Field label={t('anonymousMin')} hint={t('anonymousMinHint')}>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={2}
                  max={10}
                  value={anonymousMin}
                  onChange={(ev) => setAnonymousMin(ev.target.value)}
                  data-testid="template-anonymous-min"
                />
              </Field>
            )}
          </div>
        </section>

        <section
          className="flex flex-col gap-3"
          aria-labelledby="template-scale"
          data-testid="template-scale"
        >
          <div>
            <h4 id="template-scale" className="text-headline">
              {t('scaleSection')}
            </h4>
            <p className="text-callout text-text-2">{t('scaleHint')}</p>
          </div>
          <ul className="flex flex-col gap-3">
            {scaleRows.map((row, index) => (
              <li key={index}>
                <Card padding="sm" data-testid="scale-row">
                  <div className="grid gap-3 sm:grid-cols-[88px_minmax(0,1fr)_auto]">
                    <Field label={t('scaleValue')}>
                      <Input
                        type="number"
                        inputMode="numeric"
                        value={row.value}
                        onChange={(e) => patchScale(index, { value: e.target.value })}
                        data-testid="scale-value"
                      />
                    </Field>
                    <Field label={t('scaleLabel')}>
                      <Input
                        value={row.label}
                        maxLength={60}
                        onChange={(e) => patchScale(index, { label: e.target.value })}
                        data-testid="scale-label"
                      />
                    </Field>
                    <div className="flex items-end justify-end">
                      <IconButton
                        label={t('removeStep', { number: index + 1 })}
                        icon={<Trash2 />}
                        onClick={() => setScaleRows((rows) => rows.filter((_, i) => i !== index))}
                      />
                    </div>
                  </div>
                  <div className="mt-3">
                    <Field label={t('scaleDescription')}>
                      <Input
                        value={row.description}
                        maxLength={300}
                        onChange={(e) => patchScale(index, { description: e.target.value })}
                      />
                    </Field>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
          <div>
            <Button
              size="sm"
              leading={<Plus />}
              disabled={scaleRows.length >= 10}
              onClick={addStep}
              data-testid="add-step"
            >
              {t('addStep')}
            </Button>
          </div>
        </section>

        <section
          className="flex flex-col gap-3"
          aria-labelledby="template-questions"
          data-testid="template-questions"
        >
          <div>
            <h4 id="template-questions" className="text-headline">
              {t('questionsSection')}
            </h4>
            <p className="text-callout text-text-2">{t('questionsHint')}</p>
          </div>
          <ul className="flex flex-col gap-3">
            {questions.map((q, index) => (
              <li key={index}>
                <Card padding="sm" data-testid="question-row">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <span className="text-callout font-medium">
                      {t('questionNumber', { number: index + 1 })}
                    </span>
                    <IconButton
                      label={t('removeQuestion', { number: index + 1 })}
                      icon={<Trash2 />}
                      size="sm"
                      onClick={() => setQuestions((rows) => rows.filter((_, i) => i !== index))}
                    />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label={t('questionKey')} hint={t('questionKeyHint')}>
                      <Input
                        value={q.key}
                        maxLength={41}
                        onChange={(e) => patchQuestion(index, { key: e.target.value })}
                        data-testid="question-key"
                      />
                    </Field>
                    <Field label={t('questionSection')}>
                      <Select
                        options={sectionOptions}
                        value={q.section}
                        onValueChange={(value) =>
                          patchQuestion(index, { section: value as TemplateQuestion['section'] })
                        }
                      />
                    </Field>
                    <Field label={t('questionKind')}>
                      <Select
                        options={kindOptions}
                        value={q.kind}
                        onValueChange={(value) =>
                          patchQuestion(index, { kind: value as TemplateQuestion['kind'] })
                        }
                      />
                    </Field>
                  </div>
                  <div className="mt-3 flex flex-col gap-3">
                    <Field label={t('questionPrompt')}>
                      <Textarea
                        rows={2}
                        maxLength={500}
                        value={q.prompt}
                        onChange={(e) => patchQuestion(index, { prompt: e.target.value })}
                        data-testid="question-prompt"
                      />
                    </Field>
                    <Checkbox
                      label={t('questionRequired')}
                      checked={q.required}
                      onCheckedChange={(checked) =>
                        patchQuestion(index, { required: checked === true })
                      }
                    />
                  </div>
                </Card>
              </li>
            ))}
          </ul>
          <div>
            <Button size="sm" leading={<Plus />} onClick={addQuestion} data-testid="add-question">
              {t('addQuestion')}
            </Button>
          </div>
        </section>

        {problems.length > 0 && (
          <div
            className="rounded-card bg-warning-soft px-4 py-3 text-callout"
            role="status"
            data-testid="template-problems"
          >
            <p className="font-medium">{t('problems')}</p>
            <ul className="mt-1 list-disc pl-5">
              {problems.map((message, index) => (
                <li key={index}>{message}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onCancel}>{common('cancel')}</Button>
          <Button
            loading={save.isPending}
            disabled={problems.length > 0}
            onClick={submit}
            data-testid="save-template"
          >
            {t('save')}
          </Button>
        </div>
      </div>
    </Card>
  );
}
