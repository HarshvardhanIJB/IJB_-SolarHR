'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  CheckDraw,
  CountUp,
  Dialog,
  DialogContent,
  Field,
  Input,
  SegmentedControl,
  Skeleton,
  SolarBloom,
  Textarea,
  formatDate,
  formatMoney,
  toast,
} from '@solarhr/ui';
import { ChevronLeft, FileText } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';
import { OnboardingEntry } from '../onboarding/candidate-entry';
import { BreakdownTable } from './breakdown-table';
import { loose, useOffersError } from './hooks';
import { SignaturePad, type SignaturePadHandle } from './signature-pad';
import { useSignatureMethods } from '../signature-methods';

type Dialogs = 'accept' | 'revision' | 'decline' | null;

/**
 * The candidate's own offer, read on a phone: who is offering, what the pay and the terms are, the
 * letter, and three honest ways to answer (accept with a signature, ask for a change, decline). Only
 * the candidate the offer belongs to gets this page; anyone else is told it is not found.
 */
export function CandidateOfferPage({ offerId }: { offerId: string }) {
  const t = useTranslations('offers.candidate');
  const ts = loose(useTranslations('offers.candidate.state'));
  const errorText = useOffersError();
  const utils = trpc.useUtils();
  const query = trpc.offers.candidate.get.useQuery({ offerId }, { retry: false });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [celebrate, setCelebrate] = useState(false);
  const { method, setMethod, offered } = useSignatureMethods();
  const [typed, setTyped] = useState('');
  const [consent, setConsent] = useState(false);
  const [ink, setInk] = useState(false);
  const [text, setText] = useState('');
  const pad = useRef<SignaturePadHandle>(null);
  // The letter last opened here: that is the one a signature is for.
  const [openedRef, setOpenedRef] = useState<string | null>(null);

  const done = () => {
    setDialog(null);
    setText('');
    void utils.offers.candidate.invalidate();
  };
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const accept = trpc.offers.candidate.accept.useMutation({
    onSuccess: () => {
      done();
      setCelebrate(true);
    },
    onError: (error) => {
      fail(error);
      // The letter may have been issued again while this page was open: show the new one.
      done();
    },
  });
  const decline = trpc.offers.candidate.decline.useMutation({
    onSuccess: () => {
      toast({ title: t('declinedToast') });
      done();
    },
    onError: fail,
  });
  const revision = trpc.offers.candidate.requestRevision.useMutation({
    onSuccess: () => {
      toast({ title: t('revisionToast'), tone: 'positive' });
      done();
    },
    onError: fail,
  });
  const letter = trpc.offers.candidate.letter.useMutation({
    onSuccess: (r) => {
      setOpenedRef(r.letterRef);
      window.open(r.url, '_blank', 'noopener');
    },
    onError: fail,
  });

  if (query.isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-64 w-full" rounded="card" />
      </div>
    );
  }
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(query)) return <LoadError query={query} />;
  if (query.isLoadingError || !query.data) {
    return (
      <Card>
        <p className="text-body" role="alert" data-testid="offer-not-found">
          {t('notFound')}
        </p>
        <Button asChild className="mt-4">
          <Link href="/candidate/applications">{t('backToApplications')}</Link>
        </Button>
      </Card>
    );
  }
  const o = query.data;
  const accepted = o.state === 'accepted' || o.state === 'withdrawal_pending';
  const money = (n: number | bigint) => formatMoney(BigInt(n), { paise: 'auto' });

  // A letter issued again with a new date is opened before it can be signed.
  const mustRead = o.extendedFrom !== null && openedRef === null;
  const signatureReady = consent && (method === 'typed' ? typed.trim().length >= 2 : ink);
  const submitAccept = () => {
    accept.mutate({
      offerId,
      method,
      consentAccepted: true,
      // Only the letter opened here: the page never names one the candidate has not read.
      ...(openedRef ? { letterRef: openedRef } : {}),
      ...(method === 'typed'
        ? { typedName: typed.trim() }
        : { drawnPng: pad.current?.toPngBase64() ?? '' }),
    });
  };

  return (
    <div
      className="relative flex flex-col gap-5 pb-28"
      data-testid="candidate-offer"
      data-state={o.state}
    >
      {/* A refresh that failed leaves the offer on screen with the error above it. */}
      {query.isError && <LoadError query={query} />}
      <Link
        href="/candidate/applications"
        className="-ml-1 inline-flex items-center gap-0.5 self-start rounded-control px-1 text-callout text-accent hover:underline"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        {t('backToApplications')}
      </Link>

      <section className="relative overflow-hidden rounded-hero border border-border bg-surface p-5 shadow-card md:p-8">
        <SolarBloom show={celebrate} />
        <div className="relative flex flex-col gap-4">
          <p className="text-callout font-medium text-text-2">{o.companyName}</p>
          <h1 className="text-title-1 md:text-display" data-testid="offer-title">
            {accepted ? t('titleAccepted') : t('title')}
          </h1>
          <p className="text-headline font-normal text-text-2">{o.positionTitle}</p>
          {accepted && (
            <div className="flex items-center gap-3" data-testid="offer-accepted">
              <CheckDraw size={40} />
              <p className="text-body">
                {o.signedAt ? t('signedOn', { date: formatDate(o.signedAt) }) : t('signed')}
              </p>
            </div>
          )}
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Fact label={t('joiningDate')} value={formatDate(o.joiningDate)} />
            <Fact label={t('department')} value={o.department} />
            <Fact label={t('location')} value={o.location ?? t('notSet')} />
            <Fact
              label={t('probation')}
              value={
                o.probationMonths === null
                  ? t('perPolicy')
                  : t('months', { count: o.probationMonths })
              }
            />
            <Fact
              label={t('notice')}
              value={o.noticeDays === null ? t('perPolicy') : t('days', { count: o.noticeDays })}
            />
            {o.state === 'sent' && (
              <Fact label={t('validUntil')} value={formatDate(o.validUntil)} />
            )}
          </dl>
        </div>
      </section>

      {accepted && <OnboardingEntry compact />}

      {o.state === 'sent' && o.extendedFrom && (
        <Banner tone="info" title={t('extendedTitle')}>
          {t('extendedBody', {
            until: formatDate(o.validUntil),
            was: formatDate(o.extendedFrom),
          })}
        </Banner>
      )}

      {o.state !== 'sent' && !accepted && (
        <Banner
          tone={o.state === 'revision_requested' ? 'info' : 'warning'}
          title={ts(`${o.state}.title`)}
        >
          {ts(`${o.state}.body`)}
        </Banner>
      )}

      <Card>
        <CardHeader title={t('pay')} subtitle={t('payHint')} />
        <p className="text-caption text-text-2">{t('annualPay')}</p>
        <p className="text-display font-semibold" data-testid="offer-annual">
          <CountUp value={BigInt(o.annualPayPaise)} format={money} />
        </p>
        <p className="mt-2 text-callout text-text-2">
          {t('inHand')}{' '}
          <span className="num font-medium text-text" data-testid="offer-net">
            {money(BigInt(o.breakdown.totals.net))}
          </span>{' '}
          {t('perMonth')}
        </p>
        <details
          className="mt-4 rounded-control border border-border"
          data-testid="offer-breakdown-details"
        >
          <summary className="cursor-pointer px-3 py-3 text-callout font-medium">
            {t('seeBreakdown')}
          </summary>
          <div className="p-3 pt-0">
            <BreakdownTable data={o.breakdown} testId="candidate-breakdown" />
          </div>
        </details>
      </Card>

      {o.hasLetter && (
        <Button
          leading={<FileText />}
          onClick={() => letter.mutate({ offerId })}
          loading={letter.isPending}
          data-testid="read-letter"
        >
          {o.signedAt ? t('openSigned') : t('readLetter')}
        </Button>
      )}

      {o.canRespond && mustRead && (
        <p className="text-callout text-text-2" role="status">
          {t('readFirst')}
        </p>
      )}

      {o.canRespond && (
        <div className="material fixed inset-x-3 bottom-[calc(16px+env(safe-area-inset-bottom))] z-20 mx-auto flex max-w-[620px] flex-col gap-2 rounded-sheet border border-border p-3 shadow-modal sm:flex-row sm:items-center">
          <Button
            variant="primary"
            className="sm:flex-1"
            onClick={() => setDialog('accept')}
            disabled={mustRead}
            data-testid="accept-offer"
          >
            {t('accept')}
          </Button>
          <Button onClick={() => setDialog('revision')} data-testid="ask-change">
            {t('askChange')}
          </Button>
          <Button variant="ghost" onClick={() => setDialog('decline')} data-testid="decline-offer">
            {t('decline')}
          </Button>
        </div>
      )}

      <Dialog open={dialog === 'accept'} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent
          title={t('signTitle')}
          description={t('signDescription')}
          size="md"
          footer={
            <>
              <Button onClick={() => setDialog(null)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                disabled={!signatureReady}
                loading={accept.isPending}
                onClick={submitAccept}
                data-testid="confirm-accept"
              >
                {t('confirmAccept')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            {offered.length > 1 && (
              <SegmentedControl
                aria-label={t('method')}
                value={method}
                onValueChange={setMethod}
                fullWidth
                options={offered.map((value) => ({
                  value,
                  label: t(value === 'typed' ? 'typeName' : 'drawName'),
                }))}
              />
            )}
            {method === 'typed' ? (
              <Field label={t('fullName')} hint={t('typedHint')} required>
                <Input
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  autoComplete="name"
                  maxLength={80}
                  data-testid="typed-name"
                />
              </Field>
            ) : (
              <SignaturePad
                label={t('padLabel')}
                clearLabel={t('clearPad')}
                hint={t('padHint')}
                onChange={setInk}
                handle={pad}
              />
            )}
            <Checkbox
              checked={consent}
              onCheckedChange={(v) => setConsent(v === true)}
              label={t('consent')}
              data-testid="sign-consent"
            />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'revision'} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent
          title={t('revisionTitle')}
          description={t('revisionBody')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setDialog(null)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                disabled={text.trim().length < 5}
                loading={revision.isPending}
                onClick={() => revision.mutate({ offerId, note: text.trim() })}
                data-testid="confirm-revision"
              >
                {t('sendRequest')}
              </Button>
            </>
          }
        >
          <Field label={t('note')} required>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              maxLength={500}
              data-testid="revision-note"
            />
          </Field>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'decline'} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent
          title={t('declineTitle')}
          description={t('declineBody')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setDialog(null)}>{t('cancel')}</Button>
              <Button
                variant="destructive"
                disabled={text.trim().length < 5}
                loading={decline.isPending}
                onClick={() => decline.mutate({ offerId, reason: text.trim() })}
                data-testid="confirm-decline"
              >
                {t('confirmDecline')}
              </Button>
            </>
          }
        >
          <Field label={t('reason')} required>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              maxLength={500}
              data-testid="decline-reason"
            />
          </Field>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-caption text-text-2">{label}</dt>
      <dd className="mt-0.5 text-body font-medium">{value}</dd>
    </div>
  );
}
