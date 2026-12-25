'use client';

import {
  Badge,
  Button,
  Checkbox,
  Combobox,
  DatePicker,
  EmptyState,
  Field,
  Page,
  PageHeader,
  PageSkeleton,
  Select,
  TabPanel,
  Tabs,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { dayFirst, type RuleView, type SetupOptions } from './hooks';
import { LinkButton, Note } from './parts';
import { CatalogueRow, FormSheet, TextField, useResetOnOpen, useSaved } from './setup-forms';

const CATEGORIES = ['safety', 'posh', 'technical', 'compliance', 'induction', 'other'] as const;

const whole = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v) : null);

function AddButton({
  label,
  onClick,
  testId,
}: {
  label: string;
  onClick: () => void;
  testId: string;
}) {
  return (
    <div className="mb-4">
      <Button leading={<Plus />} onClick={onClick} data-testid={testId}>
        {label}
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------------------ trainings */

type Training = {
  id: string;
  name: string;
  category: string;
  description: string;
  active: boolean;
};

export function TrainingSheet({
  open,
  onClose,
  training,
}: {
  open: boolean;
  onClose: () => void;
  training: Training | null;
}) {
  const t = useTranslations('learning.setup');
  const tc = useTranslations('learning.categories');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('safety');
  const [description, setDescription] = useState('');
  const [active, setActive] = useState(true);
  const save = trpc.learning.setup.saveTraining.useMutation({ onSuccess: useSaved(onClose) });
  useResetOnOpen(open, save.reset, () => {
    setName(training?.name ?? '');
    setCategory((training?.category as (typeof CATEGORIES)[number]) ?? 'safety');
    setDescription(training?.description ?? '');
    setActive(training?.active ?? true);
  });
  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={training ? t('editTraining') : t('newTraining')}
      testId="training-form"
      valid={name.trim() !== ''}
      busy={save.isPending}
      error={save.error}
      onSubmit={() =>
        save.mutate({
          ...(training ? { id: training.id } : {}),
          name,
          category,
          description,
          active,
        })
      }
    >
      <TextField
        label={t('name')}
        value={name}
        onChange={setName}
        required
        testId="training-name"
      />
      <Field label={t('category')}>
        <Select
          aria-label={t('category')}
          value={category}
          onValueChange={(v) => setCategory(v as (typeof CATEGORIES)[number])}
          options={CATEGORIES.map((c) => ({ value: c, label: tc(c) }))}
        />
      </Field>
      <TextField
        label={t('description')}
        value={description}
        onChange={setDescription}
        multiline
        maxLength={1000}
      />
      <Checkbox
        checked={active}
        onCheckedChange={(v) => setActive(v === true)}
        label={t('active')}
      />
    </FormSheet>
  );
}

function Trainings() {
  const t = useTranslations('learning.setup');
  const tc = useTranslations('learning.categories');
  const list = trpc.learning.catalogue.trainings.useQuery(undefined, { retry: false });
  const [sheet, setSheet] = useState<{ training: Training | null } | null>(null);
  return (
    <>
      <AddButton
        label={t('newTraining')}
        onClick={() => setSheet({ training: null })}
        testId="new-training"
      />
      <ul className="flex flex-col gap-3">
        {(list.data ?? []).map((row) => (
          <CatalogueRow
            key={row.id}
            testId="training-row"
            name={row.name}
            detail={tc(row.category as (typeof CATEGORIES)[number])}
            badges={!row.active && <Badge tone="neutral">{t('retired')}</Badge>}
            actions={
              <>
                <LinkButton href={`/staff/settings/learning/trainings/${row.id}`}>
                  {t('content')}
                </LinkButton>
                <Button onClick={() => setSheet({ training: row })}>{t('edit')}</Button>
              </>
            }
          />
        ))}
      </ul>
      <TrainingSheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        training={sheet?.training ?? null}
      />
    </>
  );
}

/* --------------------------------------------------------------------------------- skills */

type Skill = { id: string; name: string; category: string; description: string; active: boolean };

function SkillForm({
  open,
  onClose,
  skill,
}: {
  open: boolean;
  onClose: () => void;
  skill: Skill | null;
}) {
  const t = useTranslations('learning.setup');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [active, setActive] = useState(true);
  const save = trpc.learning.setup.saveSkill.useMutation({ onSuccess: useSaved(onClose) });
  useResetOnOpen(open, save.reset, () => {
    setName(skill?.name ?? '');
    setCategory(skill?.category ?? '');
    setDescription(skill?.description ?? '');
    setActive(skill?.active ?? true);
  });
  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={skill ? t('editSkill') : t('newSkill')}
      testId="skill-catalogue-form"
      valid={name.trim() !== ''}
      busy={save.isPending}
      error={save.error}
      onSubmit={() =>
        save.mutate({ ...(skill ? { id: skill.id } : {}), name, category, description, active })
      }
    >
      <TextField label={t('name')} value={name} onChange={setName} required maxLength={120} />
      <TextField label={t('group')} value={category} onChange={setCategory} maxLength={60} />
      <TextField
        label={t('description')}
        value={description}
        onChange={setDescription}
        multiline
        maxLength={500}
      />
      <Checkbox
        checked={active}
        onCheckedChange={(v) => setActive(v === true)}
        label={t('active')}
      />
    </FormSheet>
  );
}

