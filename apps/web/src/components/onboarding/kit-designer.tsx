'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { ArrowDown, ArrowUp, Download, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  ANSWER_TYPES,
  FILLERS,
  formDefinition,
  kitDefinition,
  kitProblems,
  type AnswerDef,
  type FormDefinition,
  type KitDefinition,
  type KitProblem,
  type PageLayout,
  type Rule,
} from '@solarhr/module-onboarding/client';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { HiringSectionNav } from '../hiring/section-nav';
import { LoadError } from '../load-error';
import { ONBOARDING_PATHS, useOnboardingError, useT } from './hooks';
import { Area, BlockList, Entries, Pick, splitList, Text } from './kit-blocks';
import type { KitOutputs } from './kit-shared';

/*
 * The company's own forms: each with its code, title, document number and revision, who it applies
 * to and its blocks in order; the cover sheet with the header and footer wording; and the questions
 * the forms ask that the record does not hold. A whole kit can be imported or saved as a file.
 */

type Configuration = KitOutputs['forms']['get'];

export function KitDesignerPage() {
  const t = useT('kit.designer');
  const query = trpc.joiningKit.forms.get.useQuery(undefined, {
    retry: false,
    // The worker counts a changed form's pages within a minute; the list asks until it has.
    refetchInterval: (q) =>
      Object.values(q.state.data?.fits ?? {}).includes('checking') ? 15_000 : false,
  });
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        back={{ href: ONBOARDING_PATHS.settings, label: t('back') }}
      />
      <div className="mb-6">
        <HiringSectionNav />
      </div>
      {query.isLoadingError ? (
        <LoadError query={query} />
      ) : !query.data ? (
        <Skeleton className="h-96 w-full" rounded="card" />
      ) : (
        <Designer config={query.data} />
      )}
    </Page>
  );
}

/** Whether a form fills the pages its company says, or what stands in the way. */
function FitNote({ code, fit }: { code: string; fit: Configuration['fits'][string] | undefined }) {
  const t = useT('kit.designer.fit');
  if (!fit) return null;
  const testId = `fit-${code || 'cover'}`;
  if (fit === 'checking')
    return (
      <span className="block w-full text-caption text-text-2" data-testid={testId}>
        {t('checking')}
      </span>
    );
  if (fit.pages <= fit.stated)
    return (
      <span className="block w-full text-caption text-text-2" data-testid={testId}>
        {t('fits', { pages: fit.pages })}
      </span>
    );
  return (
    <div className="w-full" data-testid={testId}>
      <Banner
        tone="warning"
        title={
          fit.fitsAt
            ? t('smaller', {
                pages: fit.pages,
                stated: fit.stated,
                type: fit.fitsAt.typeSize,
                row: fit.fitsAt.rowHeight,
              })
            : t('never', { pages: fit.pages, stated: fit.stated })
        }
      />
    </div>
  );
}

/** How densely a form prints and how many pages it is meant to fill. */
function LayoutFields({
  layout,
  onChange,
}: {
  layout: PageLayout | undefined;
  onChange: (next: PageLayout) => void;
}) {
  const t = useT('kit.designer.layout');
  const pick = (key: keyof PageLayout, value: string) => {
    const next = { ...layout };
    if (value === '') delete next[key];
    else next[key] = Number(value);
    onChange(next);
  };
  const choices = (values: readonly number[], unit: (n: number) => string) => [
    { value: 'standard', label: t('standard') },
    ...values.map((n) => ({ value: String(n), label: unit(n) })),
  ];
  const field = (key: keyof PageLayout, values: readonly number[], unit: (n: number) => string) => (
    <Pick
      label={t(key)}
      value={layout?.[key] === undefined ? 'standard' : String(layout[key])}
      onChange={(v) => pick(key, v === 'standard' ? '' : v)}
      options={choices(values, unit)}
    />
  );
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {field('pages', [1, 2, 3, 4, 5, 6], (n) => t('pagesOf', { count: n }))}
      {field('typeSize', [7.5, 8, 8.5, 9, 9.5, 10, 10.5, 11], (n) => t('points', { size: n }))}
      {field('rowHeight', [4.5, 5, 5.5, 5.8, 6.5, 7, 8, 9], (n) => t('millimetres', { size: n }))}
    </div>
  );
}

