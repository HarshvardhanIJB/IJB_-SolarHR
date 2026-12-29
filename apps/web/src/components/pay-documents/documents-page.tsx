'use client';

import {
  boxedExample,
  columnsExample,
  DEFAULT_PAYSLIP_LAYOUT,
  DEFAULT_REGISTER_LAYOUT,
  DEFAULT_SETTLEMENT_LAYOUT,
  LAYOUT_DOCUMENTS,
  matchCode,
  MIN_TYPE_PT,
  money,
  oneSheetType,
  roundingGaps,
  rowFor,
  sheetExample,
  type DocumentLayout,
  type LayoutDocument,
} from '@solarhr/module-payroll-outputs/pure';
import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  DatePicker,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  formatDate,
  toast,
} from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import type { RouterOutputs } from '../org/hooks';
import { useOutputsAccess } from '../payroll-outputs/hooks';
import { SettingsLinks } from '../payroll-outputs/settings-links';
import { PayrollSectionNav } from '../payroll-run/section-nav';
import { useLineLabel, type Setup } from './controls';
import { PayslipEditor } from './payslip-editor';
import { PagePreview } from './preview';
import { RegisterEditor } from './register-editor';
import { SettlementEditor } from './settlement-editor';

type Pending = RouterOutputs['payDocuments']['pending'][number];

/** The company-wide choice in the entity list. */
const ALL = 'all';

const OWN_DESIGN = { payslip: 'boxed', register: 'columns', settlement: 'sheet' } as const;

/** The product's own layout, or the starting point of a company's own. */
function startOf(document: LayoutDocument, own: boolean): DocumentLayout {
  if (document === 'payslip') return own ? boxedExample() : DEFAULT_PAYSLIP_LAYOUT;
  if (document === 'register') return own ? columnsExample() : DEFAULT_REGISTER_LAYOUT;
  return own ? sheetExample() : DEFAULT_SETTLEMENT_LAYOUT;
}

/** The pay lines the last run paid that no row or column of the draft names. */
function unnamed(layout: DocumentLayout, setup: Setup): string[] {
  if (layout.design === 'standard') return [];
  const paid = [...setup.paid];
  if (layout.document === 'settlement')
    paid.push(...setup.lines.filter((l) => l.code.includes('src.settlement.')));
  const missed = paid.filter((line) => {
    const code = matchCode(line.code.replace(/\*$/, ''));
    if (layout.document === 'register') {
      if (line.effect === 'earning' && layout.columns.some((c) => c.source.type === 'earningRows'))
        return false;
      const columns = layout.columns.flatMap((c) =>
        c.source.type === 'lines' ? [{ lines: c.source.lines }] : [],
      );
      return rowFor(columns, code) === null;
    }
    // Employer lines have their own section on a payslip and are not on a settlement.
    if (line.effect === 'employer') return false;
    const rows = line.effect === 'earning' ? layout.earnings : layout.deductions;
    return rows.length > 0 && rowFor(rows, code) === null;
  });
  return [...new Set(missed.map((l) => l.code))];
}

