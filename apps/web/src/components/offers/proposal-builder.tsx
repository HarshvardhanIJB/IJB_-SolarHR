'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  DatePicker,
  DecisionBar,
  Field,
  MoneyInput,
  Select,
  Skeleton,
  StatTile,
  TabPanel,
  Tabs,
  Textarea,
  formatMoney,
  toast,
} from '@solarhr/ui';
import { addDays } from '@solarhr/module-offers/client';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { BreakdownTable } from './breakdown-table';
import { OfferBandBar } from './band-bar';
import {
  loose,
  percentText,
  rupees,
  useOffersError,
  useOrgToday,
  type Evaluation,
  type OfferView,
  type Proposal,
  type Workspace,
} from './hooks';
import { WordingEditor, type UnsavedWording } from './wording-editor';

/** Waits for the value to stop changing before it is used (the live checks run once typing pauses). */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const toProposal = (f: {
  annual: bigint | null;
  current: bigint | null;
  joining: string | null;
  validUntil: string | null;
  locationId: string;
  reason: string;
}): Proposal | null => {
  if (!f.annual || f.annual <= 0n || !f.joining) return null;
  return {
    annualPay: f.annual.toString(),
    ...(f.current && f.current > 0n ? { currentPay: f.current.toString() } : {}),
    joiningDate: f.joining,
    ...(f.validUntil ? { validUntil: f.validUntil } : {}),
    ...(f.locationId ? { locationId: f.locationId } : {}),
    ...(f.reason.trim() ? { exceptionReason: f.reason.trim() } : {}),
  };
};

/**
 * The salary proposal (OFR-01, OFR-02): the seat's grade gives the structure; HR types the annual pay
 * and the screen shows, as it is typed, the monthly breakdown from the payroll engine, the place in the
 * grade band and the requisition budget, the wage rule and the comparison. Outside the band or the
 * budget goes only as a marked exception with a reason; a proposal that fails the wage rule cannot be
 * submitted.
 */
