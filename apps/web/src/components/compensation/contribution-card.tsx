'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  DatePicker,
  DescriptionList,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  Switch,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Pencil } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import {
  loose,
  rupees,
  useCompError,
  useDefaultDate,
  type ContributionOverview,
  type LooseT,
} from './hooks';

type View = NonNullable<ContributionOverview['current']>;

const yes = (t: LooseT, v: boolean) => (v ? t('yes') : t('no'));

/** Contribution settings of one employment (PF, ESI, professional tax, welfare fund, minimum wage). */
export function ContributionCard({ employmentId }: { employmentId: string }) {
  const t = useTranslations('compensation.contrib');
  const q = trpc.compensation.contributions.overview.useQuery({ employmentId }, { retry: false });
  const utils = trpc.useUtils();
  const [editing, setEditing] = useState(false);
  if (q.isLoadingError) return null;
  if (!q.data) return <Skeleton className="h-40 w-full" />;
  const c = q.data.current;
  const refresh = () => void utils.compensation.contributions.invalidate();
  return (
    <Card data-testid="contribution-card">
      {/* A refresh that failed leaves the settings on screen with the error above them. */}
      {q.isError && (
        <div className="mb-4">
          <LoadError query={q} />
        </div>
      )}
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          q.data.canManage && !q.data.pending ? (
            <Button size="sm" leading={<Pencil />} onClick={() => setEditing(true)}>
              {c ? t('change') : t('set')}
            </Button>
          ) : undefined
        }
      />
      {c ? (
        <DescriptionList
          columns={2}
          items={[
            { label: t('from'), value: <span className="num">{formatDate(c.effectiveFrom)}</span> },
            { label: t('state'), value: c.stateCode },
            { label: t('pf'), value: c.pfMember ? t('pfMember') : t('notMember') },
            {
              label: t('pfBasis'),
              value: c.pfMember ? (c.pfRestrictToCeiling ? t('restricted') : t('full')) : '—',
            },
            { label: t('eps'), value: c.pfMember ? yes(loose(t), c.pfEpsMember) : '—' },
            {
              label: t('vpf'),
              value:
                c.pfVoluntary.kind === 'none'
                  ? t('none')
                  : c.pfVoluntary.kind === 'amount'
                    ? t('vpfAmount', { value: rupees(c.pfVoluntary.paise) })
                    : t('vpfPercent', { value: c.pfVoluntary.percent }),
            },
            { label: t('esiDisabled'), value: yes(loose(t), c.esiIsDisabled) },
            {
              label: t('pt'),
              value:
                [c.ptIsWoman ? t('woman') : null, c.ptExempt ? t('exempt') : null]
                  .filter(Boolean)
                  .join(' · ') || t('standard'),
            },
            { label: t('lwf'), value: yes(loose(t), c.lwfApplicable) },
            {
              label: t('minWage'),
              value: c.minWage ? `${c.minWage.zone} / ${c.minWage.skill}` : t('notApplicable'),
            },
          ]}
        />
      ) : (
        <p className="text-callout text-text-2">{t('none')}</p>
      )}
      {q.data.pending && (
        <div className="mt-4 flex flex-col gap-2">
          <Banner
            tone="info"
            title={t('pending', { date: formatDate(q.data.pending.effectiveFrom) })}
          />
          {q.data.pending.approvalRequestId && (
            <ApprovalPanel requestId={q.data.pending.approvalRequestId} onDecided={refresh} />
          )}
        </div>
      )}
      <ContributionSheet
        key={editing ? 'open' : 'closed'}
        open={editing}
        onClose={() => setEditing(false)}
        employmentId={employmentId}
        base={c}
        seatState={q.data.seatState}
      />
    </Card>
  );
}

