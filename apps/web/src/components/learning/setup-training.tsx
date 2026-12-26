'use client';

import {
  Badge,
  Button,
  Card,
  Checkbox,
  Field,
  Page,
  PageHeader,
  PageSkeleton,
  Select,
  toast,
  ConfirmDialog,
  FileUploader,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { DocumentUpload, putToSignedUrl, type DocumentTypeInfo } from '../documents';
import { LoadError } from '../load-error';
import { useErrorText, useRefresh } from './hooks';
import { Note, Section } from './parts';
import { CatalogueRow, FormSheet, TextField, useResetOnOpen, useSaved } from './setup-forms';
import { useAsk } from '../use-ask';

const KINDS = ['link', 'document', 'video_link', 'video_file'] as const;
type Kind = (typeof KINDS)[number];

const MATERIAL_TYPE: DocumentTypeInfo = {
  key: 'learning_material',
  name: 'Training material',
  expires: false,
  sensitive: false,
  consentRequired: false,
  consentPurpose: null,
  consentTextVersion: null,
  consentGiven: true,
  allowedMediaTypes: ['application/pdf'],
  maxSizeBytes: 20 * 1024 * 1024,
};

interface Item {
  id: string;
  kind: Kind;
  title: string;
  url: string | null;
  hasFile: boolean;
}

/** The file of a document or an uploaded video. */
function ItemFile({ item }: { item: Item }) {
  const t = useTranslations('learning.setup');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  const requestMaterial = trpc.learning.setup.requestMaterial.useMutation();
  const completeMaterial = trpc.learning.setup.completeMaterial.useMutation();
  const requestVideo = trpc.learning.setup.requestVideo.useMutation();
  const completeVideo = trpc.learning.setup.completeVideo.useMutation();
  if (item.kind === 'document') {
    return (
      <DocumentUpload
        types={[MATERIAL_TYPE]}
        lockedTypeKey={MATERIAL_TYPE.key}
        errorText={errorText}
        adapter={{
          request: async (input) => {
            const ticket = await requestMaterial.mutateAsync({
              itemId: item.id,
              fileName: input.fileName,
              mediaType: input.mediaType,
              sizeBytes: input.sizeBytes,
            });
            return { intentId: ticket.intentId, url: ticket.url, headers: ticket.headers };
          },
          complete: (intentId) => completeMaterial.mutateAsync({ itemId: item.id, intentId }),
        }}
        onUploaded={() => void refresh()}
      />
    );
  }
  if (item.kind !== 'video_file') return null;
  const upload = async (file: File) => {
    setBusy(true);
    try {
      const ticket = await requestVideo.mutateAsync({
        itemId: item.id,
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, () => undefined);
      await completeVideo.mutateAsync({ itemId: item.id, key: ticket.key, mediaType: file.type });
      await refresh();
      toast({ tone: 'positive', title: t('saved') });
    } catch (error) {
      toast({ tone: 'negative', title: errorText(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="group" aria-label={t('fileFor', { title: item.title })}>
      <FileUploader
        compact
        accept="video/mp4,video/webm"
        title={t('videoFile')}
        hint={t('videoHint')}
        disabled={busy}
        onFiles={([file]) => {
          // The uploader's `disabled` stops the pointer only, so keys are stopped here.
          if (!file || busy) return;
          // A dropped file is not held to `accept`.
          if (file.type !== 'video/mp4' && file.type !== 'video/webm') {
            toast({ tone: 'negative', title: t('videoHint') });
            return;
          }
          void upload(file);
        }}
      />
    </div>
  );
}

function ItemForm({
  open,
  onClose,
  trainingId,
  item,
  next,
}: {
  open: boolean;
  onClose: () => void;
  trainingId: string;
  item: (Item & { sortOrder: number }) | null;
  next: number;
}) {
  const t = useTranslations('learning.setup');
  const tc = useTranslations('learning.course');
  const [kind, setKind] = useState<Kind>('link');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const save = trpc.learning.setup.saveItem.useMutation({ onSuccess: useSaved(onClose) });
  useResetOnOpen(open, save.reset, () => {
    setKind(item?.kind ?? 'link');
    setTitle(item?.title ?? '');
    setUrl(item?.url ?? '');
  });
  const linked = kind === 'link' || kind === 'video_link';
  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={item ? t('editItem') : t('newItem')}
      testId="item-form"
      valid={title.trim() !== '' && (!linked || /^https:\/\/\S+$/i.test(url.trim()))}
      busy={save.isPending}
      error={save.error}
      onSubmit={() =>
        save.mutate({
          ...(item ? { id: item.id } : {}),
          trainingId,
          kind,
          title,
          url: linked ? url.trim() : null,
          sortOrder: item?.sortOrder ?? next,
        })
      }
    >
      <Field label={t('kind')}>
        <Select
          aria-label={t('kind')}
          value={kind}
          onValueChange={(v) => setKind(v as Kind)}
          options={KINDS.map((k) => ({ value: k, label: tc(`kinds.${k}`) }))}
        />
      </Field>
      <TextField
        label={t('itemTitle')}
        value={title}
        onChange={setTitle}
        required
        testId="item-title"
      />
      {linked && (
        <TextField
          label={t('url')}
          value={url}
          onChange={setUrl}
          required
          maxLength={1000}
          testId="item-url"
        />
      )}
    </FormSheet>
  );
}

function QuestionForm({
  open,
  onClose,
  trainingId,
  question,
  next,
}: {
  open: boolean;
  onClose: () => void;
  trainingId: string;
  question: {
    id: string;
    text: string;
    options: { id: string; text: string }[];
    correct: string[];
    active: boolean;
    sortOrder: number;
  } | null;
  next: number;
}) {
  const t = useTranslations('learning.setup');
  const [text, setText] = useState('');
  const [options, setOptions] = useState<string[]>(['', '', '', '']);
  const [correct, setCorrect] = useState<number[]>([]);
  const [active, setActive] = useState(true);
  const save = trpc.learning.setup.saveQuestion.useMutation({ onSuccess: useSaved(onClose) });
  useResetOnOpen(open, save.reset, () => {
    setText(question?.text ?? '');
    const given = question?.options.map((o) => o.text) ?? [];
    setOptions([...given, '', '', '', ''].slice(0, Math.max(4, given.length)));
    setCorrect(
      question
        ? question.options.flatMap((o, i) => (question.correct.includes(o.id) ? [i] : []))
        : [],
    );
    setActive(question?.active ?? true);
  });
  // Empty choices at the end are left out; positions of the right ones are kept.
  const filled = options.reduce((last, o, i) => (o.trim() ? i + 1 : last), 0);
  const used = options.slice(0, filled);
  const valid =
    text.trim() !== '' &&
    used.length >= 2 &&
    used.every((o) => o.trim()) &&
    correct.length > 0 &&
    correct.every((i) => i < used.length);
  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={question ? t('editQuestion') : t('newQuestion')}
      testId="question-form"
      valid={valid}
      busy={save.isPending}
      error={save.error}
      onSubmit={() =>
        save.mutate({
          ...(question ? { id: question.id } : {}),
          trainingId,
          text,
          options: used,
          correct,
          sortOrder: question?.sortOrder ?? next,
          active,
        })
      }
    >
      <TextField
        label={t('questionText')}
        value={text}
        onChange={setText}
        multiline
        required
        maxLength={1000}
      />
      {options.map((value, i) => (
        <div key={i} className="flex flex-col gap-2">
          <TextField
            label={t('choice', { number: i + 1 })}
            value={value}
            maxLength={300}
            onChange={(v) => setOptions((prev) => prev.map((o, j) => (j === i ? v : o)))}
          />
          <Checkbox
            checked={correct.includes(i)}
            onCheckedChange={(v) =>
              setCorrect((prev) => (v === true ? [...prev, i] : prev.filter((x) => x !== i)))
            }
            label={t('isRight', { number: i + 1 })}
          />
        </div>
      ))}
      <Checkbox
        checked={active}
        onCheckedChange={(v) => setActive(v === true)}
        label={t('active')}
      />
    </FormSheet>
  );
}

function AssessmentSettings({
  trainingId,
  current,
}: {
  trainingId: string;
  current: { passPercent: number; attemptsAllowed: number; active: boolean } | null;
}) {
  const t = useTranslations('learning.setup');
  const errorText = useErrorText();
  const [pass, setPass] = useState(String(current?.passPercent ?? 70));
  const [attempts, setAttempts] = useState(String(current?.attemptsAllowed ?? 3));
  const [active, setActive] = useState(current?.active ?? true);
  const save = trpc.learning.setup.saveAssessment.useMutation({
    onSuccess: useSaved(() => undefined),
    onError: (error) => toast({ tone: 'negative', title: errorText(error) }),
  });
  const p = Number(pass);
  const a = Number(attempts);
  return (
    <Card className="flex max-w-md flex-col gap-4">
      <TextField label={t('passPercent')} value={pass} onChange={setPass} numeric />
      <TextField label={t('attempts')} value={attempts} onChange={setAttempts} numeric />
      <Checkbox
        checked={active}
        onCheckedChange={(v) => setActive(v === true)}
        label={t('assessmentOn')}
      />
      <Button
        disabled={!(Number.isInteger(p) && p >= 1 && p <= 100 && Number.isInteger(a) && a >= 1)}
        loading={save.isPending}
        onClick={() => save.mutate({ trainingId, passPercent: p, attemptsAllowed: a, active })}
        data-testid="assessment-save"
      >
        {t('save')}
      </Button>
    </Card>
  );
}

/** A training's content (the course) and its assessment. */
export function TrainingSetupPage({ trainingId }: { trainingId: string }) {
  const t = useTranslations('learning.setup');
  const tc = useTranslations('learning.course');
  const course = trpc.learning.catalogue.course.useQuery({ trainingId }, { retry: false });
  const assessment = trpc.learning.setup.assessment.useQuery({ trainingId }, { retry: false });
  const [itemSheet, setItemSheet] = useState<{ id: string | null } | null>(null);
  const [questionSheet, setQuestionSheet] = useState<{ id: string | null } | null>(null);
  const saved = useSaved(() => undefined);
  const remove = trpc.learning.setup.removeItem.useMutation({ onSuccess: saved });
  const removing = useAsk<{ id: string; title: string }>();
  if (course.isLoading || assessment.isLoading) {
    return <PageSkeleton kind="record" label={t('loading')} />;
  }
  if (!course.data || assessment.isLoadingError) {
    return (
      <Page>
        <LoadError query={course.data ? assessment : course} />
      </Page>
    );
  }
  const items = course.data.items.map((item, i) => ({ ...item, sortOrder: i }));
  const chosen = items.find((i) => i.id === itemSheet?.id) ?? null;
  const questions = assessment.data?.questions ?? [];
  return (
    <Page width="reading">
      <div data-testid="training-setup">
        <PageHeader
          title={course.data.training.name}
          subtitle={t('contentSubtitle')}
          back={{ href: '/staff/settings/learning', label: t('back') }}
        />
        <Section title={t('contentTitle')}>
          <div className="mb-4">
            <Button
              leading={<Plus />}
              onClick={() => setItemSheet({ id: null })}
              data-testid="new-item"
            >
              {t('newItem')}
            </Button>
          </div>
          {items.length === 0 ? (
            <Note>{tc('noContent')}</Note>
          ) : (
            <ul className="flex flex-col gap-3">
              {items.map((item) => (
                <CatalogueRow
                  key={item.id}
                  testId="setup-item"
                  name={item.title}
                  detail={item.url ?? (item.hasFile ? t('fileAttached') : t('noFileYet'))}
                  badges={<Badge tone="neutral">{tc(`kinds.${item.kind}`)}</Badge>}
                  actions={
                    <>
                      <Button onClick={() => setItemSheet({ id: item.id })}>{t('edit')}</Button>
                      <Button onClick={() => removing.ask({ id: item.id, title: item.title })}>
                        {t('remove')}
                      </Button>
                    </>
                  }
                />
              ))}
            </ul>
          )}
          {items
            .filter((i) => i.kind === 'document' || i.kind === 'video_file')
            .map((item) => (
              <Card key={item.id} className="mt-3 flex flex-col gap-2">
                <span className="text-body text-text">{t('fileFor', { title: item.title })}</span>
                <ItemFile item={item} />
              </Card>
            ))}
        </Section>
        <Section title={t('assessmentTitle')}>
          <AssessmentSettings
            key={assessment.data ? 'set' : 'new'}
            trainingId={trainingId}
            current={assessment.data ?? null}
          />
          {assessment.data && (
            <div className="mt-4">
              <div className="mb-4">
                <Button
                  leading={<Plus />}
                  onClick={() => setQuestionSheet({ id: null })}
                  data-testid="new-question"
                >
                  {t('newQuestion')}
                </Button>
              </div>
              <ul className="flex flex-col gap-3">
                {questions.map((q) => (
                  <CatalogueRow
                    key={q.id}
                    testId="setup-question"
                    name={q.text}
                    detail={q.options
                      .map((o) => (q.correct.includes(o.id) ? `✓ ${o.text}` : o.text))
                      .join(' · ')}
                    badges={!q.active && <Badge tone="neutral">{t('retired')}</Badge>}
                    actions={
                      <Button onClick={() => setQuestionSheet({ id: q.id })}>{t('edit')}</Button>
                    }
                  />
                ))}
              </ul>
            </div>
          )}
        </Section>
      </div>
      <ConfirmDialog
        open={removing.asked !== null}
        onOpenChange={removing.onOpenChange}
        title={t('removeTitle', { title: removing.asked?.title ?? '' })}
        description={t('removeText')}
        confirmLabel={t('remove')}
        destructive
        onConfirm={() => remove.mutate({ id: removing.asked!.id })}
      />
      <ItemForm
        open={itemSheet !== null}
        onClose={() => setItemSheet(null)}
        trainingId={trainingId}
        item={chosen}
        next={items.length}
      />
      <QuestionForm
        open={questionSheet !== null}
        onClose={() => setQuestionSheet(null)}
        trainingId={trainingId}
        question={questions.find((q) => q.id === questionSheet?.id) ?? null}
        next={questions.length}
      />
    </Page>
  );
}