export function DocumentsPage() {
  const t = useTranslations('payDocuments');
  const change = useSearchParams().get('change');
  const setup = trpc.payDocuments.setup.useQuery(undefined, { retry: false });
  const pending = trpc.payDocuments.pending.useQuery(undefined, { retry: false });
  const [document, setDocument] = useState<LayoutDocument>('payslip');
  const [entity, setEntity] = useState(ALL);

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<PayrollSectionNav inHeader />}
      />
      <SettingsLinks />
      {(setup.isLoading || pending.isLoading) && <Skeleton className="h-48" rounded="card" />}
      {setup.isError && <LoadError query={setup} title={t('loadFailed')} />}
      {setup.data && pending.data && (
        <div className="flex flex-col gap-6">
          <Waiting pending={pending.data} setup={setup.data} highlighted={change} />
          <div className="flex flex-wrap items-end gap-3">
            <SegmentedControl
              aria-label={t('documentLabel')}
              value={document}
              onValueChange={setDocument}
              options={LAYOUT_DOCUMENTS.map((d) => ({ value: d, label: t(`document.${d}`) }))}
            />
            <div className="min-w-56">
              <Field label={t('entityLabel')}>
                <Select
                  value={entity}
                  onValueChange={setEntity}
                  options={[
                    { value: ALL, label: t('allEntities') },
                    ...setup.data.entities.map((e) => ({ value: e.id, label: e.name })),
                  ]}
                />
              </Field>
            </div>
          </div>
          <Draft
            key={`${document}:${entity}`}
            document={document}
            legalEntityId={entity === ALL ? null : entity}
            setup={setup.data}
            waiting={pending.data.some(
              (p) => p.document === document && (p.legalEntityId ?? ALL) === entity,
            )}
          />
        </div>
      )}
    </Page>
  );
}

/** Every proposal waiting for its second person, with its preview and the decision. */
function Waiting({
  pending,
  setup,
  highlighted,
}: {
  pending: Pending[];
  setup: Setup;
  highlighted: string | null;
}) {
  const t = useTranslations('payDocuments');
  const utils = trpc.useUtils();
  if (pending.length === 0)
    return highlighted ? (
      <Card>
        <EmptyState illustration="done" title={t('decidedTitle')} description={t('decidedText')} />
      </Card>
    ) : null;
  // The one the approvals inbox opened comes first.
  const ordered = [...pending].sort(
    (a, b) => Number(b.id === highlighted) - Number(a.id === highlighted),
  );
  return (
    <section aria-label={t('waitingTitle')} className="flex flex-col gap-4">
      <h2 className="text-title-2">{t('waitingTitle')}</h2>
      {ordered.map((p) => (
        <Card key={p.id} data-testid="waiting-layout">
          <CardHeader
            title={t(`document.${p.document}`)}
            subtitle={t('waitingFor', {
              entity:
                setup.entities.find((e) => e.id === p.legalEntityId)?.name ?? t('allEntities'),
              date: formatDate(p.effectiveFrom),
              name: p.proposedBy ?? '',
            })}
            action={<Badge tone="warning">{t('waiting')}</Badge>}
          />
          {p.note && <p className="mb-3 text-callout text-text-2">{p.note}</p>}
          {p.layout.document !== 'register' && p.layout.fullIdentifiers.length > 0 && (
            <Banner tone="warning" title={t('identifiers.warningTitle')}>
              {t('identifiers.proposed', {
                list: p.layout.fullIdentifiers.map((i) => t(`identifiers.${i}`)).join(', '),
              })}
            </Banner>
          )}
          <Preview
            document={p.document}
            legalEntityId={p.legalEntityId}
            layout={p.layout}
            label={t('previewProposed')}
          />
          {p.approvalRequestId && (
            <ApprovalPanel
              requestId={p.approvalRequestId}
              onDecided={() => void utils.payDocuments.invalidate()}
              allowSendBack={false}
              rejectNeedsReason
            />
          )}
        </Card>
      ))}
    </section>
  );
}

function errorKey(error: unknown): string {
  return error instanceof TRPCClientError
    ? String(error.message).replace(/^errors\.payrollOutputs\./, '')
    : '';
}

/** Where the rows as printed would not add up to the total as printed. */
function RoundingWarning({
  layout,
  legalEntityId,
}: {
  layout: DocumentLayout;
  legalEntityId: string | null;
}) {
  const t = useTranslations('payDocuments.rounding');
  // A register's earning columns follow the payslip in force.
  const payslip = trpc.payDocuments.current.useQuery(
    { document: 'payslip', legalEntityId },
    { retry: false, enabled: layout.document === 'register' },
  );
  const slip = payslip.data?.layout;
  const gaps = roundingGaps(layout, slip?.document === 'payslip' ? slip : DEFAULT_PAYSLIP_LAYOUT);
  if (gaps.length === 0) return null;
  const rupees = (paise: bigint) => money(paise, 2, true);
  return (
    <Banner tone="warning" title={t('title')}>
      {t('hint')}
      <ul className="mt-1">
        {gaps.map((g) => (
          <li key={g.total}>
            {t('line', {
              total: g.total,
              rows: rupees(g.rows),
              printed: rupees(g.printed),
              difference: rupees(g.printed > g.rows ? g.printed - g.rows : g.rows - g.printed),
            })}
          </li>
        ))}
      </ul>
    </Banner>
  );
}