function Skills() {
  const t = useTranslations('learning.setup');
  const list = trpc.learning.catalogue.skills.useQuery(undefined, { retry: false });
  const [sheet, setSheet] = useState<{ skill: Skill | null } | null>(null);
  return (
    <>
      <AddButton
        label={t('newSkill')}
        onClick={() => setSheet({ skill: null })}
        testId="new-skill"
      />
      <ul className="flex flex-col gap-3">
        {(list.data ?? []).map((row) => (
          <CatalogueRow
            key={row.id}
            testId="skill-catalogue-row"
            name={row.name}
            detail={row.category}
            badges={!row.active && <Badge tone="neutral">{t('retired')}</Badge>}
            actions={<Button onClick={() => setSheet({ skill: row })}>{t('edit')}</Button>}
          />
        ))}
      </ul>
      <SkillForm
        open={sheet !== null}
        onClose={() => setSheet(null)}
        skill={sheet?.skill ?? null}
      />
    </>
  );
}

/* --------------------------------------------------------------------------- certificates */

type CertificateType = {
  id: string;
  name: string;
  description: string;
  defaultIssuer: string;
  validityMonths: number | null;
  safetyCritical: boolean;
  requiresDocument: boolean;
  active: boolean;
};

function CertificateForm({
  open,
  onClose,
  type,
}: {
  open: boolean;
  onClose: () => void;
  type: CertificateType | null;
}) {
  const t = useTranslations('learning.setup');
  const [name, setName] = useState('');
  const [issuer, setIssuer] = useState('');
  const [months, setMonths] = useState('');
  const [safety, setSafety] = useState(false);
  const [needsFile, setNeedsFile] = useState(true);
  const [active, setActive] = useState(true);
  const save = trpc.learning.setup.saveCertificationType.useMutation({
    onSuccess: useSaved(onClose),
  });
  useResetOnOpen(open, save.reset, () => {
    setName(type?.name ?? '');
    setIssuer(type?.defaultIssuer ?? '');
    setMonths(type?.validityMonths ? String(type.validityMonths) : '');
    setSafety(type?.safetyCritical ?? false);
    setNeedsFile(type?.requiresDocument ?? true);
    setActive(type?.active ?? true);
  });
  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={type ? t('editCertificate') : t('newCertificate')}
      testId="certificate-type-form"
      valid={name.trim() !== '' && (months.trim() === '' || (whole(months) ?? 0) > 0)}
      busy={save.isPending}
      error={save.error}
      onSubmit={() =>
        save.mutate({
          ...(type ? { id: type.id } : {}),
          name,
          description: type?.description ?? '',
          defaultIssuer: issuer,
          validityMonths: whole(months),
          safetyCritical: safety,
          requiresDocument: needsFile,
          active,
        })
      }
    >
      <TextField label={t('name')} value={name} onChange={setName} required maxLength={120} />
      <TextField label={t('issuer')} value={issuer} onChange={setIssuer} />
      <TextField label={t('validityMonths')} value={months} onChange={setMonths} numeric />
      <Checkbox
        checked={safety}
        onCheckedChange={(v) => setSafety(v === true)}
        label={t('safetyCritical')}
      />
      <Checkbox
        checked={needsFile}
        onCheckedChange={(v) => setNeedsFile(v === true)}
        label={t('requiresDocument')}
      />
      <Checkbox
        checked={active}
        onCheckedChange={(v) => setActive(v === true)}
        label={t('active')}
      />
    </FormSheet>
  );
}

