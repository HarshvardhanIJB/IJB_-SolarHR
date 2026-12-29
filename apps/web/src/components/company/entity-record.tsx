'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DatePicker,
  DescriptionList,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Page,
  RecordPage,
  Skeleton,
  TabPanel,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { SectionSideLayout } from '../section-tabs';
import { BrandingCard } from '../pay-documents/branding-card';
import { ApprovalPanel } from '../org/approval-panel';
import { useCan, type RouterOutputs } from '../org/hooks';
import { EntityForm } from './entity-form';
import {
  CloseBlockersNote,
  CompanySectionNav,
  closeIsBlocked,
  NoApproverNotice,
  NoAccess,
  SentBanner,
  forbidden,
  useNoApprover,
  useStateLabel,
  useCompanyErrorText,
} from './shared';

type Overview = RouterOutputs['company']['entities']['get'];

/** One legal entity: its details, registrations and bank, locations, and what already uses it. */
export function EntityRecord({ id }: { id: string }) {
  const t = useTranslations('company.entities.record');
  const te = useTranslations('company.entities');
  const tk = useTranslations('company.entities.kinds');
  const tt = useTranslations('company.entities.tables');
  const tc = useTranslations('company.common');
  const { can } = useCan();
  const errorText = useCompanyErrorText();
  const stateLabel = useStateLabel();
  const utils = trpc.useUtils();
  const overview = trpc.company.entities.get.useQuery({ id }, { retry: false });
  const entityList = trpc.org.entities.list.useQuery(undefined, { retry: false });
  const changes = trpc.company.entities.changes.useQuery(undefined, { retry: false });
  const propose = trpc.company.entities.propose.useMutation();
  const reveal = trpc.company.entities.revealPan.useMutation();
  const [editing, setEditing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeDate, setCloseDate] = useState<string | null>(null);
  const closeCheck = trpc.company.entities.closeCheck.useQuery(
    { id, closedOn: closeDate ?? overview.data?.today ?? '2000-01-01' },
    { enabled: closing && Boolean(overview.data), retry: false },
  );
  const [removing, setRemoving] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [reason, setReason] = useState('');
  const [shownPan, setShownPan] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const tb = useTranslations('payDocuments.branding');
  const mayManage = can('core.entity.manage');
  const noApprover = useNoApprover(mayManage);

  const refresh = () => {
    void utils.company.invalidate();
    void utils.org.entities.invalidate();
  };
  const sentOk = () => {
    setSent(true);
    refresh();
  };
  const fail = (e: unknown) => toast({ title: errorText(e), tone: 'negative' });

  if (overview.isLoading)
    return (
      <Page>
        <Skeleton className="h-40" />
      </Page>
    );
  if (!overview.data) {
    return (
      <Page>
        <CompanySectionNav />
        {forbidden(overview.error) ? (
          <NoAccess />
        ) : (
          <Card>
            <EmptyState
              illustration="search"
              title={tc('loadFailed')}
              description={errorText(overview.error)}
              action={
                <Button asChild>
                  <Link href="/staff/settings/company">{tc('back')}</Link>
                </Button>
              }
            />
          </Card>
        )}
      </Page>
    );
  }
  const data: Overview = overview.data;
  const entity = data.entity;
  const row = (entityList.data ?? []).find((e) => e.id === id) ?? null;
  const canManage = mayManage && !entity.closedOn;
  const open = (changes.data ?? []).filter(
    (c) => c.targetId === id && (c.status === 'pending' || c.status === 'sent_back'),
  );
  const inUse = data.dependents.length > 0;
  const count = (table: string) => data.dependents.find((d) => d.table === table)?.count ?? 0;

  const notSet: string[] = [];
  if (data.registrations.length === 0) notSet.push(t('needRegistrations'));
  if (!data.bankAccounts.some((b) => b.purpose === 'salary' && !b.effectiveTo))
    notSet.push(t('needBank'));
  if (count('payroll_pay_groups') === 0) notSet.push(t('needPayGroup'));
  if (count('statutory_obligations') === 0) notSet.push(t('needStatutory'));
  if (data.numberFormats.own === 0 && data.numberFormats.orgWide === 0)
    notSet.push(t('formatsNone'));
  const formatsLine =
    data.numberFormats.own > 0
      ? t('formatsOwn')
      : data.numberFormats.orgWide > 0
        ? t('formatsOrgWide')
        : null;

  const sendClose = () =>
    propose.mutate(
      { kind: 'close', entityId: id, closedOn: closeDate ?? data.today },
      {
        onSuccess: () => {
          setClosing(false);
          sentOk();
        },
        onError: fail,
      },
    );
  const sendRemove = () =>
    propose.mutate(
      { kind: 'delete', entityId: id },
      {
        onSuccess: () => {
          setRemoving(false);
          sentOk();
        },
        onError: fail,
      },
    );
  const showPan = () =>
    reveal.mutate(
      { id, reason: reason.trim() },
      {
        onSuccess: (res) => {
          setShownPan(res.pan);
          setRevealing(false);
          setReason('');
        },
        onError: fail,
      },
    );

  const address = [
    entity.addressLine1,
    entity.addressLine2,
    entity.city,
    stateLabel(entity.stateCode),
    entity.pincode,
  ]
    .filter(Boolean)
    .join(', ');

  // Without one, no empty space above the tabs.
  const hasNotice =
    sent || (canManage && noApprover) || overview.isError || Boolean(entity.closedOn);

  return (
    <SectionSideLayout nav={<CompanySectionNav side />}>
      <RecordPage
        notice={
          hasNotice ? (
            <>
              {sent && <SentBanner onDismiss={() => setSent(false)} />}
              {canManage && <NoApproverNotice />}
              {overview.isError && <LoadError query={overview} />}
              {entity.closedOn && (
                <Banner
                  tone="info"
                  title={t('closedBanner', { date: formatDate(entity.closedOn) })}
                />
              )}
            </>
          ) : undefined
        }
        header={{
          title: entity.legalName,
          subtitle: entity.code,
          back: { href: '/staff/settings/company', label: tc('back') },
          meta: entity.closedOn ? (
            <Badge tone="neutral">{tc('closed', { date: formatDate(entity.closedOn) })}</Badge>
          ) : open.length > 0 ? (
            <Badge tone="warning">{tc('pendingApproval')}</Badge>
          ) : (
            <Badge tone="positive">{tc('active')}</Badge>
          ),
          ...(canManage
            ? {
                actions: (
                  <>
                    <Button onClick={() => setEditing(true)} disabled={open.length > 0}>
                      {t('edit')}
                    </Button>
                    <Button onClick={() => setClosing(true)} disabled={open.length > 0}>
                      {t('closeAction')}
                    </Button>
                    {!inUse && (
                      <Button
                        variant="destructive"
                        onClick={() => setRemoving(true)}
                        disabled={open.length > 0}
                      >
                        {t('removeAction')}
                      </Button>
                    )}
                  </>
                ),
              }
            : {}),
        }}
        tabs={[
          { value: 'details', label: t('tabDetails') },
          { value: 'registrations', label: t('tabRegistrations') },
          { value: 'locations', label: t('tabLocations'), count: data.locations.length },
          { value: 'use', label: t('tabUse') },
          ...(canManage ? [{ value: 'branding', label: tb('title') }] : []),
        ]}
        aside={
          open.length > 0 ? (
            <div className="flex flex-col gap-4">
              <h2 className="text-headline">{te('waiting')}</h2>
              {open.map((change) =>
                change.approvalRequestId ? (
                  <ApprovalPanel
                    key={change.id}
                    requestId={change.approvalRequestId}
                    onDecided={refresh}
                    allowSendBack={false}
                    rejectNeedsReason
                  />
                ) : null,
              )}
            </div>
          ) : undefined
        }
      >
        {canManage && (
          <TabPanel value="branding">
            <BrandingCard entityId={id} blocked={open.length > 0} onSent={sentOk} />
          </TabPanel>
        )}
        <TabPanel value="details">
          <Card>
            <DescriptionList
              columns={2}
              items={[
                { label: t('code'), value: <span className="num">{entity.code}</span> },
                { label: t('tradeName'), value: entity.tradeName ?? '—' },
                { label: t('cin'), value: entity.cin ?? '—' },
                {
                  label: t('pan'),
                  value: (
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="num" data-testid="pan-value">
                        {shownPan ?? entity.panMasked ?? '—'}
                      </span>
                      {entity.panMasked &&
                        can('sensitive.pan.reveal') &&
                        (shownPan ? (
                          <Button variant="ghost" onClick={() => setShownPan(null)}>
                            {t('hidePan')}
                          </Button>
                        ) : (
                          <Button variant="ghost" onClick={() => setRevealing(true)}>
                            {t('revealPan')}
                          </Button>
                        ))}
                    </span>
                  ),
                },
                { label: t('address'), value: address },
              ]}
            />
          </Card>
        </TabPanel>
        <TabPanel value="registrations">
          <div className="flex flex-col gap-6">
            <Card>
              <CardHeader title={te('form.registrations')} />
              {data.registrations.length === 0 ? (
                <p className="text-body text-text-2">{t('noRegistrations')}</p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {data.registrations.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>
                        {tk(r.kind)}
                        {r.stateCode ? ` · ${stateLabel(r.stateCode)}` : ''}
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="num">{r.registrationNumber}</span>
                        <span className="text-callout text-text-2">
                          {r.effectiveTo
                            ? t('until', { date: formatDate(r.effectiveTo) })
                            : t('since', { date: formatDate(r.effectiveFrom) })}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card>
              <CardHeader title={te('form.bank')} />
              {!can('core.bank_account.read') ? (
                <p className="text-body text-text-2">{t('noBankAccess')}</p>
              ) : data.bankAccounts.length === 0 ? (
                <p className="text-body text-text-2">{t('noBank')}</p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {data.bankAccounts.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>
                        {b.bankName} · <span className="num">{b.ifsc}</span>
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="num">{b.accountNumberMasked}</span>
                        <span className="text-callout text-text-2">
                          {b.effectiveTo
                            ? t('until', { date: formatDate(b.effectiveTo) })
                            : t('since', { date: formatDate(b.effectiveFrom) })}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </TabPanel>
        <TabPanel value="locations">
          <Card>
            {data.locations.length === 0 ? (
              <p className="text-body text-text-2">{t('noLocations')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {data.locations.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-2">
                    <span>
                      <span className="num">{l.code}</span> · {l.name}
                    </span>
                    <Badge tone={l.active ? 'positive' : 'neutral'}>
                      {l.active ? tc('active') : tc('closedLabel')}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </TabPanel>
        <TabPanel value="use">
          <div className="flex flex-col gap-6">
            <Card>
              <CardHeader title={t('inUseTitle')} />
              <p className="mb-3 text-body text-text-2">
                {inUse ? t('inUseSome') : t('inUseNone')}
              </p>
              {data.dependents.length > 0 && (
                <ul className="flex flex-col gap-1">
                  {data.dependents.map((d) => (
                    <li key={d.table} className="flex justify-between gap-2">
                      <span>{tt.has(d.table as never) ? tt(d.table as never) : tt('other')}</span>
                      <span className="num">{d.count}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card>
              <CardHeader title={t('notSetUpTitle')} />
              {notSet.length === 0 ? (
                <p className="text-body text-text-2">{t('notSetUpNone')}</p>
              ) : (
                <ul className="flex list-disc flex-col gap-1 pl-5">
                  {notSet.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              {formatsLine && <p className="mt-3 text-callout text-text-2">{formatsLine}</p>}
            </Card>
          </div>
        </TabPanel>
      </RecordPage>

      <EntityForm open={editing} onOpenChange={setEditing} entity={row} onSent={sentOk} />

      <Dialog open={closing} onOpenChange={setClosing}>
        <DialogContent
          title={t('closeTitle')}
          description={t('closeBody')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setClosing(false)}>{tc('cancel')}</Button>
              <Button
                variant="primary"
                loading={propose.isPending}
                disabled={closeIsBlocked(closeCheck.data, closeDate ?? data.today)}
                onClick={sendClose}
              >
                {t('closeSubmit')}
              </Button>
            </>
          }
        >
          <Field label={t('closeDate')} required>
            <DatePicker
              value={closeDate ?? data.today}
              onValueChange={setCloseDate}
              max={data.today}
              today={data.today}
              clearable={false}
            />
          </Field>
          <CloseBlockersNote check={closeCheck.data} closedOn={closeDate ?? data.today} />
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t('removeTitle')}
        description={t('removeBody')}
        confirmLabel={t('removeConfirm')}
        destructive
        onConfirm={sendRemove}
      />

      <Dialog open={revealing} onOpenChange={setRevealing}>
        <DialogContent
          title={t('revealTitle')}
          description={t('revealHint')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setRevealing(false)}>{tc('cancel')}</Button>
              <Button
                variant="primary"
                loading={reveal.isPending}
                disabled={reason.trim().length < 3}
                onClick={showPan}
              >
                {t('revealConfirm')}
              </Button>
            </>
          }
        >
          <Field label={t('revealReason')} required>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </DialogContent>
      </Dialog>
    </SectionSideLayout>
  );
}
