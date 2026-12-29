'use client';

import {
  Badge,
  Banner,
  Button,
  CardHeader,
  Combobox,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  DescriptionList,
  Field,
  FirstRun,
  GradePill,
  Input,
  Page,
  PageSkeleton,
  ProgressBar,
  SectionHeader,
  Sheet,
  SheetContent,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { ApprovalPanel } from '../org/approval-panel';
import { LoadError } from '../load-error';
import { NoAccess } from './no-access';
import { rupees, useCompError, type CompOutputs } from './hooks';

type Item = CompOutputs['increments']['cycle']['items'][number];
const helper = createDataTableColumns<Item>();
const ITEM_TONE = {
  pending: 'warning',
  applied: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
} as const;
const ITEM_STATUSES = ['pending', 'applied', 'rejected', 'withdrawn'] as const;

/** `800` basis points as `8`, `750` as `7.5`. */
export const percentOf = (basisPoints: number): string => String(basisPoints / 100);

/** One increment cycle: its budget, the proposals as a Collection, and the bulk bar that decides many at once. */
export function CyclePage({ cycleId }: { cycleId: string }) {
  const t = useTranslations('compensation.increments');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const utils = trpc.useUtils();
  const q = trpc.compensation.increments.cycle.useQuery({ cycleId }, { retry: false });
  const [proposing, setProposing] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const refresh = () => void utils.compensation.increments.invalidate();
  const decide = trpc.compensation.increments.decide.useMutation({
    onSuccess: (r, vars) => {
      toast({
        title: t(vars.decision === 'approve' ? 'bulk.approved' : 'bulk.rejected', {
          count: r.decided,
        }),
        tone: 'positive',
      });
      refresh();
      void utils.compensation.revisions.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const close = trpc.compensation.increments.close.useMutation({
    onSuccess: () => {
      toast({ title: t('closed'), tone: 'positive' });
      refresh();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });

  const columns = useMemo(
    () => [
      helper.accessor('personName', {
        header: t('itemCols.person'),
        cell: (c) => (
          <span className="flex items-baseline gap-2">
            <span className="font-medium">{c.getValue()}</span>
            <span className="text-caption text-text-2">
              {[c.row.original.employeeCode, c.row.original.title].filter(Boolean).join(' · ')}
            </span>
          </span>
        ),
        meta: { label: t('itemCols.person') },
      }),
      helper.accessor('gradeCode', {
        header: t('itemCols.grade'),
        cell: (c) => <GradePill grade={c.getValue()} />,
        meta: { label: t('itemCols.grade') },
      }),
      helper.accessor('basisPoints', {
        header: t('itemCols.rise'),
        cell: (c) => <span className="num">{t('rise', { percent: percentOf(c.getValue()) })}</span>,
        meta: { label: t('itemCols.rise'), align: 'right' },
      }),
      helper.accessor('status', {
        header: t('itemCols.status'),
        filterFn: 'inSet',
        cell: (c) => (
          <Badge tone={ITEM_TONE[c.getValue() as keyof typeof ITEM_TONE]}>
            {t(`itemStatus.${c.getValue() as 'pending'}` as never)}
          </Badge>
        ),
        meta: {
          label: t('itemCols.status'),
          filter: {
            options: ITEM_STATUSES.map((s) => ({ value: s, label: t(`itemStatus.${s}`) })),
          },
        },
      }),
      helper.accessor((r) => r.note ?? '', {
        id: 'note',
        header: t('itemCols.note'),
        cell: (c) => c.getValue() || <span className="text-text-2">—</span>,
        meta: { label: t('itemCols.note') },
      }),
    ],
    [t],
  );

  if (q.isLoadingError && q.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  if (q.isLoadingError)
    return (
      <Page>
        <LoadError query={q} />
      </Page>
    );
  if (!q.data) return <PageSkeleton kind="collection" label={tc('loading')} />;
  const { cycle, items, canManage, canPropose, units } = q.data;
  const open = cycle.status === 'open';
  const pendingIds = new Set(items.filter((i) => i.status === 'pending').map((i) => i.id));
  const budget = cycle.budgetPaise ? BigInt(cycle.budgetPaise) : 0n;
  const used = cycle.usedPaise ? BigInt(cycle.usedPaise) : 0n;
  const outOfBand = items.filter(
    (i) => i.outOfBand && i.status === 'pending' && i.approvalRequestId,
  );
  const opened = items.find((i) => i.id === openId) ?? null;
  const share = budget > 0n ? Number((used * 1000n) / budget) / 1000 : 0;
  return (
    <>
      <CollectionPage
        header={{
          title: cycle.name,
          subtitle: t('cycleSubtitle', { date: formatDate(cycle.effectiveFrom) }),
          back: { href: '/staff/compensation/increments', label: t('back') },
          meta: (
            <Badge tone={open ? 'positive' : 'neutral'}>
              {t(`status.${cycle.status as 'open'}` as never)}
            </Badge>
          ),
          actions: (
            <>
              {canManage && open && (
                <Button loading={close.isPending} onClick={() => close.mutate({ cycleId })}>
                  {t('close')}
                </Button>
              )}
              {canPropose && open && (
                <Button
                  // One primary action at a time: with proposals to decide, that is the decision.
                  {...(canManage && pendingIds.size > 0 ? {} : { variant: 'primary' as const })}
                  leading={<Plus />}
                  onClick={() => setProposing(true)}
                  data-testid="propose-increment"
                >
                  {t('propose')}
                </Button>
              )}
            </>
          ),
        }}
        above={
          q.isError || outOfBand.length > 0 || (canManage && cycle.budgetPaise) ? (
            <div className="flex flex-col gap-6">
              {q.isError && <LoadError query={q} />}
              {outOfBand.map((i) => (
                <section key={i.id}>
                  <CardHeader
                    title={`${t('outOfBandTitle')}: ${i.personName}`}
                    subtitle={`${t('rise', { percent: percentOf(i.basisPoints) })} · ${i.exceptionNote ?? ''}`}
                  />
                  <ApprovalPanel
                    requestId={i.approvalRequestId!}
                    onDecided={() => void utils.compensation.invalidate()}
                  />
                </section>
              ))}
              {canManage && cycle.budgetPaise ? (
                <section className="max-w-(--container-reading)">
                  <CardHeader
                    className="mb-2"
                    title={t('budgetTitle')}
                    subtitle={t('budgetBody', {
                      used: rupees(cycle.usedPaise),
                      budget: rupees(cycle.budgetPaise),
                      waiting: rupees(cycle.waitingPaise),
                    })}
                  />
                  <ProgressBar value={Math.min(1, share)} label={t('budgetLabel')} />
                </section>
              ) : null}
            </div>
          ) : undefined
        }
        table={
          units.length > 0 && items.length === 0 ? (
            <section>
              <SectionHeader title={t('unitsTitle')} description={t('unitsBody')} />
              <ul
                className="divide-y divide-border rounded-card border border-border bg-surface"
                data-testid="unit-totals"
              >
                {units.map((u) => (
                  <li
                    key={u.departmentId ?? u.department}
                    className="flex justify-between gap-3 px-4 py-2 text-callout"
                  >
                    <span>{u.department}</span>
                    <span className="num text-right">
                      {t('unitLine', {
                        count: u.proposals,
                        rise: u.risePaise === null ? t('unitHidden') : rupees(u.risePaise),
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : items.length === 0 ? (
            <FirstRun
              illustration="inbox"
              title={t('itemsEmptyTitle')}
              description={t('itemsEmptyBody')}
            />
          ) : (
            <DataTable
              label={t('itemsTitle')}
              data={items}
              columns={columns}
              getRowId={(r) => r.id}
              searchPlaceholder={t('itemsSearch')}
              selectable={canManage && open}
              // The phone has no checkboxes, so one proposal is opened and decided by itself.
              onRowOpen={(r) => setOpenId(r.id)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.personName}</span>
                    <span className="block truncate text-callout text-text-2">
                      {`${t('rise', { percent: percentOf(r.basisPoints) })} · ${t(`itemStatus.${r.status as 'pending'}` as never)}`}
                    </span>
                  </span>
                  <GradePill grade={r.gradeCode} />
                </span>
              )}
              {...(canManage && open
                ? {
                    bulkActions: (ids, clear) => {
                      const waiting = ids.filter((id) => pendingIds.has(id));
                      return (
                        <>
                          <Button
                            disabled={waiting.length === 0}
                            loading={decide.isPending}
                            onClick={() => {
                              decide.mutate({ cycleId, itemIds: waiting, decision: 'reject' });
                              clear();
                            }}
                            data-testid="reject-selected"
                          >
                            {t('bulk.reject', { count: waiting.length })}
                          </Button>
                          <Button
                            variant="primary"
                            disabled={waiting.length === 0}
                            loading={decide.isPending}
                            onClick={() => {
                              decide.mutate({ cycleId, itemIds: waiting, decision: 'approve' });
                              clear();
                            }}
                            data-testid="approve-selected"
                          >
                            {t('bulk.approve', { count: waiting.length })}
                          </Button>
                        </>
                      );
                    },
                  }
                : {})}
            />
          )
        }
      />
      <Sheet open={opened !== null} onOpenChange={(o) => !o && setOpenId(null)}>
        <SheetContent
          title={opened?.personName ?? ''}
          description={
            opened ? [opened.employeeCode, opened.title].filter(Boolean).join(' · ') : ''
          }
        >
          {opened && (
            <div className="flex flex-col gap-4" data-testid="proposal-detail">
              <DescriptionList
                columns={2}
                items={[
                  {
                    label: t('itemCols.rise'),
                    value: (
                      <span className="num">
                        {t('rise', { percent: percentOf(opened.basisPoints) })}
                      </span>
                    ),
                  },
                  {
                    label: t('itemCols.status'),
                    value: (
                      <span data-testid="proposal-status">
                        {t(`itemStatus.${opened.status as 'pending'}` as never)}
                      </span>
                    ),
                  },
                  { label: t('itemCols.note'), value: opened.note || '—' },
                ]}
              />
              {opened.outOfBand && opened.exceptionNote && (
                <Banner tone="warning" title={t('outOfBandTitle')}>
                  {opened.exceptionNote}
                </Banner>
              )}
              {opened.status === 'pending' && opened.approvalRequestId && (
                <ApprovalPanel
                  requestId={opened.approvalRequestId}
                  onDecided={() => void utils.compensation.invalidate()}
                />
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
      {proposing && (
        <ProposeSheet cycleId={cycleId} onClose={() => setProposing(false)} onDone={refresh} />
      )}
    </>
  );
}

function ProposeSheet({
  cycleId,
  onClose,
  onDone,
}: {
  cycleId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('compensation.increments');
  const tp = useTranslations('compensation.increments.proposeFields');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const eligible = trpc.compensation.increments.eligible.useQuery({ cycleId }, { retry: false });
  const [who, setWho] = useState<string | null>(null);
  const [percent, setPercent] = useState('');
  const [note, setNote] = useState('');
  const [exception, setException] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const points = Math.round(Number(percent.replace(',', '.')) * 100);
  const valid = percent.trim() !== '' && Number.isFinite(points) && points >= 0 && points <= 10000;
  const propose = trpc.compensation.increments.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('proposed'), tone: 'positive' });
      onDone();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    setAttempted(true);
    if (!who || !valid) return;
    propose.mutate({
      cycleId,
      employmentId: who,
      increment: {
        basisPoints: points,
        note: note.trim() ? note : null,
        exceptionNote: exception.trim() ? exception : null,
      },
    });
  };
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('proposeTitle')}
        description={t('proposeBody')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={propose.isPending}
              onClick={submit}
              data-testid="increment-submit"
            >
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
          {eligible.isError && <LoadError query={eligible} />}
          {eligible.data && eligible.data.length === 0 && (
            <Banner tone="info" title={t('noneEligible')} />
          )}
          <Field label={tp('person')} required>
            <Combobox
              value={who}
              onValueChange={setWho}
              options={(eligible.data ?? []).map((p) => ({
                value: p.employmentId,
                label: p.personName,
                hint: `${p.gradeCode}${p.employeeCode ? ` · ${p.employeeCode}` : ''}`,
              }))}
              placeholder={t('pickPerson')}
              searchPlaceholder={t('searchPerson')}
              aria-label={tp('person')}
            />
          </Field>
          <Field label={tp('percent')} hint={tp('percentHint')} required>
            <Input
              inputMode="decimal"
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
              aria-label={tp('percent')}
            />
          </Field>
          <Field label={tp('note')} optionalLabel={tc('optional')}>
            <Textarea
              rows={2}
              value={note}
              maxLength={300}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Field label={tp('exception')} optionalLabel={tc('optional')}>
            <Textarea
              rows={2}
              value={exception}
              maxLength={300}
              onChange={(e) => setException(e.target.value)}
              aria-label={tp('exception')}
            />
          </Field>
          {attempted && (!who || !valid) && (
            <Banner tone="negative" title={t('proposeIncomplete')} />
          )}
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