function Certificates() {
  const t = useTranslations('learning.setup');
  const list = trpc.learning.catalogue.certificationTypes.useQuery(undefined, { retry: false });
  const [sheet, setSheet] = useState<{ type: CertificateType | null } | null>(null);
  return (
    <>
      <AddButton
        label={t('newCertificate')}
        onClick={() => setSheet({ type: null })}
        testId="new-certificate-type"
      />
      <ul className="flex flex-col gap-3">
        {(list.data ?? []).map((row) => (
          <CatalogueRow
            key={row.id}
            testId="certificate-type-row"
            name={row.name}
            detail={
              row.validityMonths ? t('validFor', { months: row.validityMonths }) : t('noExpiry')
            }
            badges={
              <>
                {row.safetyCritical && <Badge tone="warning">{t('safetyCritical')}</Badge>}
                {!row.active && <Badge tone="neutral">{t('retired')}</Badge>}
              </>
            }
            actions={<Button onClick={() => setSheet({ type: row })}>{t('edit')}</Button>}
          />
        ))}
      </ul>
      <CertificateForm
        open={sheet !== null}
        onClose={() => setSheet(null)}
        type={sheet?.type ?? null}
      />
    </>
  );
}

/* ---------------------------------------------------------------------------------- rules */

function Picker({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: string; name: string }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const t = useTranslations('learning.setup');
  return (
    <Field label={label}>
      <Combobox
        multiple
        aria-label={label}
        placeholder={t('anyone')}
        value={value}
        onValueChange={onChange}
        options={options.map((o) => ({ value: o.id, label: o.name }))}
      />
    </Field>
  );
}

const seatChoices = (options: SetupOptions | undefined) =>
  (options?.seats ?? []).map((s) => ({ id: s.positionId, name: `${s.code} ${s.title}` }));

