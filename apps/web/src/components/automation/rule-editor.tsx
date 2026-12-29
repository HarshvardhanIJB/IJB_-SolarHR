'use client';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  Field,
  FormSection,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { messageKey, useErrorText, type EditorOptions } from './hooks';
import {
  definitionOf,
  draftOf,
  emptyDraft,
  newAction,
  type ActionDraft,
  type ConditionDraft,
  type RuleDraft,
} from './rule-form';

const EMPLOYMENT_TYPES = ['permanent', 'fixed_term', 'probation', 'intern', 'consultant'];
const DATE_FIELDS = ['dateOfJoining', 'confirmationDate', 'contractEndDate'];
const PERSONAL_FIELDS = ['personName', 'workEmail', 'employeeCode', 'jobTitle', 'department'];
const NO_DAYS = ['person.joined', 'exit.approved', 'person.date', 'schedule'];

type Patch<T> = (change: Partial<T>) => void;

function Choose({
  label,
  value,
  onChange,
  options,
  testId,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: ReactNode }[];
  testId?: string;
}) {
  return (
    <Field label={label}>
      <div data-testid={testId}>
        <Select aria-label={label} value={value} onValueChange={onChange} options={options} />
      </div>
    </Field>
  );
}

function TriggerFields({
  draft,
  set,
  options,
}: {
  draft: RuleDraft;
  set: Patch<RuleDraft>;
  options: EditorOptions;
}) {
  const t = useTranslations('automation');
  const number = (label: string, key: 'days' | 'offset' | 'dayOfMonth') => (
    <Field label={label}>
      <Input
        type="number"
        inputMode="numeric"
        min={0}
        value={draft[key]}
        onChange={(e) => set({ [key]: e.target.value })}
        data-testid={`rule-${key}`}
      />
    </Field>
  );
  const waiting = draft.trigger.endsWith('.waiting');
  return (
    <div className="flex flex-col gap-4">
      <Choose
        label={t('editor.trigger')}
        value={draft.trigger}
        testId="rule-trigger"
        onChange={(trigger) => set({ trigger })}
        options={options.triggers.map((o) => ({
          value: o.key,
          label: t(`triggers.${messageKey(o.key)}` as never),
        }))}
      />
      {!NO_DAYS.includes(draft.trigger) &&
        number(t(waiting ? 'editor.daysWaiting' : 'editor.daysAhead'), 'days')}
      {draft.trigger === 'person.date' && (
        <>
          <Choose
            label={t('editor.dateField')}
            value={draft.dateField}
            onChange={(dateField) => set({ dateField })}
            options={DATE_FIELDS.map((f) => ({
              value: f,
              label: t(`dateFields.${f}` as never),
            }))}
          />
          {number(t('editor.offset'), 'offset')}
          <Choose
            label={t('editor.direction')}
            value={draft.direction}
            onChange={(v) => set({ direction: v as RuleDraft['direction'] })}
            options={[
              { value: 'before', label: t('editor.before') },
              { value: 'after', label: t('editor.after') },
            ]}
          />
        </>
      )}
      {draft.trigger === 'schedule' && (
        <>
          <Choose
            label={t('editor.every')}
            value={draft.every}
            onChange={(v) => set({ every: v as RuleDraft['every'] })}
            options={[
              { value: 'day', label: t('editor.everyDay') },
              { value: 'week', label: t('editor.everyWeek') },
              { value: 'month', label: t('editor.everyMonth') },
            ]}
          />
          {draft.every === 'week' && (
            <Choose
              label={t('editor.weekday')}
              value={draft.weekday}
              onChange={(weekday) => set({ weekday })}
              options={['1', '2', '3', '4', '5', '6', '7'].map((d) => ({
                value: d,
                label: t(`weekdays.${d}` as never),
              }))}
            />
          )}
          {draft.every === 'month' && number(t('editor.dayOfMonth'), 'dayOfMonth')}
          <Field label={t('editor.time')}>
            <Input type="time" value={draft.time} onChange={(e) => set({ time: e.target.value })} />
          </Field>
        </>
      )}
    </div>
  );
}