function useSaved() {
  const utils = trpc.useUtils();
  const errorText = useOnboardingError();
  return {
    done: async (message: string) => {
      await utils.joiningKit.invalidate();
      toast({ title: message, tone: 'positive' });
    },
    fail: (error: unknown) => toast({ title: errorText(error), tone: 'negative' }),
  };
}

function Designer({ config }: { config: Configuration }) {
  const [editing, setEditing] = useState<{ original: string | null; form: FormDefinition } | null>(
    null,
  );
  const [cover, setCover] = useState(false);
  if (editing)
    return <FormEditor config={config} editing={editing} close={() => setEditing(null)} />;
  if (cover) return <CoverEditor config={config} close={() => setCover(false)} />;
  return (
    <div className="flex flex-col gap-6">
      <FileCard />
      <FormList config={config} edit={setEditing} />
      <CoverCard config={config} edit={() => setCover(true)} />
    </div>
  );
}

function FileCard() {
  const t = useT('kit.designer');
  const { done, fail } = useSaved();
  const input = useRef<HTMLInputElement>(null);
  const load = trpc.joiningKit.forms.import.useMutation();
  const utils = trpc.useUtils();
  const read = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      await load.mutateAsync({ file: parsed });
      await done(t('imported'));
    } catch (error) {
      fail(error);
    }
  };
  const save = async () => {
    try {
      const file = await utils.joiningKit.forms.export.fetch();
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = 'joining-kit.json';
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      fail(error);
    }
  };
  return (
    <Card className="flex flex-col gap-3">
      <CardHeader title={t('fileTitle')} subtitle={t('fileBody')} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          leading={<Upload aria-hidden="true" />}
          loading={load.isPending}
          onClick={() => input.current?.click()}
        >
          {t('import')}
        </Button>
        <Button variant="secondary" leading={<Download aria-hidden="true" />} onClick={save}>
          {t('export')}
        </Button>
        <input
          ref={input}
          type="file"
          accept="application/json,.json"
          className="sr-only"
          aria-label={t('import')}
          tabIndex={-1}
          aria-hidden="true"
          data-testid="kit-import"
          onChange={(e) => {
            void read(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
    </Card>
  );
}

const blankForm = (): FormDefinition => ({
  code: '',
  title: '',
  applicability: '',
  blocks: [{ kind: 'text', text: '' }],
});

function FormList({
  config,
  edit,
}: {
  config: Configuration;
  edit: (editing: { original: string | null; form: FormDefinition }) => void;
}) {
  const t = useT('kit.designer');
  const { done, fail } = useSaved();
  const reorder = trpc.joiningKit.forms.reorder.useMutation();
  const retire = trpc.joiningKit.forms.retire.useMutation();
  const codes = config.forms.map((f) => f.code);
  const move = (from: number, by: number) => {
    const next = [...codes];
    const [code] = next.splice(from, 1);
    next.splice(from + by, 0, code!);
    void reorder
      .mutateAsync({ codes: next })
      .then(() => done(t('saved')))
      .catch(fail);
  };
  return (
    <Card className="flex flex-col gap-4" data-testid="kit-forms">
      <CardHeader title={t('formsTitle')} subtitle={t('formsBody')} />
      {config.forms.length === 0 && (
        <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
      )}
      <ul className="flex flex-col gap-2">
        {config.forms.map((form, index) => (
          <li
            key={form.code}
            className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3"
            data-testid={`form-row-${form.code}`}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-callout font-medium">{form.title}</span>
              <span className="block text-caption text-text-2">
                {form.code} · {form.applicability}
              </span>
            </span>
            <FitNote code={form.code} fit={config.fits[form.code]} />
            {form.standsFor && <Badge tone="accent">{t(`statutory.${form.standsFor}`)}</Badge>}
            {config.reveals[form.code]?.waiting && (
              <Badge tone="warning">{t('revealWaiting')}</Badge>
            )}
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('moveUp', { number: index + 1 })}
              disabled={index === 0}
              onClick={() => move(index, -1)}
            >
              <ArrowUp aria-hidden="true" className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('moveDown', { number: index + 1 })}
              disabled={index === codes.length - 1}
              onClick={() => move(index, 1)}
            >
              <ArrowDown aria-hidden="true" className="size-4" />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leading={<Pencil aria-hidden="true" />}
              onClick={() => edit({ original: form.code, form: structuredClone(form) })}
              data-testid={`edit-${form.code}`}
            >
              {t('edit')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('retire', { title: form.title })}
              onClick={() =>
                void retire
                  .mutateAsync({ code: form.code })
                  .then(() => done(t('retired')))
                  .catch(fail)
              }
            >
              <Trash2 aria-hidden="true" className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
      <Button
        variant="primary"
        className="self-start"
        leading={<Plus aria-hidden="true" />}
        onClick={() => edit({ original: null, form: blankForm() })}
        data-testid="kit-add-form"
      >
        {t('addForm')}
      </Button>
    </Card>
  );
}

function Problems({ problems }: { problems: readonly KitProblem[] }) {
  const t = useT('kit.problems');
  if (problems.length === 0) return null;
  return (
    <Banner tone="negative" title={t('title')}>
      <ul className="list-disc pl-5" data-testid="kit-problems">
        {problems.map((p, i) => (
          <li key={i}>
            {[p.form, t.has(p.code) ? t(p.code) : p.code, p.value].filter(Boolean).join(': ')}
          </li>
        ))}
      </ul>
    </Banner>
  );
}

/** What the schema refuses, in the same list as the cross-checks. */
function schemaProblems(
  result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } },
  form: string,
): KitProblem[] {
  return result.success
    ? []
    : (result.error?.issues ?? []).slice(0, 8).map((issue) => ({
        form,
        code: 'incomplete',
        value: issue.path.join(' › '),
      }));
}

const RULE_FACTS = ['postingKind', 'firstJob', 'joinsMidYear', 'esiApplies', 'answer'] as const;

const newRule = (fact: (typeof RULE_FACTS)[number]): Rule => {
  switch (fact) {
    case 'postingKind':
      return { fact, op: 'eq', value: 'site' };
    case 'answer':
      return { fact, answer: 'own.employmentCategory', op: 'in', value: [] };
    default:
      return { fact, op: 'eq', value: true };
  }
};

function RuleEditor({
  rule,
  set,
  answers,
}: {
  rule: Rule;
  set: (next: Rule) => void;
  answers: readonly AnswerDef[];
}) {
  const t = useT('kit.designer');
  const fact = rule.fact;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Pick
        label={t('ruleFact')}
        value={fact}
        onChange={(v) => set(newRule(v as (typeof RULE_FACTS)[number]))}
        options={[
          ...RULE_FACTS.map((f) => ({ value: f, label: t(`fact.${f}`) })),
          ...((RULE_FACTS as readonly string[]).includes(fact)
            ? []
            : [{ value: fact, label: fact }]),
        ]}
      />
      {rule.fact === 'postingKind' && (
        <Pick
          label={t('ruleValue')}
          value={String(rule.value)}
          onChange={(v) => set({ ...rule, value: v })}
          options={[
            { value: 'site', label: t('site') },
            { value: 'office', label: t('office') },
          ]}
        />
      )}
      {(rule.fact === 'firstJob' || rule.fact === 'joinsMidYear' || rule.fact === 'esiApplies') && (
        <Pick
          label={t('ruleValue')}
          value={rule.value === true ? 'yes' : 'no'}
          onChange={(v) => set({ ...rule, value: v === 'yes' })}
          options={[
            { value: 'yes', label: t('yes') },
            { value: 'no', label: t('no') },
          ]}
        />
      )}
      {rule.fact === 'answer' && (
        <>
          <Pick
            label={t('fieldAnswer')}
            value={rule.answer}
            onChange={(v) => set({ ...rule, answer: v })}
            options={answers.map((a) => ({ value: `own.${a.key}`, label: a.label }))}
          />
          <Text
            label={t('ruleValues')}
            value={rule.value.join(', ')}
            onChange={(v) => set({ ...rule, value: splitList(v) })}
          />
        </>
      )}
    </div>
  );
}