function RuleForm({
  open,
  onClose,
  rule,
  options,
}: {
  open: boolean;
  onClose: () => void;
  rule: RuleView | null;
  options: SetupOptions | undefined;
}) {
  const t = useTranslations('learning.setup');
  const today = useOrgToday();
  const trainings = trpc.learning.catalogue.trainings.useQuery(undefined, { enabled: open });
  const [name, setName] = useState('');
  const [trainingId, setTrainingId] = useState('');
  const [grades, setGrades] = useState<string[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [positions, setPositions] = useState<string[]>([]);
  const [locations, setLocations] = useState<string[]>([]);
  const [entities, setEntities] = useState<string[]>([]);
  const [joinersOnly, setJoinersOnly] = useState(false);
  const [dueDays, setDueDays] = useState('30');
  const [joinerDays, setJoinerDays] = useState('');
  const [repeat, setRepeat] = useState('');
  const [from, setFrom] = useState<string | null>(today);
  const save = trpc.learning.setup.saveRule.useMutation({ onSuccess: useSaved(onClose) });
  useResetOnOpen(open, save.reset, () => {
    setName(rule?.name ?? '');
    setTrainingId(rule?.trainingId ?? '');
    setGrades([...(rule?.gradeIds ?? [])]);
    setDepartments([...(rule?.departmentIds ?? [])]);
    setPositions([...(rule?.positionIds ?? [])]);
    setLocations([...(rule?.locationIds ?? [])]);
    setEntities([...(rule?.legalEntityIds ?? [])]);
    setJoinersOnly(rule?.joinersOnly ?? false);
    setDueDays(String(rule?.dueDays ?? 30));
    setJoinerDays(rule?.joinerDueDays != null ? String(rule.joinerDueDays) : '');
    setRepeat(rule?.repeatMonths ? String(rule.repeatMonths) : '');
    setFrom(today);
  });
  const valid =
    name.trim() !== '' &&
    trainingId !== '' &&
    from !== null &&
    whole(dueDays) !== null &&
    (joinerDays.trim() === '' || whole(joinerDays) !== null) &&
    (repeat.trim() === '' || (whole(repeat) ?? 0) > 0);
  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={rule ? t('changeRule') : t('newRule')}
      testId="rule-form"
      valid={valid}
      busy={save.isPending}
      error={save.error}
      onSubmit={() =>
        save.mutate({
          ...(rule ? { replaces: rule.id } : {}),
          name,
          trainingId,
          gradeIds: grades,
          departmentIds: departments,
          positionIds: positions,
          locationIds: locations,
          legalEntityIds: entities,
          joinersOnly,
          dueDays: whole(dueDays)!,
          joinerDueDays: whole(joinerDays),
          repeatMonths: whole(repeat),
          effectiveFrom: from!,
        })
      }
    >
      <TextField label={t('name')} value={name} onChange={setName} required testId="rule-name" />
      <Field label={t('training')} required>
        <Select
          aria-label={t('training')}
          placeholder={t('choose')}
          value={trainingId}
          onValueChange={setTrainingId}
          options={(trainings.data ?? [])
            .filter((x) => x.active)
            .map((x) => ({ value: x.id, label: x.name }))}
        />
      </Field>
      <Note>{t('whoHint')}</Note>
      <Picker
        label={t('grades')}
        options={options?.grades ?? []}
        value={grades}
        onChange={setGrades}
      />
      <Picker
        label={t('departments')}
        options={options?.departments ?? []}
        value={departments}
        onChange={setDepartments}
      />
      <Picker
        label={t('seats')}
        options={seatChoices(options)}
        value={positions}
        onChange={setPositions}
      />
      <Picker
        label={t('locations')}
        options={options?.locations ?? []}
        value={locations}
        onChange={setLocations}
      />
      <Picker
        label={t('entities')}
        options={options?.legalEntities ?? []}
        value={entities}
        onChange={setEntities}
      />
      <Checkbox
        checked={joinersOnly}
        onCheckedChange={(v) => setJoinersOnly(v === true)}
        label={t('joinersOnly')}
      />
      <TextField
        label={t('dueDays')}
        value={dueDays}
        onChange={setDueDays}
        numeric
        required
        testId="rule-due-days"
      />
      <TextField label={t('joinerDays')} value={joinerDays} onChange={setJoinerDays} numeric />
      <TextField label={t('repeatMonths')} value={repeat} onChange={setRepeat} numeric />
      <Field label={t('from')} required>
        <DatePicker aria-label={t('from')} value={from} onValueChange={setFrom} today={today} />
      </Field>
    </FormSheet>
  );
}

function Rules() {
  const t = useTranslations('learning.setup');
  const list = trpc.learning.setup.rules.useQuery(undefined, { retry: false });
  const options = trpc.learning.setup.options.useQuery(undefined, { retry: false });
  const [sheet, setSheet] = useState<{ rule: RuleView | null } | null>(null);
  const saved = useSaved(() => undefined);
  const end = trpc.learning.setup.endRule.useMutation({ onSuccess: saved });
  return (
    <>
      <AddButton label={t('newRule')} onClick={() => setSheet({ rule: null })} testId="new-rule" />
      {list.data?.length === 0 ? (
        <EmptyState
          illustration="documents"
          title={t('noRulesTitle')}
          description={t('noRulesText')}
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {(list.data ?? []).map((row) => (
            <CatalogueRow
              key={row.id}
              testId="rule-row"
              name={row.name}
              detail={[
                row.trainingName,
                t('dueWithin', { days: row.dueDays }),
                row.repeatMonths ? t('every', { months: row.repeatMonths }) : null,
                t('since', { date: dayFirst(row.effectiveFrom) }),
              ]
                .filter(Boolean)
                .join(' · ')}
              badges={
                <Badge tone={row.current ? 'positive' : 'neutral'}>
                  {row.current ? t('inForce') : t('notInForce')}
                </Badge>
              }
              actions={
                row.effectiveTo === null && (
                  <>
                    <Button onClick={() => setSheet({ rule: row })}>{t('change')}</Button>
                    <Button onClick={() => end.mutate({ id: row.id })}>{t('end')}</Button>
                  </>
                )
              }
            />
          ))}
        </ul>
      )}
      <RuleForm
        open={sheet !== null}
        onClose={() => setSheet(null)}
        rule={sheet?.rule ?? null}
        options={options.data}
      />
    </>
  );
}

