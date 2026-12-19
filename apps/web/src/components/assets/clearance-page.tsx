'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Field,
  Input,
  MoneyInput,
  Page,
  PageHeader,
  PageSkeleton,
  Select,
  toast,
} from '@solarhr/ui';
import { CLEARANCE_OUTCOMES, type ClearanceOutcome } from '@solarhr/module-assets/pure';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs } from '../org/hooks';
import { ApprovalActions } from '../records/approval-actions';
import { NoOtherApprover } from '../records/no-other-approver';
import { DateField, day, money, Row, useErrorText, useFail, useNs } from '../records/shared';
import { LoadError } from '../load-error';

type View = RouterOutputs['assets']['clearance']['get'];
type Line = NonNullable<View['clearance']>['lines'][number];

function LineEditor({ line, onSaved }: { line: Line; onSaved: () => void }) {
  const t = useNs('assets.clearance');
  const to = useNs('assets.outcome');
  const fail = useFail();
  const save = trpc.assets.clearance.setLine.useMutation();
  const [outcome, setOutcome] = useState<ClearanceOutcome | ''>(
    line.outcome === 'pending' ? '' : line.outcome,
  );
  // Null = take the policy's figure.
  const [amount, setAmount] = useState<bigint | null>(
    line.adjustReason ? BigInt(line.finalPaise) : null,
  );
  const [reason, setReason] = useState(line.adjustReason ?? '');
  return (
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <Field label={t('outcome')}>
        <Select
          value={outcome}
          onValueChange={(v) => {
            setOutcome(v as ClearanceOutcome);
            setAmount(null);
            setReason('');
          }}
          options={CLEARANCE_OUTCOMES.map((o) => ({ value: o, label: to(o) }))}
        />
      </Field>
      <Field label={t('recover')}>
        <MoneyInput
          value={amount ?? (line.outcome === outcome ? BigInt(line.finalPaise) : null)}
          onValueChange={setAmount}
        />
      </Field>
      {amount !== null && (
        <Field label={t('reason')} className="sm:col-span-2">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
      <div className="sm:col-span-2">
        <Button
          size="sm"
          disabled={!outcome}
          loading={save.isPending}
          data-testid="save-line"
          onClick={() =>
            outcome &&
            save.mutate(
              {
                lineId: line.id,
                outcome,
                finalPaise: amount === null ? null : String(amount),
                adjustReason: reason || null,
              },
              {
                onSuccess: () => {
                  toast({ title: t('saved'), tone: 'positive' });
                  onSaved();
                },
                onError: fail,
              },
            )
          }
        >
          {t('save')}
        </Button>
      </div>
    </div>
  );
}

/** The assets side of one person's exit. */
export function ClearancePage({ personId }: { personId: string }) {
  const t = useNs('assets.clearance');
  const to = useNs('assets.outcome');
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const query = trpc.assets.clearance.get.useQuery({ personId }, { retry: false });
  const open = trpc.assets.clearance.open.useMutation();
  const setDate = trpc.assets.clearance.setDate.useMutation();
  const submit = trpc.assets.clearance.submit.useMutation();
  const cancel = trpc.assets.clearance.cancel.useMutation();
  const approve = trpc.assets.clearance.approve.useMutation();
  const decided = useNs('records.decide');
  const refresh = () => void utils.assets.invalidate();

  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="record" label={t('held')} />;
  const { person, clearance, outstanding, can } = query.data;
  const editable = clearance?.status === 'draft' && can.prepare;

  return (
    <Page width="reading">
      <PageHeader
        back={{ href: '/staff/assets/clearance', label: t('back') }}
        title={t('title', { name: person.name })}
        subtitle={t('subtitle')}
        meta={
          <span className="text-callout text-text-2">
            {[person.employeeCode, person.title, person.department].filter(Boolean).join(' · ')}
          </span>
        }
      />
      {/* A refresh that failed leaves the clearance on screen with the error above it. */}
      {query.isError && (
        <div className="mb-6">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      {clearance?.status === 'approved' && (
        <Banner tone="positive" title={t('approvedTitle')} className="mb-6">
          {t('approvedBody')}
        </Banner>
      )}
      {clearance?.status === 'pending' && clearance.approvalRequestId && (
        <NoOtherApprover requestId={clearance.approvalRequestId} takeBack />
      )}
      {clearance?.returnedReason && (
        <Banner tone="warning" title={t('returnedTitle')} className="mb-6">
          {t('returnedBody')}
        </Banner>
      )}
      {can.recordMissing && (
        <Button asChild className="mb-6">
          <Link
            href={`/staff/assets/handovers/new?person=${personId}`}
            data-testid="record-missing"
          >
            {t('recordMissing')}
          </Link>
        </Button>
      )}
      {(!clearance || (clearance.status === 'approved' && outstanding.length > 0)) && (
        <Card className="mb-6">
          <CardHeader title={t('held')} />
          {outstanding.length === 0 ? (
            <p className="text-callout text-text-2">{t('nothing')}</p>
          ) : (
            <>
              <ul>
                {outstanding.map((item) => (
                  <Row key={item.id}>
                    <p className="text-body">{item.description}</p>
                    <p className="text-callout text-text-2">
                      {t('issuedOn', { date: day(item.issuedOn) })}
                    </p>
                  </Row>
                ))}
              </ul>
              {can.prepare && (
                <Button
                  variant="primary"
                  className="mt-4"
                  loading={open.isPending}
                  data-testid="start-clearance"
                  onClick={() => open.mutate({ personId }, { onSuccess: refresh, onError: fail })}
                >
                  {t('start')}
                </Button>
              )}
            </>
          )}
        </Card>
      )}
      {clearance && (
        <Card data-testid="clearance">
          <CardHeader
            title={t('total')}
            action={
              <span className="text-title-1 tabular-nums" data-testid="clearance-total">
                {money(clearance.totalPaise)}
              </span>
            }
          />
          {editable ? (
            <Field label={t('asOf')}>
              <DateField
                value={clearance.clearanceDate}
                onChange={(v) =>
                  v &&
                  setDate.mutate(
                    { clearanceId: clearance.id, clearanceDate: v },
                    { onSuccess: refresh, onError: fail },
                  )
                }
              />
            </Field>
          ) : (
            <p className="text-callout text-text-2">
              {t('asOf')}: {day(clearance.clearanceDate)}
            </p>
          )}
          <ul className="mt-2">
            {clearance.lines.map((line) => (
              <li
                key={line.id}
                className="border-b border-border py-4 last:border-b-0"
                data-testid="clearance-line"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 text-body font-medium">{line.description}</p>
                  <span className="flex items-center gap-2">
                    <Badge tone={line.outcome === 'returned' ? 'positive' : 'warning'}>
                      {to(line.outcome)}
                    </Badge>
                    <span className="tabular-nums">{money(line.finalPaise)}</span>
                  </span>
                </div>
                {line.basis.versionId && BigInt(line.computedPaise) > 0n && (
                  <p className="mt-1 text-callout text-text-2">
                    {t('basis', {
                      value: money(line.basis.purchaseValuePaise ?? '0'),
                      months: Number(line.basis.ageMonths ?? 0),
                      share: line.basis.sharePercent ?? '0',
                      basis: money(line.basis.basisValuePaise ?? '0'),
                    })}
                    {line.basis.valueSource === 'policy' ? ` · ${t('fromPolicy')}` : ''}
                  </p>
                )}
                {line.adjustReason && (
                  <p className="mt-1 text-callout text-text-2">
                    {t('adjusted', {
                      amount: money(line.computedPaise),
                      reason: line.adjustReason,
                    })}
                  </p>
                )}
                {editable && <LineEditor line={line} onSaved={refresh} />}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-callout text-text-2">
            {clearance.preparedBy && t('preparedBy', { name: clearance.preparedBy })}
            {clearance.approvedBy && ` · ${t('approvedBy', { name: clearance.approvedBy })}`}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {editable && (
              <>
                <Button
                  variant="primary"
                  loading={submit.isPending}
                  data-testid="submit-clearance"
                  onClick={() =>
                    submit.mutate(
                      { clearanceId: clearance.id },
                      {
                        onSuccess: () => {
                          toast({ title: t('submitted'), tone: 'positive' });
                          refresh();
                        },
                        onError: fail,
                      },
                    )
                  }
                >
                  {t('submit')}
                </Button>
                <Button
                  loading={cancel.isPending}
                  onClick={() =>
                    cancel.mutate(
                      { clearanceId: clearance.id },
                      { onSuccess: refresh, onError: fail },
                    )
                  }
                >
                  {t('cancel')}
                </Button>
              </>
            )}
            {clearance.status === 'pending' && (
              <ApprovalActions
                entityType="assets.recovery"
                entityId={clearance.id}
                sendBack
                approving={approve.isPending}
                onApprove={() =>
                  approve.mutate(
                    { clearanceId: clearance.id },
                    {
                      onSuccess: ({ outcome }) => {
                        toast(
                          outcome === 'approved'
                            ? { title: decided('decided'), tone: 'positive' }
                            : { title: t('returnedBody'), tone: 'warning' },
                        );
                        void utils.invalidate();
                      },
                      onError: fail,
                    },
                  )
                }
              />
            )}
          </div>
        </Card>
      )}
    </Page>
  );
}
