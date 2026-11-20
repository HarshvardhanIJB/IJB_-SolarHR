'use client';

import {
  Banner,
  Button,
  Checkbox,
  Combobox,
  Field,
  Input,
  RadioGroup,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { APPLICATION_CONSENT, STAFF_CONSENT_METHODS } from '@solarhr/module-recruitment/client';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useEscapeClose } from '../org-chart/use-escape';
import { useHiringErrorText, type RouterOutputs } from './hooks';

type Opening = RouterOutputs['hiring']['openings']['get'];
const SOURCES = ['walk_in', 'internal_move', 'referral', 'agency', 'job_board'] as const;
type Source = (typeof SOURCES)[number];
const NONE = '__none__';

/** HR enters an application for someone: marked as entered by staff, consent recorded. */
export function ApplicationEntrySheet({
  open,
  onOpenChange,
  opening,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  opening: Opening;
}) {
  const t = useTranslations('hiring.entry');
  const errorText = useHiringErrorText();
  const utils = trpc.useUtils();
  const agencies = trpc.hiring.sources.agencies.list.useQuery(undefined, {
    enabled: open,
    retry: false,
  });
  const positions = trpc.org.positions.list.useQuery(undefined, { enabled: open, retry: false });

  const blank = () => ({
    fullName: '',
    phone: '',
    email: '',
    years: '',
    location: '',
    notice: '',
    solar: 'no' as 'yes' | 'no',
    solarYears: '',
    summary: '',
    source: 'walk_in' as Source,
    agencyId: NONE,
    referrer: null as string | null,
    linkId: NONE,
    method: 'paper' as (typeof STAFF_CONSENT_METHODS)[number],
    consent: false,
  });
  useEscapeClose(open, () => onOpenChange(false));
  const [f, setF] = useState(blank);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (open) {
      setF(blank());
      setTouched(false);
    }
  }, [open]);
  const set = <K extends keyof ReturnType<typeof blank>>(
    key: K,
    value: ReturnType<typeof blank>[K],
  ) => setF((s) => ({ ...s, [key]: value }));

  const enter = trpc.hiring.applications.enter.useMutation({
    onSuccess: (application) => {
      toast({ title: t('saved', { number: application.number }), tone: 'positive' });
      void utils.hiring.invalidate();
      onOpenChange(false);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  const employees = useMemo(
    () =>
      (positions.data ?? [])
        .filter((p) => p.holder)
        .map((p) => ({ value: p.holder!.personId, label: p.holder!.fullName, hint: p.title })),
    [positions.data],
  );
  const boardLinks = opening.trackingLinks.filter(
    (l) => l.sourceTypeKey === 'job_board' && l.active,
  );
  const missing =
    f.fullName.trim().length < 2 ||
    f.phone.trim().length < 8 ||
    !f.consent ||
    (f.source === 'agency' && f.agencyId === NONE) ||
    (f.source === 'referral' && !f.referrer);

  const submit = () => {
    setTouched(true);
    if (missing) return;
    const years = f.years.trim() === '' ? null : Number(f.years);
    enter.mutate({
      openingId: opening.id,
      fullName: f.fullName.trim(),
      phone: f.phone.trim(),
      ...(f.email.trim() ? { email: f.email.trim() } : {}),
      ...(years !== null ? { totalExperienceYears: years } : {}),
      ...(f.location.trim() ? { currentLocation: f.location.trim() } : {}),
      ...(f.notice.trim() ? { noticePeriodDays: Number(f.notice) } : {}),
      solarExperience: f.solar === 'yes',
      ...(f.solar === 'yes' && f.solarYears.trim()
        ? { solarExperienceYears: Number(f.solarYears) }
        : {}),
      ...(f.summary.trim() ? { experienceSummary: f.summary.trim() } : {}),
      sourceKey: f.source,
      ...(f.source === 'agency' ? { agencyId: f.agencyId } : {}),
      ...(f.source === 'referral' && f.referrer ? { referrerPersonId: f.referrer } : {}),
      ...(f.source === 'job_board' && f.linkId !== NONE ? { trackingLinkId: f.linkId } : {}),
      consentMethod: f.method,
      consentConfirmed: true,
    });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('title')}
        description={t('description', { title: opening.publicTitle })}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={enter.isPending}
              onClick={submit}
              data-testid="entry-submit"
            >
              {t('submit')}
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
          <Field label={t('source')} required>
            <Select
              value={f.source}
              onValueChange={(v) => set('source', v as Source)}
              options={SOURCES.map((s) => ({ value: s, label: t(`sources.${s}`) }))}
            />
          </Field>
          {f.source === 'agency' && (
            <Field
              label={t('agency')}
              required
              {...(touched && f.agencyId === NONE ? { error: t('required') } : {})}
              hint={agencies.data?.find((a) => a.id === f.agencyId)?.feeTerms ?? t('agencyHint')}
            >
              <Select
                value={f.agencyId}
                onValueChange={(v) => set('agencyId', v)}
                options={[
                  { value: NONE, label: t('choose') },
                  ...(agencies.data ?? [])
                    .filter((a) => a.active)
                    .map((a) => ({ value: a.id, label: a.name })),
                ]}
              />
            </Field>
          )}
          {f.source === 'referral' && (
            <Field
              label={t('referrer')}
              required
              {...(touched && !f.referrer ? { error: t('required') } : {})}
            >
              <Combobox
                value={f.referrer}
                onValueChange={(v) => set('referrer', v)}
                options={employees}
                placeholder={t('choose')}
                searchPlaceholder={t('search')}
                emptyText={t('noEmployees')}
                aria-label={t('referrer')}
              />
            </Field>
          )}
          {f.source === 'job_board' && boardLinks.length > 0 && (
            <Field label={t('link')} optionalLabel={t('optional')}>
              <Select
                value={f.linkId}
                onValueChange={(v) => set('linkId', v)}
                options={[
                  { value: NONE, label: t('noLink') },
                  ...boardLinks.map((l) => ({ value: l.id, label: l.label })),
                ]}
              />
            </Field>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('name')}
              required
              {...(touched && f.fullName.trim().length < 2 ? { error: t('required') } : {})}
            >
              <Input
                value={f.fullName}
                onChange={(e) => set('fullName', e.target.value)}
                maxLength={120}
              />
            </Field>
            <Field
              label={t('phone')}
              required
              hint={t('phoneHint')}
              {...(touched && f.phone.trim().length < 8 ? { error: t('required') } : {})}
            >
              <Input
                type="tel"
                inputMode="tel"
                value={f.phone}
                onChange={(e) => set('phone', e.target.value)}
                autoComplete="off"
              />
            </Field>
            <Field label={t('email')} optionalLabel={t('optional')}>
              <Input
                type="email"
                value={f.email}
                onChange={(e) => set('email', e.target.value)}
                autoComplete="off"
              />
            </Field>
            <Field label={t('years')} optionalLabel={t('optional')}>
              <Input
                type="number"
                inputMode="decimal"
                min={0}
                max={60}
                step={0.5}
                value={f.years}
                onChange={(e) => set('years', e.target.value)}
              />
            </Field>
            <Field label={t('location')} optionalLabel={t('optional')}>
              <Input
                value={f.location}
                onChange={(e) => set('location', e.target.value)}
                maxLength={120}
              />
            </Field>
            <Field label={t('notice')} optionalLabel={t('optional')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                max={365}
                value={f.notice}
                onChange={(e) => set('notice', e.target.value)}
              />
            </Field>
          </div>
          <Field label={t('solar')}>
            <RadioGroup
              value={f.solar}
              onValueChange={(v) => set('solar', v as 'yes' | 'no')}
              aria-label={t('solar')}
              options={[
                { value: 'yes', label: t('yes') },
                { value: 'no', label: t('no') },
              ]}
            />
          </Field>
          {f.solar === 'yes' && (
            <Field label={t('solarYears')} optionalLabel={t('optional')}>
              <Input
                type="number"
                inputMode="decimal"
                min={0}
                max={60}
                step={0.5}
                value={f.solarYears}
                onChange={(e) => set('solarYears', e.target.value)}
              />
            </Field>
          )}
          <Field label={t('summary')} optionalLabel={t('optional')}>
            <Textarea
              value={f.summary}
              onChange={(e) => set('summary', e.target.value)}
              rows={3}
              maxLength={1500}
            />
          </Field>
          <Banner tone="info" title={t('consentTitle')}>
            {APPLICATION_CONSENT.text}
          </Banner>
          <Field label={t('method')}>
            <Select
              value={f.method}
              onValueChange={(v) => set('method', v as (typeof STAFF_CONSENT_METHODS)[number])}
              options={STAFF_CONSENT_METHODS.map((m) => ({ value: m, label: t(`methods.${m}`) }))}
            />
          </Field>
          <Field {...(touched && !f.consent ? { error: t('consentRequired') } : {})} label="">
            <Checkbox
              checked={f.consent}
              onCheckedChange={(v) => set('consent', v === true)}
              label={t('consentConfirm')}
            />
          </Field>
        </form>
      </SheetContent>
    </Sheet>
  );
}
