'use client';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  CheckDraw,
  Dialog,
  DialogContent,
  Field,
  Input,
  SegmentedControl,
  Skeleton,
  Textarea,
  formatDate,
  formatMoney,
  toast,
} from '@solarhr/ui';
import { FileText } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { BackLink } from '../careers/back-link';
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
    onSuccess: done,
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
      <div className="flex flex-col gap-8">
        <Skeleton className="h-[38px] w-2/3" />
        <Skeleton className="h-[220px] w-full" rounded="card" />
        <Skeleton className="h-[180px] w-full" rounded="card" />
      </div>
    );
  }
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(query)) return <LoadError query={query} />;
  if (query.isLoadingError || !query.data) {
    return (
      <div className="flex flex-col items-start gap-4">
        <p className="text-body" role="alert" data-testid="offer-not-found">
          {t('notFound')}
        </p>
        <Button asChild>
          <Link href="/candidate/applications">{t('backToApplications')}</Link>
        </Button>
      </div>
    );
  }
  const o = query.data;
  const accepted = o.state === 'accepted' || o.state === 'withdrawal_pending';
  // One format for the two figures: paise on both as soon as either has any.
  const annual = BigInt(o.annualPayPaise);
  const net = BigInt(o.breakdown.totals.net);
  const paise = annual % 100n !== 0n || net % 100n !== 0n ? 'always' : 'auto';
  const money = (n: bigint) => formatMoney(n, { paise });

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
    <div className="flex flex-col gap-8 pb-8" data-testid="candidate-offer" data-state={o.state}>
      {/* A refresh that failed leaves the offer on screen with the error above it. */}
      {query.isError && <LoadError query={query} />}
      <div className="flex flex-col gap-2">
        <BackLink href="/candidate/applications">{t('backToApplications')}</BackLink>
        <header className="flex flex-col gap-2">
          <h1 className="text-title-1 md:text-display" data-testid="offer-title">
            {accepted ? t('titleAccepted') : t('title')}
          </h1>
          <p className="text-headline font-normal text-text-2">
            {t('roleAt', { position: o.positionTitle, company: o.companyName })}
          </p>
        </header>
        {accepted && (
          <div className="mt-2 flex items-center gap-3" data-testid="offer-accepted">
            <CheckDraw size={40} />
            <p className="num text-body">
              {o.signedAt ? t('signedOn', { date: formatDate(o.signedAt) }) : t('signed')}
            </p>
          </div>
        )}
      </div>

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
        <Banner tone={o.state === 'expired' ? 'warning' : 'info'} title={ts(`${o.state}.title`)}>
          {ts(`${o.state}.body`)}
        </Banner>
      )}

      <Card as="section" aria-labelledby="offer-pay">
        <h2 id="offer-pay" className="text-title-2">
          {t('pay')}
        </h2>
        <p className="mt-1 text-body text-text-2">{t('payHint')}</p>
        <dl className="mt-5 flex flex-col gap-4">
          <div>
            <dt className="text-callout text-text-2">{t('annualPay')}</dt>
            <dd className="num break-words text-hero" data-testid="offer-annual">
              {money(annual)}
            </dd>
          </div>
        </dl>
        <p className="mt-2 text-body text-text-2">
          {t('inHand')}{' '}
          <span className="num font-semibold text-text" data-testid="offer-net">
            {money(net)}
          </span>{' '}
          {t('perMonth')}
        </p>
        <details className="mt-5 border-t border-border pt-2" data-testid="offer-breakdown-details">
          <summary className="min-h-[44px] cursor-pointer rounded-control py-[10px] text-body font-medium">
            {t('seeBreakdown')}
          </summary>
          <div className="pt-2">
            <BreakdownTable data={o.breakdown} testId="candidate-breakdown" />
          </div>
        </details>
      </Card>

      <section
        className="flex flex-col gap-4 border-t border-border pt-8"
        aria-labelledby="offer-terms"
      >
        <h2 id="offer-terms" className="text-title-2">
          {t('terms')}
        </h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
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
          {o.state === 'sent' && <Fact label={t('validUntil')} value={formatDate(o.validUntil)} />}
        </dl>
        {o.hasLetter && (
          <Button
            className="w-full sm:w-auto sm:self-start"
            leading={<FileText />}
            onClick={() => letter.mutate({ offerId })}
            loading={letter.isPending}
            data-testid="read-letter"
          >
            {o.signedAt ? t('openSigned') : t('readLetter')}
          </Button>
        )}
      </section>

      {o.canRespond && (
        <section
          className="flex flex-col gap-4 border-t border-border pt-8"
          aria-labelledby="offer-answer"
        >
          <div>
            <h2 id="offer-answer" className="text-title-2">
              {t('answerTitle')}
            </h2>
            {mustRead ? (
              <p className="mt-1 text-body text-text-2" role="status">
                {t('readFirst')}
              </p>
            ) : (
              <p className="num mt-1 text-body text-text-2">
                {t('answerBody', { date: formatDate(o.validUntil) })}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button
              variant="primary"
              size="lg"
              onClick={() => setDialog('accept')}
              disabled={mustRead}
              data-testid="accept-offer"
            >
              {t('accept')}
            </Button>
            <Button size="lg" onClick={() => setDialog('revision')} data-testid="ask-change">
              {t('askChange')}
            </Button>
            <Button
              variant="ghost"
              size="lg"
              onClick={() => setDialog('decline')}
              data-testid="decline-offer"
            >
              {t('decline')}
            </Button>
          </div>
        </section>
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
    <div className="min-w-0">
      <dt className="text-callout text-text-2">{label}</dt>
      <dd className="num break-words text-body font-medium">{value}</dd>
    </div>
  );
}