/** Whether a register kept to one sheet can be read there, said before it is sent. */
function SheetFit({
  layout,
  legalEntityId,
}: {
  layout: DocumentLayout;
  legalEntityId: string | null;
}) {
  const t = useTranslations('payDocuments.register');
  const wanted =
    layout.document === 'register' && layout.design === 'columns' && layout.fit === 'one_sheet';
  const payslip = trpc.payDocuments.current.useQuery(
    { document: 'payslip', legalEntityId },
    { retry: false, enabled: wanted },
  );
  if (!wanted) return null;
  const slip = payslip.data?.layout;
  const needed = oneSheetType(layout, slip?.document === 'payslip' ? slip : DEFAULT_PAYSLIP_LAYOUT);
  return needed < MIN_TYPE_PT ? (
    <Banner tone="warning" title={t('tooWideTitle', { page: layout.page })}>
      {t('tooWide', { needed, smallest: MIN_TYPE_PT })}
    </Banner>
  ) : (
    <p className="text-callout text-text-2">
      {t('fits', { page: layout.page, size: Math.min(needed, layout.typeSize) })}
    </p>
  );
}

function Preview({
  document,
  legalEntityId,
  layout,
  label,
}: {
  document: LayoutDocument;
  legalEntityId: string | null;
  layout: DocumentLayout;
  label: string;
}) {
  const t = useTranslations('payDocuments');
  const preview = trpc.payDocuments.preview.useMutation({
    onError: () => toast({ title: t('errors.layoutInvalid'), tone: 'negative' }),
  });
  return (
    <div className="mb-3 flex flex-col gap-3">
      <Button
        className="self-start"
        loading={preview.isPending}
        onClick={() =>
          preview.mutate({
            document,
            legalEntityId,
            layout: layout as unknown as Record<string, unknown>,
          })
        }
      >
        {label}
      </Button>
      <RoundingWarning layout={layout} legalEntityId={legalEntityId} />
      <SheetFit layout={layout} legalEntityId={legalEntityId} />
      {preview.data && (
        <PagePreview
          html={preview.data.html}
          landscape={preview.data.landscape}
          page={preview.data.page}
        />
      )}
    </div>
  );
}