function ConditionRow({
  condition,
  fields,
  options,
  onChange,
  onRemove,
}: {
  condition: ConditionDraft;
  fields: readonly string[];
  options: EditorOptions;
  onChange: Patch<ConditionDraft>;
  onRemove: () => void;
}) {
  const t = useTranslations('automation');
  const values =
    condition.field === 'employmentType'
      ? EMPLOYMENT_TYPES.map((id) => ({ id, name: t(`employmentTypes.${id}` as never) }))
      : (options.conditionValues[condition.field as keyof EditorOptions['conditionValues']] ?? []);
  return (
    <Card className="flex flex-col gap-3" data-testid="rule-condition">
      <Choose
        label={t('editor.field')}
        value={condition.field}
        onChange={(field) => onChange({ field, values: [] })}
        options={fields.map((f) => ({ value: f, label: t(`conditionFields.${f}` as never) }))}
      />
      <Choose
        label={t('editor.op')}
        value={condition.op}
        onChange={(op) => onChange({ op: op as ConditionDraft['op'] })}
        options={[
          { value: 'in', label: t('editor.in') },
          { value: 'not_in', label: t('editor.notIn') },
        ]}
      />
      {values.length === 0 ? (
        <p className="text-callout text-text-2">{t('editor.noValues')}</p>
      ) : (
        <div className="flex max-h-48 flex-col gap-2 overflow-y-auto">
          {values.map((v) => (
            <Checkbox
              key={v.id}
              label={v.name}
              checked={condition.values.includes(v.id)}
              onCheckedChange={(on) =>
                onChange({
                  values:
                    on === true
                      ? [...condition.values, v.id]
                      : condition.values.filter((x) => x !== v.id),
                })
              }
            />
          ))}
        </div>
      )}
      <div>
        <Button size="sm" variant="ghost" onClick={onRemove}>
          {t('editor.remove')}
        </Button>
      </div>
    </Card>
  );
}

