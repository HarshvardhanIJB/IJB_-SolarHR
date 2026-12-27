'use client';

import {
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  DatePicker,
  Field,
  IconButton,
  Input,
  Select,
  Switch,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { AudiencePicker } from './audience-picker';
import { NOBODY, useErrorText, type SurveyDraft } from './hooks';
import { useAsk } from '../use-ask';

type Kind = SurveyDraft['questions'][number]['kind'];
type Repeats = 'none' | 'weekly' | 'fortnightly' | 'monthly' | 'quarterly';
type Attribute = 'department' | 'location' | 'grade_band' | 'tenure_band';

const KINDS: Kind[] = ['scale', 'single', 'multiple', 'text', 'nps'];
const REPEATS: Repeats[] = ['none', 'weekly', 'fortnightly', 'monthly', 'quarterly'];
const ATTRIBUTES: Attribute[] = ['department', 'location', 'grade_band', 'tenure_band'];

interface Question {
  key: number;
  id?: string | undefined;
  kind: Kind;
  prompt: string;
  options: string;
  required: boolean;
}

/** A starting set for a recommend pulse; the author edits it like any other. */
const PULSE: Omit<Question, 'key'>[] = [
  {
    kind: 'nps',
    prompt: 'How likely are you to recommend this company as a place to work?',
    options: '',
    required: true,
  },
  { kind: 'text', prompt: 'What is the main reason for your score?', options: '', required: false },
];

export function SurveyEditor({ survey, today }: { survey?: SurveyDraft; today: string }) {
  const t = useTranslations('engagement.editor');
  const ta = useTranslations('engagement.attribute');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  const options = trpc.engagement.surveys.audienceOptions.useQuery(undefined, { retry: false });
  const [title, setTitle] = useState(survey?.title ?? '');
  const [intro, setIntro] = useState(survey?.intro ?? '');
  const [anonymous, setAnonymous] = useState(survey?.anonymous ?? true);
  const [attributes, setAttributes] = useState<string[]>(survey?.groupAttributes ?? ['department']);
  const [audience, setAudience] = useState(survey?.audience ?? NOBODY);
  const [opensOn, setOpensOn] = useState(survey?.opensOn ?? today);
  const [closesOn, setClosesOn] = useState<string | null>(survey?.closesOn ?? null);
  const [repeats, setRepeats] = useState<Repeats>((survey?.repeats as Repeats) ?? 'none');
  const [questions, setQuestions] = useState<Question[]>(
    survey
      ? survey.questions.map((q, key) => ({ ...q, key, options: q.options.join('\n') }))
      : [{ key: 0, kind: 'scale', prompt: '', options: '', required: true }],
  );
  const [confirming, setConfirming] = useState(false);
  const replacing = useAsk<true>();
  const removing = useAsk<{ key: number; number: number }>();

  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const create = trpc.engagement.surveys.create.useMutation({ onError: fail });
  const update = trpc.engagement.surveys.update.useMutation({ onError: fail });
  const publish = trpc.engagement.surveys.publish.useMutation({ onError: fail });
  const busy = create.isPending || update.isPending || publish.isPending;

  const input = () => ({
    title,
    intro,
    anonymous,
    groupAttributes: attributes as Attribute[],
    audience,
    opensOn,
    closesOn: closesOn ?? '',
    repeats,
    questions: questions.map((q) => ({
      ...(q.id ? { id: q.id } : {}),
      kind: q.kind,
      prompt: q.prompt,
      options: q.options
        .split('\n')
        .map((o) => o.trim())
        .filter(Boolean),
      required: q.required,
    })),
  });
  const complete =
    title.trim() !== '' && closesOn !== null && questions.every((q) => q.prompt.trim());

  /** Saves the draft and returns its id. */
  const save = async () => {
    const saved = survey
      ? await update.mutateAsync({ id: survey.id, survey: input() })
      : await create.mutateAsync(input());
    await utils.engagement.surveys.invalidate();
    return saved.id;
  };
  const onSave = () =>
    void save()
      .then((id) => {
        toast({ title: t('save'), tone: 'positive' });
        if (!survey) router.replace(`/staff/surveys/manage/${id}`);
      })
      .catch(() => undefined);
  const onPublish = () =>
    void save()
      .then(async (id) => {
        const { status } = await publish.mutateAsync({ id });
        toast({ title: t(status === 'open' ? 'published' : 'scheduled'), tone: 'positive' });
        await utils.engagement.surveys.invalidate();
        router.push('/staff/surveys/manage');
      })
      .catch(() => undefined);

  const change = (key: number, patch: Partial<Question>) =>
    setQuestions((qs) => qs.map((q) => (q.key === key ? { ...q, ...patch } : q)));
  const nextKey = () => Math.max(0, ...questions.map((q) => q.key)) + 1;
  const typed = (q: Question) => q.prompt.trim() !== '' || q.options.trim() !== '';
  const applyPulse = () => setQuestions(PULSE.map((q, key) => ({ ...q, key })));
  const drop = (key: number) => setQuestions((qs) => qs.filter((x) => x.key !== key));

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-col gap-4">
        <Field label={t('title')} required>
          <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label={t('intro')}>
          <Textarea value={intro} maxLength={1000} onChange={(e) => setIntro(e.target.value)} />
        </Field>
        <Switch
          label={t('anonymous')}
          description={t('anonymousHint')}
          checked={anonymous}
          onCheckedChange={setAnonymous}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="text-callout font-medium">{t('attributes')}</legend>
          <p className="text-callout text-text-2">{t('attributesHint')}</p>
          {ATTRIBUTES.map((a) => (
            <Checkbox
              key={a}
              label={ta(a)}
              checked={attributes.includes(a)}
              onCheckedChange={(on) =>
                setAttributes((list) => (on === true ? [...list, a] : list.filter((x) => x !== a)))
              }
            />
          ))}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('opens')} required>
            <DatePicker
              value={opensOn}
              onValueChange={(d) => setOpensOn(d ?? today)}
              min={today}
              clearable={false}
            />
          </Field>
          <Field label={t('closes')} required>
            <DatePicker value={closesOn} onValueChange={setClosesOn} min={opensOn} />
          </Field>
          <Field label={t('repeats')}>
            <Select
              value={repeats}
              onValueChange={(v) => setRepeats(v as Repeats)}
              options={REPEATS.map((r) => ({ value: r, label: t(`repeat.${r}`) }))}
            />
          </Field>
        </div>
      </Card>

      <Card>
        <AudiencePicker value={audience} options={options.data} onChange={setAudience} />
      </Card>

      <Card className="flex flex-col gap-4">
        <CardHeader
          title={t('questions')}
          action={
            <Button
              size="sm"
              variant="ghost"
              onClick={() => (questions.some(typed) ? replacing.ask(true) : applyPulse())}
            >
              {t('pulse')}
            </Button>
          }
        />
        {questions.map((q, i) => (
          <fieldset
            key={q.key}
            className="flex flex-col gap-3 rounded-card border border-border p-3"
            data-testid="editor-question"
          >
            <legend className="px-1 text-callout font-medium">
              {t('question', { number: i + 1 })}
            </legend>
            <Field label={t('prompt')} required>
              <Input
                value={q.prompt}
                maxLength={300}
                onChange={(e) => change(q.key, { prompt: e.target.value })}
              />
            </Field>
            <Field label={t('kind')}>
              <Select
                value={q.kind}
                onValueChange={(v) => change(q.key, { kind: v as Kind })}
                options={KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))}
              />
            </Field>
            {(q.kind === 'single' || q.kind === 'multiple') && (
              <Field label={t('options')} required>
                <Textarea
                  value={q.options}
                  onChange={(e) => change(q.key, { options: e.target.value })}
                />
              </Field>
            )}
            <div className="flex items-center justify-between gap-3">
              <Checkbox
                label={t('required')}
                checked={q.required}
                onCheckedChange={(on) => change(q.key, { required: on === true })}
              />
              {questions.length > 1 && (
                <IconButton
                  label={t('remove', { number: i + 1 })}
                  icon={<Trash2 />}
                  onClick={() =>
                    typed(q) ? removing.ask({ key: q.key, number: i + 1 }) : drop(q.key)
                  }
                />
              )}
            </div>
          </fieldset>
        ))}
        <div>
          <Button
            variant="secondary"
            leading={<Plus aria-hidden="true" />}
            onClick={() =>
              setQuestions((qs) => [
                ...qs,
                { key: nextKey(), kind: 'scale', prompt: '', options: '', required: true },
              ])
            }
          >
            {t('add')}
          </Button>
        </div>
      </Card>

      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="secondary" loading={busy} disabled={!complete} onClick={onSave}>
          {t('save')}
        </Button>
        <Button variant="primary" disabled={!complete || busy} onClick={() => setConfirming(true)}>
          {t('publish')}
        </Button>
      </div>
      <ConfirmDialog
        open={replacing.asked !== null}
        onOpenChange={replacing.onOpenChange}
        title={t('pulseTitle')}
        description={t('pulseText')}
        confirmLabel={t('pulseConfirm')}
        destructive
        onConfirm={applyPulse}
      />
      <ConfirmDialog
        open={removing.asked !== null}
        onOpenChange={removing.onOpenChange}
        title={t('removeTitle', { number: removing.asked?.number ?? 0 })}
        description={t('removeText')}
        confirmLabel={t('removeConfirm')}
        destructive
        onConfirm={() => drop(removing.asked!.key)}
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('publishTitle')}
        description={t('publishBody')}
        confirmLabel={t('publish')}
        onConfirm={() => {
          setConfirming(false);
          onPublish();
        }}
      />
    </div>
  );
}