function ContributionSheet({
  open,
  onClose,
  employmentId,
  base,
  seatState,
}: {
  open: boolean;
  onClose: () => void;
  employmentId: string;
  base: View | null;
  seatState: string | null;
}) {
  const t = useTranslations('compensation.contrib');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const utils = trpc.useUtils();
  const states = trpc.compensation.structures.states.useQuery(undefined, { retry: false });
  const [from, setFrom] = useDefaultDate();
  const [pfMember, setPfMember] = useState(base?.pfMember ?? true);
  const [restrict, setRestrict] = useState(base?.pfRestrictToCeiling ?? true);
  const [eps, setEps] = useState(base?.pfEpsMember ?? true);
  const [vpfKind, setVpfKind] = useState<'none' | 'amount' | 'percent'>(
    base?.pfVoluntary.kind ?? 'none',
  );
  const [vpfValue, setVpfValue] = useState(
    base?.pfVoluntary.kind === 'amount'
      ? String(Number(BigInt(base.pfVoluntary.paise) / 100n))
      : base?.pfVoluntary.kind === 'percent'
        ? base.pfVoluntary.percent
        : '',
  );
  const [esiDisabled, setEsiDisabled] = useState(base?.esiIsDisabled ?? false);
  const [esiWaiver, setEsiWaiver] = useState(base?.esiWithinDisabilityWaiver ?? false);
  const [state, setState] = useState(base?.stateCode ?? seatState ?? '');
  const [woman, setWoman] = useState(base?.ptIsWoman ?? false);
  const [exempt, setExempt] = useState(base?.ptExempt ?? false);
  const [lwf, setLwf] = useState(base?.lwfApplicable ?? true);
  const [zone, setZone] = useState(base?.minWage?.zone ?? '');
  const [skill, setSkill] = useState(base?.minWage?.skill ?? '');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const propose = trpc.compensation.contributions.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('proposed'), tone: 'positive' });
      void utils.compensation.contributions.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    if (!from) return;
    const pfVoluntary =
      vpfKind === 'none' || !pfMember
        ? ({ kind: 'none' } as const)
        : vpfKind === 'amount'
          ? ({
              kind: 'amount',
              paise: String(BigInt(Math.round(Number(vpfValue || '0'))) * 100n),
            } as const)
          : ({ kind: 'percent', percent: vpfValue || '0' } as const);
    propose.mutate({
      employmentId,
      setting: {
        effectiveFrom: from,
        pfMember,
        pfRestrictToCeiling: restrict,
        pfEpsMember: pfMember && eps,
        pfVoluntary,
        esiIsDisabled: esiDisabled,
        esiWithinDisabilityWaiver: esiWaiver,
        stateCode: state,
        ptIsWoman: woman,
        ptExempt: exempt,
        lwfApplicable: lwf,
        minWage: zone && skill ? { zone, skill } : null,
        note: note.trim() ? note : null,
      },
    });
  };
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('sheetTitle')}
        description={t('sheetBody')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button variant="primary" loading={propose.isPending} onClick={submit}>
              {t('propose')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label={t('from')} required>
            <DatePicker value={from} onValueChange={setFrom} />
          </Field>
          <Switch checked={pfMember} onCheckedChange={setPfMember} label={t('fields.pfMember')} />
          {pfMember && (
            <>
              <Switch
                checked={restrict}
                onCheckedChange={setRestrict}
                label={t('fields.restrict')}
                description={t('fields.restrictHint')}
              />
              <Switch checked={eps} onCheckedChange={setEps} label={t('fields.eps')} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('fields.vpf')}>
                  <Select
                    value={vpfKind}
                    onValueChange={(v) => setVpfKind(v as typeof vpfKind)}
                    options={[
                      { value: 'none', label: t('none') },
                      { value: 'amount', label: t('fields.vpfAmount') },
                      { value: 'percent', label: t('fields.vpfPercent') },
                    ]}
                  />
                </Field>
                {vpfKind !== 'none' && (
                  <Field
                    label={
                      vpfKind === 'amount'
                        ? t('fields.vpfAmountValue')
                        : t('fields.vpfPercentValue')
                    }
                  >
                    <Input
                      inputMode="decimal"
                      value={vpfValue}
                      onChange={(e) => setVpfValue(e.target.value)}
                    />
                  </Field>
                )}
              </div>
            </>
          )}
          <Switch
            checked={esiDisabled}
            onCheckedChange={setEsiDisabled}
            label={t('fields.esiDisabled')}
          />
          {esiDisabled && (
            <Switch
              checked={esiWaiver}
              onCheckedChange={setEsiWaiver}
              label={t('fields.esiWaiver')}
            />
          )}
          <Field label={t('fields.state')} hint={t('fields.stateHint')} required>
            <Select
              value={state}
              onValueChange={setState}
              options={[...new Set([...(states.data ?? []), ...(state ? [state] : [])])].map(
                (s) => ({ value: s, label: s }),
              )}
              placeholder={t('fields.pickState')}
            />
          </Field>
          <Switch checked={woman} onCheckedChange={setWoman} label={t('fields.woman')} />
          <Switch checked={exempt} onCheckedChange={setExempt} label={t('fields.exempt')} />
          <Switch checked={lwf} onCheckedChange={setLwf} label={t('fields.lwf')} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={t('fields.zone')}
              hint={t('fields.minWageHint')}
              optionalLabel={tc('optional')}
            >
              <Input value={zone} onChange={(e) => setZone(e.target.value)} />
            </Field>
            <Field label={t('fields.skill')} optionalLabel={tc('optional')}>
              <Input value={skill} onChange={(e) => setSkill(e.target.value)} />
            </Field>
          </div>
          <Field label={t('fields.note')} optionalLabel={tc('optional')}>
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {error && <Banner tone="negative" title={error} />}
          <Badge>{t('approvalNote')}</Badge>
        </form>
      </SheetContent>
    </Sheet>
  );
}