/* --------------------------------------------------------------------------- requirements */

function RequirementForm({
  open,
  onClose,
  options,
}: {
  open: boolean;
  onClose: () => void;
  options: SetupOptions | undefined;
}) {
  const t = useTranslations('learning.setup');
  const today = useOrgToday();
  const types = trpc.learning.catalogue.certificationTypes.useQuery(undefined, { enabled: open });
  const skills = trpc.learning.catalogue.skills.useQuery(undefined, { enabled: open });
  const levels = trpc.learning.record.levels.useQuery(undefined, { enabled: open });
  const [positionId, setPositionId] = useState<string | null>(null);
  const [what, setWhat] = useState('');
  const [level, setLevel] = useState('');
  const save = trpc.learning.setup.addRequirement.useMutation({ onSuccess: useSaved(onClose) });
  useResetOnOpen(open, save.reset, () => {
    setPositionId(null);
    setWhat('');
    setLevel('');
  });
  const skill = what.startsWith('skill:');
  const valid = positionId !== null && what !== '' && (!skill || level !== '');
  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={t('newRequirement')}
      testId="requirement-form"
      valid={valid}
      busy={save.isPending}
      error={save.error}
      onSubmit={() =>
        save.mutate({
          positionId: positionId!,
          certificationTypeId: skill ? null : what.slice('certificate:'.length),
          skillId: skill ? what.slice('skill:'.length) : null,
          minLevel: skill ? Number(level) : null,
          effectiveFrom: today,
        })
      }
    >
      <Field label={t('seat')} required>
        <Combobox
          aria-label={t('seat')}
          placeholder={t('choose')}
          value={positionId}
          onValueChange={setPositionId}
          options={seatChoices(options).map((o) => ({ value: o.id, label: o.name }))}
        />
      </Field>
      <Field label={t('needs')} required>
        <Select
          aria-label={t('needs')}
          placeholder={t('choose')}
          value={what}
          onValueChange={setWhat}
          options={[
            ...(types.data ?? [])
              .filter((x) => x.active)
              .map((x) => ({
                value: `certificate:${x.id}`,
                label: t('certificateNamed', { name: x.name }),
              })),
            ...(skills.data ?? [])
              .filter((x) => x.active)
              .map((x) => ({ value: `skill:${x.id}`, label: t('skillNamed', { name: x.name }) })),
          ]}
        />
      </Field>
      {skill && (
        <Field label={t('atLeast')} required>
          <Select
            aria-label={t('atLeast')}
            placeholder={t('choose')}
            value={level}
            onValueChange={setLevel}
            options={(levels.data ?? []).map((name, i) => ({ value: String(i + 1), label: name }))}
          />
        </Field>
      )}
    </FormSheet>
  );
}

function Requirements() {
  const t = useTranslations('learning.setup');
  const list = trpc.learning.setup.requirements.useQuery(undefined, { retry: false });
  const options = trpc.learning.setup.options.useQuery(undefined, { retry: false });
  const types = trpc.learning.catalogue.certificationTypes.useQuery(undefined, { retry: false });
  const skills = trpc.learning.catalogue.skills.useQuery(undefined, { retry: false });
  const levels = trpc.learning.record.levels.useQuery(undefined, { retry: false });
  const [open, setOpen] = useState(false);
  const saved = useSaved(() => undefined);
  const end = trpc.learning.setup.endRequirement.useMutation({ onSuccess: saved });
  const nameOf = (row: {
    certificationTypeId: string | null;
    skillId: string | null;
    minLevel: number | null;
  }) =>
    row.certificationTypeId
      ? t('certificateNamed', {
          name: types.data?.find((x) => x.id === row.certificationTypeId)?.name ?? '',
        })
      : `${t('skillNamed', { name: skills.data?.find((x) => x.id === row.skillId)?.name ?? '' })} · ${
          levels.data?.[(row.minLevel ?? 1) - 1] ?? ''
        }`;
  return (
    <>
      <AddButton
        label={t('newRequirement')}
        onClick={() => setOpen(true)}
        testId="new-requirement"
      />
      {list.data?.length === 0 ? (
        <EmptyState
          illustration="org"
          title={t('noRequirementsTitle')}
          description={t('noRequirementsText')}
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {(list.data ?? []).map((row) => (
            <CatalogueRow
              key={row.id}
              testId="requirement-row"
              name={`${row.positionCode} ${row.positionTitle}`}
              detail={nameOf(row)}
              actions={
                row.effectiveTo === null && (
                  <Button onClick={() => end.mutate({ id: row.id })}>{t('end')}</Button>
                )
              }
            />
          ))}
        </ul>
      )}
      <RequirementForm open={open} onClose={() => setOpen(false)} options={options.data} />
    </>
  );
}