function ActionRow({
  action,
  about,
  options,
  onChange,
  onRemove,
}: {
  action: ActionDraft;
  about: EditorOptions['triggers'][number] | undefined;
  options: EditorOptions;
  onChange: Patch<ActionDraft>;
  onRemove: (() => void) | null;
}) {
  const t = useTranslations('automation');
  const person = about?.subject === 'person';
  const fields = options.fields.filter((f) => f.record === about?.record);
  const field = fields.find((f) => f.key === action.field);
  const kinds: ActionDraft['kind'][] = [
    'notify',
    'task',
    ...(fields.length > 0 || action.kind === 'set_field' ? (['set_field'] as const) : []),
    ...(options.endpoints.length > 0 || action.kind === 'webhook' ? (['webhook'] as const) : []),
  ];
  const recipients: ActionDraft['toType'][] = [
    'person',
    ...(action.kind === 'notify' ? (['role'] as const) : []),
    ...(person ? (['manager'] as const) : []),
  ];
  const toLabel = { person: 'toPerson', role: 'toRole', manager: 'toManager' } as const;
  const variables = (about?.variables ?? []).map((v) => `{{${v}}}`).join(' ');

  return (
    <Card className="flex flex-col gap-4" data-testid="rule-action">
      <Choose
        label={t('editor.actionKind')}
        value={action.kind}
        testId="action-kind"
        onChange={(kind) =>
          onChange({
            kind: kind as ActionDraft['kind'],
            ...(kind === 'task' && action.toType === 'role' ? { toType: 'person' as const } : {}),
          })
        }
        options={kinds.map((k) => ({ value: k, label: t(`actions.${k}` as never) }))}
      />
      {(action.kind === 'notify' || action.kind === 'task') && (
        <>
          <Choose
            label={t('editor.to')}
            value={recipients.includes(action.toType) ? action.toType : ''}
            testId="action-to"
            onChange={(toType) => onChange({ toType: toType as ActionDraft['toType'] })}
            options={recipients.map((r) => ({ value: r, label: t(`editor.${toLabel[r]}`) }))}
          />
          {action.toType === 'person' && (
            <Choose
              label={t('editor.person')}
              value={action.userId}
              testId="action-person"
              onChange={(userId) => onChange({ userId })}
              options={options.staff.map((u) => ({ value: u.id, label: u.name }))}
            />
          )}
          {action.toType === 'role' && action.kind === 'notify' && (
            <Choose
              label={t('editor.role')}
              value={action.roleKey}
              testId="action-role"
              onChange={(roleKey) => onChange({ roleKey })}
              options={options.roles.map((r) => ({ value: r.key, label: r.name }))}
            />
          )}
          <Field label={t('editor.title')} hint={t('editor.variables', { list: variables })}>
            <Input
              value={action.title}
              maxLength={120}
              onChange={(e) => onChange({ title: e.target.value })}
              data-testid="action-title"
            />
          </Field>
        </>
      )}
      {action.kind === 'notify' && (
        <Field label={t('editor.message')}>
          <Textarea
            rows={3}
            maxLength={500}
            value={action.message}
            onChange={(e) => onChange({ message: e.target.value })}
            data-testid="action-message"
          />
        </Field>
      )}
      {action.kind === 'task' && (
        <>
          <Field label={t('editor.items')} hint={t('editor.itemsHint')}>
            <Textarea
              rows={3}
              value={action.items}
              onChange={(e) => onChange({ items: e.target.value })}
              data-testid="action-items"
            />
          </Field>
          <Field label={t('editor.dueInDays')}>
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              value={action.dueInDays}
              onChange={(e) => onChange({ dueInDays: e.target.value })}
            />
          </Field>
        </>
      )}
      {action.kind === 'set_field' && (
        <>
          <Choose
            label={t('editor.setField')}
            value={action.field}
            testId="action-field"
            onChange={(next) => onChange({ field: next, value: '' })}
            options={fields.map((f) => ({
              value: f.key,
              label: t(`settable.${messageKey(f.key)}` as never),
            }))}
          />
          {field?.options ? (
            <Choose
              label={t('editor.value')}
              value={action.value}
              testId="action-value"
              onChange={(value) => onChange({ value })}
              options={field.options.map((o) => ({
                value: o,
                label: t(`priorities.${o}` as never),
              }))}
            />
          ) : (
            <Field label={t('editor.value')}>
              <Input
                type={field?.format === 'time' ? 'time' : 'text'}
                value={action.value}
                onChange={(e) => onChange({ value: e.target.value })}
                data-testid="action-value"
              />
            </Field>
          )}
          {field && (
            <p className="text-callout text-text-2">
              {t(field.key === 'help.case.priority' ? 'editor.raisesOnly' : 'editor.fillsBlank')}
            </p>
          )}
        </>
      )}
      {action.kind === 'webhook' && (
        <>
          {options.endpoints.length === 0 ? (
            <p className="text-callout text-text-2">{t('editor.noEndpoints')}</p>
          ) : (
            <Choose
              label={t('editor.endpoint')}
              value={action.endpointId}
              testId="action-endpoint"
              onChange={(endpointId) => onChange({ endpointId })}
              options={options.endpoints.map((e) => ({ value: e.id, label: e.name }))}
            />
          )}
          {person && (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-callout font-medium text-text">{t('editor.include')}</legend>
              <p className="text-callout text-text-2">{t('editor.includeHelp')}</p>
              {PERSONAL_FIELDS.map((f) => (
                <Checkbox
                  key={f}
                  label={t(`personalFields.${f}` as never)}
                  checked={action.include.includes(f)}
                  onCheckedChange={(on) =>
                    onChange({
                      include:
                        on === true
                          ? [...action.include, f]
                          : action.include.filter((x) => x !== f),
                    })
                  }
                />
              ))}
            </fieldset>
          )}
        </>
      )}
      {onRemove && (
        <div>
          <Button
            size="sm"
            variant="ghost"
            leading={<Trash2 aria-hidden="true" />}
            onClick={onRemove}
          >
            {t('editor.remove')}
          </Button>
        </div>
      )}
    </Card>
  );
}