const STATUTORY = [
  'pf_declaration',
  'pf_nomination',
  'gratuity_nomination',
  'esi_declaration',
] as const;

function FormEditor({
  config,
  editing,
  close,
}: {
  config: Configuration;
  editing: { original: string | null; form: FormDefinition };
  close: () => void;
}) {
  const t = useT('kit.designer');
  const { done, fail } = useSaved();
  const [form, setForm] = useState(editing.form);
  const [problems, setProblems] = useState<KitProblem[]>([]);
  const save = trpc.joiningKit.forms.saveForm.useMutation();
  const patch = (next: Partial<FormDefinition>) => setForm((f) => ({ ...f, ...next }));
  const optional = (key: 'subtitle' | 'documentNumber' | 'revision' | 'departmentLabel') => ({
    value: form[key] ?? '',
    onChange: (v: string) => patch({ [key]: v }),
  });
  const submit = async () => {
    const parsed = formDefinition.safeParse(form);
    const others = config.forms.filter((f) => f.code !== editing.original);
    const found = [
      ...schemaProblems(parsed, form.code),
      ...(parsed.success ? kitProblems(config.kit, [...others, parsed.data]) : []),
    ];
    setProblems(found);
    if (found.length > 0 || !parsed.success) return;
    try {
      await save.mutateAsync({
        ...(editing.original ? { originalCode: editing.original } : {}),
        form: parsed.data,
      });
      await done(t('saved'));
      close();
    } catch (error) {
      fail(error);
    }
  };
  return (
    <div className="flex flex-col gap-6" data-testid="kit-form-editor">
      <Card className="flex flex-col gap-4">
        <CardHeader title={editing.original ? t('editForm') : t('addForm')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Text
            label={t('code')}
            value={form.code}
            onChange={(v) => patch({ code: v })}
            testId="form-code"
          />
          <Text
            label={t('formTitle')}
            value={form.title}
            onChange={(v) => patch({ title: v })}
            testId="form-title"
          />
          <Text label={t('formSubtitle')} {...optional('subtitle')} />
          <Text label={t('documentNumber')} {...optional('documentNumber')} />
          <Text label={t('revision')} {...optional('revision')} />
          <Text label={t('departmentLabel')} {...optional('departmentLabel')} />
          <Text
            label={t('applicability')}
            hint={t('applicabilityHint')}
            value={form.applicability}
            onChange={(v) => patch({ applicability: v })}
            testId="form-applicability"
          />
          <Pick
            label={t('signing')}
            value={form.signing ?? 'either'}
            onChange={(v) => patch({ signing: v as 'either' | 'paper' })}
            options={[
              { value: 'either', label: t('how.either') },
              { value: 'paper', label: t('how.paper') },
            ]}
          />
          <Pick
            label={t('standsFor')}
            value={form.standsFor ?? 'none'}
            onChange={(v) =>
              setForm((f) => {
                const next = { ...f };
                if (v === 'none') delete next.standsFor;
                else next.standsFor = v as (typeof STATUTORY)[number];
                return next;
              })
            }
            options={[
              { value: 'none', label: t('none') },
              ...STATUTORY.map((s) => ({ value: s, label: t(`statutory.${s}`) })),
            ]}
          />
        </div>
        <LayoutFields layout={form.layout} onChange={(layout) => patch({ layout })} />
        <p className="text-callout font-medium">{t('rules')}</p>
        <Entries<Rule>
          items={form.appliesWhen ?? []}
          onChange={(appliesWhen) => patch({ appliesWhen })}
          blank={() => newRule('postingKind')}
          title={(_r, i) => t('ruleNumber', { number: i + 1 })}
          addLabel={t('addRule')}
          render={(rule, set) => <RuleEditor rule={rule} set={set} answers={config.kit.answers} />}
        />
      </Card>
      <Card className="flex flex-col gap-4">
        <CardHeader title={t('blocksTitle')} />
        <BlockList
          blocks={form.blocks}
          onChange={(blocks) => patch({ blocks })}
          answers={config.kit.answers}
        />
      </Card>
      <Problems problems={problems} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          loading={save.isPending}
          onClick={() => void submit()}
          data-testid="kit-save-form"
        >
          {t('save')}
        </Button>
      </div>
    </div>
  );
}

function CoverCard({ config, edit }: { config: Configuration; edit: () => void }) {
  const t = useT('kit.designer');
  return (
    <Card className="flex flex-col gap-3">
      <CardHeader title={t('coverTitle')} subtitle={t('coverBody')} />
      <p className="text-callout text-text-2">
        {t('questionCount', { count: config.kit.answers.length })}
      </p>
      <FitNote code="" fit={config.fits['']} />
      <Button
        variant="secondary"
        className="self-start"
        leading={<Pencil aria-hidden="true" />}
        onClick={edit}
        data-testid="kit-edit-cover"
      >
        {t('editCover')}
      </Button>
    </Card>
  );
}

const optionsText = (options: AnswerDef['options']) =>
  (options ?? []).map((o) => `${o.value}=${o.label}`).join('\n');
const parseOptions = (text: string) =>
  text
    .split('\n')
    .map((line) => line.split('='))
    .filter(([value]) => value!.trim() !== '')
    .map(([value, ...label]) => ({
      value: value!.trim(),
      label: label.join('=').trim() || value!.trim(),
    }));

function AnswerEditor({ answer, set }: { answer: AnswerDef; set: (next: AnswerDef) => void }) {
  const t = useT('kit.designer');
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Text
          label={t('question')}
          value={answer.label}
          onChange={(v) => set({ ...answer, label: v })}
        />
        <Text
          label={t('questionKey')}
          hint={t('questionKeyHint')}
          value={answer.key}
          onChange={(v) => set({ ...answer, key: v })}
        />
        <Pick
          label={t('questionType')}
          value={answer.type}
          onChange={(v) => {
            const next = { ...answer, type: v as AnswerDef['type'] };
            delete next.secret;
            set(next);
          }}
          options={ANSWER_TYPES.map((v) => ({ value: v, label: t(`type.${v}`) }))}
        />
        <Pick
          label={t('questionBy')}
          value={answer.by}
          onChange={(v) => set({ ...answer, by: v as AnswerDef['by'] })}
          options={FILLERS.map((p) => ({ value: p, label: t(`party.${p}`) }))}
        />
      </div>
      {(answer.type === 'text' || answer.type === 'number') && (
        <Pick
          label={t('sealed')}
          value={answer.secret ?? 'auto'}
          onChange={(v) => {
            const next = { ...answer };
            if (v === 'auto') delete next.secret;
            else next.secret = v as NonNullable<AnswerDef['secret']>;
            set(next);
          }}
          options={(['auto', 'pan', 'aadhaar', 'bank_account', 'none'] as const).map((v) => ({
            value: v,
            label: t(`sealedAs.${v}`),
          }))}
        />
      )}
      {answer.type === 'choice' && (
        <Area
          label={t('choices')}
          hint={t('choicesHint')}
          value={optionsText(answer.options)}
          onChange={(v) => set({ ...answer, options: parseOptions(v) })}
        />
      )}
      <div className="flex flex-wrap gap-4">
        <Checkbox
          checked={answer.required ?? false}
          onCheckedChange={(v) => set({ ...answer, required: v === true })}
          label={t('required')}
        />
        <Checkbox
          checked={answer.perRow ?? false}
          onCheckedChange={(v) => set({ ...answer, perRow: v === true })}
          label={t('perRow')}
        />
      </div>
    </div>
  );
}