export function ProposalBuilder({
  workspace,
  offer,
  onDone,
}: {
  workspace: Workspace;
  offer: OfferView | null;
  onDone: () => void;
}) {
  const t = useTranslations('offers.builder');
  const tp = loose(useTranslations('offers.problems'));
  const tw = loose(useTranslations('offers.wage'));
  const tc = loose(useTranslations('offers.checks'));
  const errorText = useOffersError();
  const today = useOrgToday();
  const utils = trpc.useUtils();
  const applicationId = workspace.application.id;

  const [annual, setAnnual] = useState<bigint | null>(null);
  const [current, setCurrent] = useState<bigint | null>(null);
  const [joining, setJoining] = useState<string | null>(workspace.defaults.joiningDate);
  const [validUntil, setValidUntil] = useState<string | null>(workspace.defaults.validUntil);
  const [locationId, setLocationId] = useState(workspace.defaults.locationId ?? '');
  const [reason, setReason] = useState('');
  const [ready, setReady] = useState(!offer);
  const [tab, setTab] = useState('breakdown');
  const [returned, setReturned] = useState<string | null>(null);
  const [newVersion, setNewVersion] = useState(false);
  // Counts saved rewordings, so the checks and the preview are asked again.
  const [wordingRevision, setWordingRevision] = useState(0);
  const [wordingDirty, setWordingDirty] = useState(false);
  const unsavedWording = useRef<UnsavedWording | null>(null);

  const load = trpc.offers.draft.load.useMutation();
  const loaded = useRef(false);
  useEffect(() => {
    if (!offer || loaded.current) return;
    loaded.current = true;
    load.mutate(
      { applicationId },
      {
        onSuccess: (draft) => {
          if (draft) {
            setAnnual(BigInt(draft.annualPay));
            setCurrent(draft.currentPay ? BigInt(draft.currentPay) : null);
            setJoining(draft.joiningDate);
            setValidUntil(draft.validUntil);
            setLocationId(draft.locationId ?? '');
            setReason(draft.exceptionReason ?? '');
            setReturned(draft.returnedComment);
            setNewVersion(draft.startsNewVersion);
          }
          setReady(true);
        },
        onError: () => setReady(true),
      },
    );
  }, [offer, applicationId, load]);

  const proposal = useMemo(
    () => toProposal({ annual, current, joining, validUntil, locationId, reason }),
    [annual, current, joining, validUntil, locationId, reason],
  );
  const settled = useDebounced(proposal, 350);
  const evaluate = trpc.offers.draft.evaluate.useMutation();
  const preview = trpc.offers.draft.preview.useMutation();
  const [ev, setEv] = useState<Evaluation | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [evalError, setEvalError] = useState<unknown>(null);

  useEffect(() => {
    if (!ready || !settled) return;
    evaluate.mutate(
      { applicationId, proposal: settled },
      {
        onSuccess: (result) => {
          setEv(result);
          setEvalError(null);
        },
        onError: (error) => setEvalError(error),
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the mutation object is stable enough; run on settled input
  }, [ready, settled, applicationId, wordingRevision]);
  useEffect(() => {
    if (!ready || !settled || tab !== 'letter') return;
    preview.mutate(
      { applicationId, proposal: settled },
      { onSuccess: (result) => setHtml(result.html), onError: () => setHtml(null) },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, settled, tab, applicationId, wordingRevision]);

  const save = trpc.offers.draft.save.useMutation();
  const submit = trpc.offers.draft.submit.useMutation();
  const busy = save.isPending || submit.isPending;
  const canSave = Boolean(proposal) && workspace.eligibility.ok && Boolean(ev?.structure);
  const problems = ev?.problems ?? [];
  const needsReason = Boolean(ev && (ev.flags.bandException || ev.flags.budgetException));
  const stale = proposal !== settled || evaluate.isPending;

  const finish = async (andSubmit: boolean) => {
    if (!proposal) return;
    try {
      await save.mutateAsync({ applicationId, proposal });
      if (andSubmit) await submit.mutateAsync({ applicationId });
      toast({ title: andSubmit ? t('submitted') : t('saved'), tone: 'positive' });
      await utils.offers.invalidate();
      onDone();
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
      await utils.offers.invalidate();
    }
  };

  const locations = workspace.locations;
  const blocked = !workspace.eligibility.ok;

  if (!ready) return <Skeleton className="h-96 w-full" rounded="card" />;

  return (
    <div className="flex flex-col gap-6 pb-24" data-testid="offer-builder">
      {blocked && (
        <Banner tone="warning" title={t('notEligible.title')}>
          {workspace.eligibility.reasons.map((r) => tp(`eligibility.${r}`)).join(' ')}
        </Banner>
      )}
      {workspace.eligibility.noAccount && (
        <Banner tone="info" title={t('noAccount.title')}>
          {t('noAccount.body')}
        </Banner>
      )}
      {returned && (
        <Banner tone="info" title={t('returned')}>
          {returned}
        </Banner>
      )}
      {newVersion && <p className="text-callout text-text-2">{t('newVersionHint')}</p>}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader
              title={t('proposal')}
              subtitle={t('structureLine', {
                grade: workspace.seat.gradeCode,
                structure: ev?.structure?.code ?? workspace.structure?.code ?? '—',
              })}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('annualPay')} required hint={t('annualPayHint')}>
                <MoneyInput
                  value={annual}
                  onValueChange={setAnnual}
                  suffix={t('perYear')}
                  data-testid="annual-pay"
                />
              </Field>
              <Field
                label={t('currentPay')}
                optionalLabel={t('optional')}
                hint={t('currentPayHint')}
              >
                <MoneyInput
                  value={current}
                  onValueChange={setCurrent}
                  suffix={t('perYear')}
                  data-testid="current-pay"
                />
              </Field>
              <Field label={t('joiningDate')} required>
                <DatePicker value={joining} onValueChange={setJoining} min={today} />
              </Field>
              <Field label={t('validUntil')} required hint={t('validUntilHint')}>
                <DatePicker
                  value={validUntil}
                  onValueChange={setValidUntil}
                  min={today}
                  {...(workspace.maxValidityDays
                    ? { max: addDays(today, workspace.maxValidityDays) }
                    : {})}
                />
              </Field>
              <Field label={t('location')} className="sm:col-span-2">
                <Select
                  value={locationId}
                  onValueChange={setLocationId}
                  placeholder={t('pickLocation')}
                  options={locations.map((l) => ({ value: l.id, label: `${l.name}, ${l.city}` }))}
                />
              </Field>
              {needsReason && (
                <Field
                  label={t('exceptionReason')}
                  required
                  hint={t('exceptionHint')}
                  className="sm:col-span-2"
                >
                  <Textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={3}
                    maxLength={300}
                    data-testid="exception-reason"
                  />
                </Field>
              )}
            </div>
          </Card>

          <Card data-testid="offer-checks">
            <CardHeader title={t('checks')} />
            {!ev ? (
              <p className="text-callout text-text-2">{t('typeToCheck')}</p>
            ) : (
              <div className="flex flex-col gap-5">
                <section aria-label={t('band')} className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-callout font-medium">{t('band')}</h4>
                    <Badge
                      tone={
                        ev.flags.bandException ? 'warning' : ev.bandPlace ? 'positive' : 'neutral'
                      }
                    >
                      {tc(`band.${ev.bandPlace?.state ?? 'none'}`)}
                    </Badge>
                  </div>
                  {ev.band ? (
                    <OfferBandBar band={ev.band} place={ev.bandPlace} />
                  ) : (
                    <p className="text-callout text-text-2">{t('noBand')}</p>
                  )}
                </section>
                <section aria-label={t('budget')} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-callout font-medium">{t('budget')}</h4>
                    <Badge tone={ev.flags.budgetException ? 'warning' : 'positive'}>
                      {tc(`budget.${ev.budgetState}`)}
                    </Badge>
                  </div>
                  {ev.budget && (
                    <p className="num text-callout text-text-2">
                      {rupees(ev.budget.minPaise)} – {rupees(ev.budget.maxPaise)}
                    </p>
                  )}
                </section>
                <section aria-label={t('wageRule')}>
                  {ev.wage.ok ? (
                    <Banner tone="positive" title={t('wageOk')} />
                  ) : (
                    <Banner tone="negative" title={t('wageFails')}>
                      <ul className="mt-1 list-disc pl-5" data-testid="wage-problems">
                        {ev.wage.problems.length === 0 && <li>{tw('STRUCTURE')}</li>}
                        {ev.wage.problems.map((p, i) => (
                          <li key={i}>
                            {tw.has(p.code)
                              ? tw(p.code, {
                                  ...p.params,
                                  capSharePercent: p.params.capSharePercent ?? '',
                                  components: p.params.components ?? '',
                                })
                              : p.code}
                          </li>
                        ))}
                      </ul>
                    </Banner>
                  )}
                </section>
                <dl className="grid grid-cols-2 gap-3 text-callout">
                  <div>
                    <dt className="text-text-2">{t('probation')}</dt>
                    <dd className="font-medium">
                      {ev.terms.probationMonths === null
                        ? t('perPolicy')
                        : t('months', { count: ev.terms.probationMonths })}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-text-2">{t('notice')}</dt>
                    <dd className="font-medium">
                      {ev.terms.noticeDays === null
                        ? t('perPolicy')
                        : t('days', { count: ev.terms.noticeDays })}
                    </dd>
                  </div>
                </dl>
                {problems.length > 0 && (
                  <ul
                    className="flex flex-col gap-1 text-callout text-text-2"
                    data-testid="submit-problems"
                  >
                    {problems.map((p) => (
                      <li key={p}>{tp(p)}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {evalError != null && (
              <Banner tone="negative" title={errorText(evalError)} className="mt-3" />
            )}
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {ev?.breakdown && (
            <div className="grid gap-3 sm:grid-cols-3" aria-busy={stale} data-testid="offer-tiles">
              <StatTile
                label={t('tiles.gross')}
                value={BigInt(ev.breakdown.totals.gross)}
                format={(n) => formatMoney(BigInt(n), { paise: 'auto' })}
              />
              <StatTile
                label={t('tiles.net')}
                value={BigInt(ev.breakdown.totals.net)}
                format={(n) => formatMoney(BigInt(n), { paise: 'auto' })}
              />
              <StatTile
                label={t('tiles.cost')}
                value={BigInt(ev.breakdown.totals.cost)}
                format={(n) => formatMoney(BigInt(n), { paise: 'auto' })}
              />
            </div>
          )}
          <Tabs
            items={[
              { value: 'breakdown', label: t('tabs.breakdown') },
              { value: 'letter', label: t('tabs.letter') },
              { value: 'wording', label: t('tabs.wording') },
              { value: 'compare', label: t('tabs.compare') },
            ]}
            value={tab}
            onValueChange={setTab}
            aria-label={t('tabs.label')}
          >
            <TabPanel value="breakdown">
              <Card>
                {ev?.breakdown ? (
                  <BreakdownTable data={ev.breakdown} />
                ) : (
                  <p className="text-callout text-text-2">{t('typeToCheck')}</p>
                )}
              </Card>
            </TabPanel>
            <TabPanel value="letter">
              <Card>
                {html ? (
                  <iframe
                    title={t('letterFrame')}
                    sandbox=""
                    srcDoc={html}
                    className="sh-paper aspect-[1/1.35] w-full rounded-control border border-border"
                    data-testid="letter-preview"
                  />
                ) : (
                  <Skeleton className="aspect-[1/1.35] w-full" />
                )}
              </Card>
            </TabPanel>
            <TabPanel value="wording">
              <Card>
                {offer?.can.reword ? (
                  <WordingEditor
                    applicationId={applicationId}
                    onSaved={() => setWordingRevision((n) => n + 1)}
                    unsaved={unsavedWording}
                    onDirty={setWordingDirty}
                  />
                ) : (
                  <p className="text-callout text-text-2">{t('wordingNeedsDraft')}</p>
                )}
              </Card>
            </TabPanel>
            <TabPanel value="compare">
              <Card data-testid="offer-compare">
                <ComparisonView ev={ev} canCompare={workspace.canCompare} />
              </Card>
            </TabPanel>
          </Tabs>
        </div>
      </div>

      <DecisionBar>
        <span
          className="min-w-0 flex-1 truncate text-callout text-text-2 max-sm:sr-only"
          role="status"
        >
          {wordingDirty
            ? t('wordingUnsaved')
            : stale
              ? t('checking')
              : problems.length > 0
                ? t('cannotSubmit')
                : t('readyToSubmit')}
        </span>
        <Button
          disabled={!canSave || wordingDirty}
          loading={save.isPending && !submit.isPending}
          onClick={() => void finish(false)}
        >
          {t('saveDraft')}
        </Button>
        <Button
          variant="primary"
          disabled={!canSave || stale || problems.length > 0 || wordingDirty}
          loading={submit.isPending}
          onClick={() => void finish(true)}
          data-testid="submit-offer"
        >
          {t('submit')}
        </Button>
      </DecisionBar>
      {busy && (
        <span className="sr-only" role="status">
          {t('saving')}
        </span>
      )}
    </div>
  );
}

function ComparisonView({ ev, canCompare }: { ev: Evaluation | null; canCompare: boolean }) {
  const t = useTranslations('offers.compare');
  if (!ev) return <p className="text-callout text-text-2">{t('empty')}</p>;
  const peers = ev.peers;
  const max = Math.max(1, ...(peers?.byFifth ?? [0]));
  return (
    <div className="flex flex-col gap-5">
      <section aria-label={t('currentPay')}>
        <h4 className="mb-1 text-callout font-medium">{t('currentPay')}</h4>
        {ev.changeBasisPoints === null ? (
          <p className="text-callout text-text-2">{t('noCurrent')}</p>
        ) : (
          <p className="text-title-3 font-semibold" data-testid="pay-change">
            {percentText(ev.changeBasisPoints)}{' '}
            <span className="text-callout font-normal text-text-2">{t('changeFrom')}</span>
          </p>
        )}
      </section>
      <section aria-label={t('peers')}>
        <h4 className="mb-1 text-callout font-medium">{t('peers')}</h4>
        {!canCompare || !peers ? (
          <p className="text-callout text-text-2">{t('noPermission')}</p>
        ) : peers.total === 0 ? (
          <p className="text-callout text-text-2">{t('noPeers', { grade: peers.gradeCode })}</p>
        ) : (
          <>
            <p className="mb-3 text-callout text-text-2">
              {t('peersIntro', { count: peers.total, grade: peers.gradeCode })}
            </p>
            <ol className="flex flex-col gap-2" data-testid="peer-fifths">
              {peers.byFifth.map((count, i) => (
                <li key={i} className="flex items-center gap-3">
                  <span className="w-20 shrink-0 text-caption text-text-2">
                    {t('fifth', { n: i + 1 })}
                  </span>
                  <span
                    className="relative h-2 flex-1 rounded-full bg-surface-3"
                    aria-hidden="true"
                  >
                    <span
                      className={`absolute inset-y-0 left-0 rounded-full ${peers.proposalFifth === i + 1 ? 'bg-accent-fill' : 'bg-text-3'}`}
                      style={{ width: `${(count / max) * 100}%` }}
                    />
                  </span>
                  <span className="num w-6 shrink-0 text-right text-callout">{count}</span>
                  <span className="sr-only">
                    {peers.proposalFifth === i + 1 ? t('proposalHere') : ''}
                  </span>
                </li>
              ))}
            </ol>
            {peers.below + peers.above > 0 && (
              <p className="mt-2 text-caption text-text-2">
                {t('outside', { below: peers.below, above: peers.above })}
              </p>
            )}
            {peers.proposalFifth && (
              <p className="mt-2 text-callout">{t('proposalFifth', { n: peers.proposalFifth })}</p>
            )}
            <p className="mt-2 text-caption text-text-2">{t('countsOnly')}</p>
          </>
        )}
      </section>
    </div>
  );
}