/* ---------------------------------------------------------------------------------- plans */

type Plan = {
  id: string;
  name: string;
  gradeIds: string[];
  positionIds: string[];
  trainingIds: string[];
  active: boolean;
};

function PlanForm({
  open,
  onClose,
  plan,
  options,
}: {
  open: boolean;
  onClose: () => void;
  plan: Plan | null;
  options: SetupOptions | undefined;
}) {
  const t = useTranslations('learning.setup');
  const trainings = trpc.learning.catalogue.trainings.useQuery(undefined, { enabled: open });
  const [name, setName] = useState('');
  const [grades, setGrades] = useState<string[]>([]);
  const [positions, setPositions] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [active, setActive] = useState(true);
  const save = trpc.learning.setup.savePlan.useMutation({ onSuccess: useSaved(onClose) });
  useResetOnOpen(open, save.reset, () => {
    setName(plan?.name ?? '');
    setGrades(plan?.gradeIds ?? []);
    setPositions(plan?.positionIds ?? []);
    setChosen(plan?.trainingIds ?? []);
    setActive(plan?.active ?? true);
  });
  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={plan ? t('editPlan') : t('newPlan')}
      testId="plan-form"
      valid={name.trim() !== '' && chosen.length > 0 && grades.length + positions.length > 0}
      busy={save.isPending}
      error={save.error}
      onSubmit={() =>
        save.mutate({
          ...(plan ? { id: plan.id } : {}),
          name,
          gradeIds: grades,
          positionIds: positions,
          trainingIds: chosen,
          active,
        })
      }
    >
      <TextField label={t('name')} value={name} onChange={setName} required />
      <Picker
        label={t('grades')}
        options={options?.grades ?? []}
        value={grades}
        onChange={setGrades}
      />
      <Picker
        label={t('seats')}
        options={seatChoices(options)}
        value={positions}
        onChange={setPositions}
      />
      <Picker
        label={t('planTrainings')}
        options={(trainings.data ?? []).filter((x) => x.active)}
        value={chosen}
        onChange={setChosen}
      />
      <Checkbox
        checked={active}
        onCheckedChange={(v) => setActive(v === true)}
        label={t('active')}
      />
    </FormSheet>
  );
}

function Plans() {
  const t = useTranslations('learning.setup');
  const list = trpc.learning.setup.plans.useQuery(undefined, { retry: false });
  const options = trpc.learning.setup.options.useQuery(undefined, { retry: false });
  const [sheet, setSheet] = useState<{ plan: Plan | null } | null>(null);
  return (
    <>
      <AddButton label={t('newPlan')} onClick={() => setSheet({ plan: null })} testId="new-plan" />
      {list.data?.length === 0 ? (
        <EmptyState
          illustration="documents"
          title={t('noPlansTitle')}
          description={t('noPlansText')}
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {(list.data ?? []).map((row) => (
            <CatalogueRow
              key={row.id}
              testId="plan-row"
              name={row.name}
              detail={t('planSize', { count: row.trainingIds.length })}
              badges={!row.active && <Badge tone="neutral">{t('retired')}</Badge>}
              actions={<Button onClick={() => setSheet({ plan: row })}>{t('edit')}</Button>}
            />
          ))}
        </ul>
      )}
      <PlanForm
        open={sheet !== null}
        onClose={() => setSheet(null)}
        plan={sheet?.plan ?? null}
        options={options.data}
      />
    </>
  );
}