function CoverEditor({ config, close }: { config: Configuration; close: () => void }) {
  const t = useT('kit.designer');
  const { done, fail } = useSaved();
  const [kit, setKit] = useState<KitDefinition>(config.kit);
  const [problems, setProblems] = useState<KitProblem[]>([]);
  const save = trpc.joiningKit.forms.saveCover.useMutation();
  const patch = (next: Partial<KitDefinition>) => setKit((k) => ({ ...k, ...next }));
  const submit = async () => {
    const parsed = kitDefinition.safeParse(kit);
    const found = [
      ...schemaProblems(parsed, ''),
      ...(parsed.success ? kitProblems(parsed.data, config.forms) : []),
    ];
    setProblems(found);
    if (found.length > 0 || !parsed.success) return;
    try {
      await save.mutateAsync({ kit: parsed.data });
      await done(t('saved'));
      close();
    } catch (error) {
      fail(error);
    }
  };
  return (
    <div className="flex flex-col gap-6" data-testid="kit-cover-editor">
      <Card className="flex flex-col gap-4">
        <CardHeader title={t('coverTitle')} />
        <Text
          label={t('strapline')}
          value={kit.strapline ?? ''}
          onChange={(v) => patch({ strapline: v })}
        />
        <Area
          label={t('addresses')}
          hint={t('addressesHint')}
          value={(kit.addresses ?? []).join('\n')}
          onChange={(v) => patch({ addresses: v ? v.split('\n') : [] })}
        />
        <Text
          label={t('contactLine')}
          value={kit.contactLine ?? ''}
          onChange={(v) => patch({ contactLine: v })}
        />
        <Text
          label={t('footer')}
          hint={t('footerHint')}
          value={kit.footer}
          onChange={(v) => patch({ footer: v })}
          testId="kit-footer"
        />
        <Text
          label={t('sheetTitle')}
          value={kit.cover.title}
          onChange={(v) => patch({ cover: { ...kit.cover, title: v } })}
        />
        <Text
          label={t('formSubtitle')}
          value={kit.cover.subtitle ?? ''}
          onChange={(v) => patch({ cover: { ...kit.cover, subtitle: v } })}
        />
        <LayoutFields
          layout={kit.cover.layout}
          onChange={(layout) => patch({ cover: { ...kit.cover, layout } })}
        />
      </Card>
      <Card className="flex flex-col gap-4">
        <CardHeader title={t('blocksTitle')} />
        <BlockList
          cover
          blocks={kit.cover.blocks}
          onChange={(blocks) => patch({ cover: { ...kit.cover, blocks } })}
          answers={kit.answers}
        />
      </Card>
      <Card className="flex flex-col gap-4">
        <CardHeader title={t('questionsTitle')} subtitle={t('questionsBody')} />
        <Entries<AnswerDef>
          items={kit.answers}
          onChange={(answers) => patch({ answers })}
          blank={() => ({ key: '', label: '', type: 'text', by: 'joiner' })}
          title={(a, i) => a.label || t('questionNumber', { number: i + 1 })}
          addLabel={t('addQuestion')}
          testId="kit-answers"
          render={(answer, set) => <AnswerEditor answer={answer} set={set} />}
        />
      </Card>
      <Problems problems={problems} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          loading={save.isPending}
          onClick={() => void submit()}
          data-testid="kit-save-cover"
        >
          {t('save')}
        </Button>
      </div>
    </div>
  );
}