function Editor({
  ruleId,
  initial,
  options,
}: {
  ruleId: string | null;
  initial: RuleDraft;
  options: EditorOptions;
}) {
  const t = useTranslations('automation');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState(initial);
  const set: Patch<RuleDraft> = (change) => {
    setDraft((d) => ({ ...d, ...change }));
    tried.reset();
    save.reset();
  };
  const about = options.triggers.find((o) => o.key === draft.trigger);
  const approval = draft.actions.some((a) => a.kind === 'set_field' || a.kind === 'webhook');

  const tried = trpc.automation.rules.dryRun.useMutation();
  const save = trpc.automation.rules.save.useMutation({
    onSuccess: async (result) => {
      await utils.automation.invalidate();
      toast({ title: t(result.waiting ? 'editor.sent' : 'editor.saved'), tone: 'positive' });
      router.push(`/staff/settings/automation/${result.ruleId}`);
    },
  });
  const submit = (enable: boolean) =>
    save.mutate({
      ...(ruleId ? { ruleId } : {}),
      name: draft.name,
      definition: definitionOf(draft, options),
      enable,
    });
  const patchCondition = (index: number, change: Partial<ConditionDraft>) =>
    set({
      conditions: draft.conditions.map((c, i) => (i === index ? { ...c, ...change } : c)),
    });
  const patchAction = (uid: number, change: Partial<ActionDraft>) =>
    set({ actions: draft.actions.map((a) => (a.uid === uid ? { ...a, ...change } : a)) });

  return (
    <form
      className="flex flex-col gap-8"
      data-testid="rule-editor"
      onSubmit={(e) => {
        e.preventDefault();
        submit(false);
      }}
    >
      <Field label={t('editor.name')} required>
        <Input
          value={draft.name}
          maxLength={80}
          onChange={(e) => set({ name: e.target.value })}
          data-testid="rule-name"
        />
      </Field>
      <FormSection title={t('editor.when')}>
        <TriggerFields draft={draft} set={set} options={options} />
      </FormSection>
      {about?.subject === 'person' && (
        <FormSection title={t('editor.onlyIf')} description={t('editor.onlyIfHelp')}>
          <div className="flex flex-col gap-3">
            {draft.conditions.map((condition, index) => (
              <ConditionRow
                key={index}
                condition={condition}
                fields={about.conditionFields}
                options={options}
                onChange={(change) => patchCondition(index, change)}
                onRemove={() => set({ conditions: draft.conditions.filter((_, i) => i !== index) })}
              />
            ))}
            <div>
              <Button
                size="sm"
                leading={<Plus aria-hidden="true" />}
                disabled={draft.conditions.length >= 8}
                onClick={() =>
                  set({
                    conditions: [
                      ...draft.conditions,
                      { field: about.conditionFields[0]!, op: 'in', values: [] },
                    ],
                  })
                }
                data-testid="rule-add-condition"
              >
                {t('editor.addCondition')}
              </Button>
            </div>
          </div>
        </FormSection>
      )}
      <FormSection title={t('editor.then')}>
        <div className="flex flex-col gap-3">
          {draft.actions.map((action) => (
            <ActionRow
              key={action.uid}
              action={action}
              about={about}
              options={options}
              onChange={(change) => patchAction(action.uid, change)}
              onRemove={
                draft.actions.length > 1
                  ? () => set({ actions: draft.actions.filter((a) => a.uid !== action.uid) })
                  : null
              }
            />
          ))}
          <div>
            <Button
              size="sm"
              leading={<Plus aria-hidden="true" />}
              disabled={draft.actions.length >= 5}
              onClick={() => set({ actions: [...draft.actions, newAction('task')] })}
              data-testid="rule-add-action"
            >
              {t('editor.addAction')}
            </Button>
          </div>
        </div>
      </FormSection>
      <Field label={t('editor.cap')}>
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={500}
          value={draft.hourlyCap}
          onChange={(e) => set({ hourlyCap: e.target.value })}
        />
      </Field>

      {approval && <Banner tone="info" title={t('editor.needsApproval')} />}
      {save.isError && <Banner tone="negative" title={errorText(save.error)} />}
      {tried.isError && <Banner tone="negative" title={errorText(tried.error)} />}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() => tried.mutate({ definition: definitionOf(draft, options) })}
          loading={tried.isPending}
          data-testid="rule-try"
        >
          {t('editor.try')}
        </Button>
        <span className="text-callout text-text-2">{t('editor.tryHelp')}</span>
        <span className="ml-auto flex flex-wrap gap-2">
          <Button onClick={() => router.back()}>{t('editor.cancel')}</Button>
          {approval ? (
            <Button
              variant="primary"
              type="submit"
              loading={save.isPending}
              data-testid="rule-save"
            >
              {t('editor.sendForApproval')}
            </Button>
          ) : (
            <>
              <Button type="submit" loading={save.isPending} data-testid="rule-save">
                {t('editor.save')}
              </Button>
              <Button
                variant="primary"
                onClick={() => submit(true)}
                loading={save.isPending}
                data-testid="rule-save-on"
              >
                {t('editor.saveOn')}
              </Button>
            </>
          )}
        </span>
      </div>

      {tried.data && <TryResult result={tried.data} />}
    </form>
  );
}

