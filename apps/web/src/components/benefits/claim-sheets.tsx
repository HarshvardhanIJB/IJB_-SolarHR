'use client';

import {
  Banner,
  Button,
  DatePicker,
  Field,
  Input,
  MoneyInput,
  Select,
  Sheet,
  SheetContent,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { CLAIM_NEXT, type ClaimStatus } from '@solarhr/module-benefits/client';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { useBenefitError } from './hooks';
import type { ClaimRow } from './hooks';

export interface ClaimMemberOption {
  memberId: string;
  label: string;
}

/** Record a claim: which hospital, which dates, how much. Nothing about the illness. */
export function RecordClaimSheet({
  open,
  onClose,
  mode,
  members,
}: {
  open: boolean;
  onClose: () => void;
  mode: 'own' | 'staff';
  members: ClaimMemberOption[];
}) {
  const t = useTranslations('benefits.claim');
  const tc = useTranslations('benefits.common');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const [memberId, setMemberId] = useState('');
  const [claimMode, setClaimMode] = useState<'cashless' | 'reimbursement'>('cashless');
  const [hospital, setHospital] = useState('');
  const [admitted, setAdmitted] = useState<string | null>(today);
  const [discharged, setDischarged] = useState<string | null>(null);
  const [claimed, setClaimed] = useState<bigint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);

  const done = {
    onSuccess: () => {
      toast({ title: t('recorded'), tone: 'positive' });
      void utils.benefits.invalidate();
      setHospital('');
      setClaimed(null);
      setDischarged(null);
      setAttempted(false);
      onClose();
    },
    onError: (e: unknown) => setError(errorText(e)),
  };
  const own = trpc.benefits.mine.recordClaim.useMutation(done);
  const staff = trpc.benefits.claims.record.useMutation(done);
  const incomplete = !memberId || hospital.trim().length < 2 || !admitted || claimed === null;

  const submit = () => {
    setError(null);
    setAttempted(true);
    if (incomplete) return;
    const input = {
      memberId,
      mode: claimMode,
      hospital: hospital.trim(),
      admittedOn: admitted!,
      dischargedOn: discharged,
      claimed: claimed!.toString(),
    };
    if (mode === 'own') own.mutate(input);
    else staff.mutate(input);
  };

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('newTitle')}
        description={t('newBody')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={own.isPending || staff.isPending}
              onClick={submit}
              data-testid="claim-submit"
            >
              {t('record')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('patient')} required>
            <Select
              value={memberId}
              onValueChange={setMemberId}
              options={members.map((m) => ({ value: m.memberId, label: m.label }))}
              placeholder={t('pickPatient')}
              aria-label={t('patient')}
            />
          </Field>
          <Field label={t('mode')} required>
            <Select
              value={claimMode}
              onValueChange={(v) => setClaimMode(v as 'cashless' | 'reimbursement')}
              options={[
                { value: 'cashless', label: t('modes.cashless') },
                { value: 'reimbursement', label: t('modes.reimbursement') },
              ]}
              aria-label={t('mode')}
            />
          </Field>
          <Field label={t('hospital')} required>
            <Input
              value={hospital}
              maxLength={160}
              onChange={(e) => setHospital(e.target.value)}
              aria-label={t('hospital')}
              data-testid="claim-hospital"
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('admitted')} required>
              <DatePicker
                value={admitted}
                onValueChange={setAdmitted}
                max={today}
                aria-label={t('admitted')}
              />
            </Field>
            <Field label={t('discharged')}>
              <DatePicker
                value={discharged}
                onValueChange={setDischarged}
                {...(admitted ? { min: admitted } : {})}
                aria-label={t('discharged')}
              />
            </Field>
          </div>
          <Field label={t('claimed')} required>
            <MoneyInput
              value={claimed}
              onValueChange={setClaimed}
              aria-label={t('claimed')}
              data-testid="claim-amount"
            />
          </Field>
          {attempted && incomplete && <Banner tone="negative" title={t('incomplete')} />}
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** The next step of a claim and its date (an approved or settled step carries its amount). */
export function ClaimStepSheet({
  claim,
  onClose,
  mode,
}: {
  claim: Pick<ClaimRow, 'id' | 'status' | 'admittedOn'> | null;
  onClose: () => void;
  mode: 'own' | 'staff';
}) {
  const t = useTranslations('benefits.claim');
  const tc = useTranslations('benefits.common');
  const status = useTranslations('benefits.status.claim');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const next = claim ? CLAIM_NEXT[claim.status as ClaimStatus] : [];
  const [to, setTo] = useState('');
  const [on, setOn] = useState<string | null>(today);
  const [amount, setAmount] = useState<bigint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const needsAmount = to === 'approved' || to === 'settled';

  const done = {
    onSuccess: () => {
      toast({ title: t('moved'), tone: 'positive' });
      void utils.benefits.invalidate();
      setTo('');
      setAmount(null);
      onClose();
    },
    onError: (e: unknown) => setError(errorText(e)),
  };
  const own = trpc.benefits.mine.claimStep.useMutation(done);
  const staff = trpc.benefits.claims.step.useMutation(done);

  const submit = () => {
    setError(null);
    if (!claim || !to || !on || (needsAmount && amount === null)) {
      setError(t('incomplete'));
      return;
    }
    const input = {
      claimId: claim.id,
      status: to as ClaimStatus,
      onDate: on,
      approved: to === 'approved' ? amount!.toString() : null,
      settled: to === 'settled' ? amount!.toString() : null,
    };
    if (mode === 'own') own.mutate(input);
    else staff.mutate(input);
  };

  return (
    <Sheet open={claim !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('stepTitle')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={own.isPending || staff.isPending}
              onClick={submit}
              data-testid="step-submit"
            >
              {tc('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('newStatus')} required>
            <Select
              value={to}
              onValueChange={setTo}
              options={next.map((s) => ({ value: s, label: status(s) }))}
              placeholder={t('pickStatus')}
              aria-label={t('newStatus')}
            />
          </Field>
          <Field label={t('stepDate')} required>
            <DatePicker
              value={on}
              onValueChange={setOn}
              {...(claim ? { min: claim.admittedOn } : {})}
              max={today}
              aria-label={t('stepDate')}
            />
          </Field>
          {needsAmount && (
            <Field label={t(to === 'approved' ? 'approvedAmount' : 'settledAmount')} required>
              <MoneyInput
                value={amount}
                onValueChange={setAmount}
                aria-label={t(to === 'approved' ? 'approvedAmount' : 'settledAmount')}
                data-testid="step-amount"
              />
            </Field>
          )}
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