/* ------------------------------------------------------------------------------ reminders */

type Settings = {
  certReminderDays: number[];
  dueSoonDays: number;
  renewalLeadDays: number;
  overdueRepeatDays: number;
  creditMonths: number;
  skillLevels: string[];
};

function ReminderForm({ settings }: { settings: Settings }) {
  const t = useTranslations('learning.setup');
  const [days, setDays] = useState(settings.certReminderDays.join(', '));
  const [soon, setSoon] = useState(String(settings.dueSoonDays));
  const [lead, setLead] = useState(String(settings.renewalLeadDays));
  const [repeat, setRepeat] = useState(String(settings.overdueRepeatDays));
  const [credit, setCredit] = useState(String(settings.creditMonths));
  const [levels, setLevels] = useState(settings.skillLevels.join(', '));
  const save = trpc.learning.setup.saveSettings.useMutation({
    onSuccess: useSaved(() => undefined),
  });
  const list = days
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .map(whole);
  const names = levels
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const valid =
    list.every((v) => v !== null) &&
    whole(soon) !== null &&
    whole(lead) !== null &&
    (whole(repeat) ?? 0) > 0 &&
    (whole(credit) ?? 0) > 0 &&
    names.length >= 2;
  return (
    <form
      className="flex max-w-md flex-col gap-5"
      data-testid="reminder-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid)
          save.mutate({
            certReminderDays: list as number[],
            dueSoonDays: whole(soon)!,
            renewalLeadDays: whole(lead)!,
            overdueRepeatDays: whole(repeat)!,
            creditMonths: whole(credit)!,
            skillLevels: names,
          });
      }}
    >
      <TextField label={t('certDays')} value={days} onChange={setDays} testId="cert-days" />
      <TextField label={t('dueSoonDays')} value={soon} onChange={setSoon} numeric />
      <TextField label={t('renewalDays')} value={lead} onChange={setLead} numeric />
      <TextField label={t('repeatDays')} value={repeat} onChange={setRepeat} numeric />
      <TextField label={t('creditMonths')} value={credit} onChange={setCredit} numeric />
      <TextField label={t('levels')} value={levels} onChange={setLevels} />
      <Button variant="primary" type="submit" disabled={!valid} loading={save.isPending}>
        {t('save')}
      </Button>
    </form>
  );
}

function Reminders() {
  const query = trpc.learning.setup.settings.useQuery(undefined, { retry: false });
  if (query.isError && !query.data) return <LoadError query={query} />;
  return query.data ? <ReminderForm settings={query.data} /> : null;
}

const TABS = [
  'trainings',
  'rules',
  'certificates',
  'skills',
  'requirements',
  'plans',
  'reminders',
] as const;

export function LearningSetupPage() {
  const t = useTranslations('learning.setup');
  const check = trpc.learning.setup.options.useQuery(undefined, { retry: false });
  if (check.isLoading) return <PageSkeleton kind="collection" label={t('loading')} />;
  if (check.isError && !check.data) {
    return (
      <Page>
        <LoadError query={check} />
      </Page>
    );
  }
  return (
    <Page>
      <div data-testid="learning-setup">
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        <Tabs
          aria-label={t('title')}
          defaultValue="trainings"
          items={TABS.map((value) => ({ value, label: t(`tabs.${value}`) }))}
        >
          <TabPanel value="trainings">
            <Trainings />
          </TabPanel>
          <TabPanel value="rules">
            <Rules />
          </TabPanel>
          <TabPanel value="certificates">
            <Certificates />
          </TabPanel>
          <TabPanel value="skills">
            <Skills />
          </TabPanel>
          <TabPanel value="requirements">
            <Requirements />
          </TabPanel>
          <TabPanel value="plans">
            <Plans />
          </TabPanel>
          <TabPanel value="reminders">
            <Reminders />
          </TabPanel>
        </Tabs>
      </div>
    </Page>
  );
}