function TryResult({
  result,
}: {
  result: {
    total: number;
    matches: {
      personName: string | null;
      hasPerson: boolean;
      date: string | null;
      actions: { kind: string; recipientName: string | null; skip: string | null }[];
    }[];
  };
}) {
  const t = useTranslations('automation');
  return (
    <section className="flex flex-col gap-3" aria-live="polite" data-testid="rule-try-result">
      <h2 className="text-headline text-text">{t('editor.tryTitle')}</h2>
      <p className="text-callout text-text-2">{t('editor.tryEvents')}</p>
      {result.matches.length === 0 && (
        <p className="text-callout text-text-2">{t('editor.tryNone')}</p>
      )}
      {result.matches.length > 0 && (
        <Table label={t('editor.tryTitle')}>
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('editor.columns.for')}</TableHeaderCell>
              <TableHeaderCell>{t('editor.columns.does')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {result.matches.map((match, i) => (
              <TableRow key={i}>
                <TableCell header className="whitespace-normal py-2 align-top">
                  {match.personName ??
                    t(match.hasPerson ? 'detail.someoneOutside' : 'detail.schedule')}
                </TableCell>
                <TableCell className="whitespace-normal py-2 align-top text-text-2">
                  {match.actions.map((a, j) => (
                    <span key={j} className="block break-words">
                      {t(`actions.${a.kind}` as never)}
                      {a.recipientName ? ` · ${a.recipientName}` : ''}
                      {a.skip ? ` · ${t(`reasons.${a.skip}` as never)}` : ''}
                    </span>
                  ))}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {result.total > result.matches.length && (
        <p className="text-callout text-text-2">
          {t('editor.tryMore', { count: result.total - result.matches.length })}
        </p>
      )}
    </section>
  );
}

/** A new rule, or a new version of one. */
export function RuleEditorPage({ ruleId }: { ruleId: string | null }) {
  const t = useTranslations('automation');
  const options = trpc.automation.rules.options.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const rule = trpc.automation.rules.get.useQuery(
    { id: ruleId ?? '' },
    { enabled: ruleId !== null, retry: false, refetchOnWindowFocus: false },
  );
  const failed = options.isError ? options : ruleId && rule.isError ? rule : null;
  const version = rule.data?.proposed ?? rule.data?.active;
  const ready = options.data && (ruleId === null || rule.data);

  return (
    <Page width="reading">
      <PageHeader
        title={t(ruleId ? 'editor.editTitle' : 'editor.newTitle')}
        subtitle={t('editor.subtitle')}
        back={{
          href: ruleId ? `/staff/settings/automation/${ruleId}` : '/staff/settings/automation',
          label: t('detail.back'),
        }}
      />
      {failed ? (
        <LoadError query={failed} title={t('editor.loadError')} />
      ) : !ready ? (
        <div role="status" aria-busy="true" className="flex flex-col gap-3">
          <Skeleton className="h-12" rounded="card" />
          <Skeleton className="h-40" rounded="card" />
          <Skeleton className="h-40" rounded="card" />
        </div>
      ) : (
        <Editor
          ruleId={ruleId}
          options={options.data}
          initial={
            rule.data && version ? draftOf(rule.data.name, version.definition) : emptyDraft()
          }
        />
      )}
    </Page>
  );
}