function Draft({
  document,
  legalEntityId,
  setup,
  waiting,
}: {
  document: LayoutDocument;
  legalEntityId: string | null;
  setup: Setup & { today: string };
  waiting: boolean;
}) {
  const t = useTranslations('payDocuments');
  const access = useOutputsAccess();
  const current = trpc.payDocuments.current.useQuery({ document, legalEntityId }, { retry: false });
  const versions = trpc.payDocuments.versions.useQuery(
    { document, legalEntityId },
    { retry: false },
  );
  const utils = trpc.useUtils();
  const [edited, setEdited] = useState<DocumentLayout | null>(null);
  const [from, setFrom] = useState<string>(setup.today);
  const [note, setNote] = useState('');
  const lineLabel = useLineLabel(setup.lines);
  const propose = trpc.payDocuments.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      setEdited(null);
      void utils.payDocuments.invalidate();
    },
    onError: (error) => {
      const key = errorKey(error);
      toast({
        title: t.has(`errors.${key}` as never) ? t(`errors.${key}` as never) : t('errors.failed'),
        tone: 'negative',
      });
    },
  });
  // A refresh that failed keeps what is on the screen, with the error above it.
  const failed = current.isError && <LoadError query={current} title={t('loadFailed')} />;
  if (!current.data) return failed || <Skeleton className="h-48" rounded="card" />;

  const layout = edited ?? current.data.layout;
  const may = legalEntityId
    ? (setup.entities.find((e) => e.id === legalEntityId)?.canPropose ?? false)
    : setup.canProposeForAll;
  const own = layout.design !== 'standard';
  const missed = unnamed(layout, setup);
  // What a person needs most: preview and send, a few stops from the heading fields. What they
  // should know before sending stands above them.
  const actions = (
    <>
      {missed.length > 0 && (
        <Banner tone="warning" title={t('unnamedTitle')}>
          {t('unnamed', { lines: missed.map(lineLabel).join(', ') })}
        </Banner>
      )}
      <Card>
        <CardHeader title={t('preview.title')} subtitle={t('preview.hint')} />
        <Preview
          document={document}
          legalEntityId={legalEntityId}
          layout={layout}
          label={t('preview.show')}
        />
      </Card>

      {access.ready && may && (
        <Card>
          <CardHeader title={t('proposeTitle')} subtitle={t('proposeHint')} />
          {waiting ? (
            <p className="text-body text-text-2">{t('errors.layoutWaiting')}</p>
          ) : (
            <div className="flex flex-col gap-3">
              <Field label={t('effectiveFrom')} hint={t('effectiveHint')}>
                <DatePicker
                  value={from}
                  onValueChange={(d) => setFrom(d ?? setup.today)}
                  today={setup.today}
                  clearable={false}
                />
              </Field>
              <Field label={t('note')}>
                <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <Button
                variant="primary"
                className="self-start"
                loading={propose.isPending}
                disabled={!edited}
                onClick={() =>
                  propose.mutate({
                    document,
                    legalEntityId,
                    effectiveFrom: from,
                    layout: layout as unknown as Record<string, unknown>,
                    note: note || null,
                  })
                }
              >
                {t('send')}
              </Button>
            </div>
          )}
        </Card>
      )}
    </>
  );

  return (
    <div className="flex flex-col gap-6">
      {failed}
      <Card>
        <CardHeader
          title={t('designTitle')}
          subtitle={current.data.id ? t('inForceOwn') : t('inForceStandard')}
        />
        <SegmentedControl
          aria-label={t('designTitle')}
          value={own ? 'own' : 'standard'}
          onValueChange={(v) => {
            if (v === 'own')
              setEdited(
                current.data.layout.design === OWN_DESIGN[document]
                  ? current.data.layout
                  : startOf(document, true),
              );
            else setEdited(startOf(document, false));
          }}
          options={[
            { value: 'standard', label: t('design.standard') },
            { value: 'own', label: t('design.own') },
          ]}
        />
      </Card>

      {layout.document === 'payslip' && (
        <PayslipEditor value={layout} setup={setup} onChange={setEdited} actions={actions} />
      )}
      {layout.document === 'register' && (
        <RegisterEditor value={layout} setup={setup} onChange={setEdited} actions={actions} />
      )}
      {layout.document === 'settlement' && (
        <SettlementEditor value={layout} setup={setup} onChange={setEdited} actions={actions} />
      )}

      {versions.data && versions.data.length > 0 && (
        <Card>
          <CardHeader title={t('historyTitle')} />
          <ul className="flex flex-col gap-2" data-testid="history">
            {versions.data.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 text-body">
                  {t('version', {
                    date: formatDate(v.effectiveFrom),
                    name: v.proposedBy ?? '',
                  })}
                </span>
                <Badge
                  tone={
                    v.status === 'approved'
                      ? 'positive'
                      : v.status === 'pending'
                        ? 'warning'
                        : 'neutral'
                  }
                >
                  {t(`status.${v.status}`)}
                </Badge>
                <Button size="sm" onClick={() => setEdited(v.layout)}>
                  {t('startFrom')}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
