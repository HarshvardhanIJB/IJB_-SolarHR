'use client';

import { Badge, Banner, Card, CollectionPage } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { dayFirst, useErrorText, type MatterSummary } from './hooks';
import { LinkButton, ListState } from './parts';

/** The stage in words, or "served" when the matter is the respondent's (they are never told the stage). */
export function useStageText() {
  const t = useTranslations('helpdesk.confidential');
  return (stage: string | null): string =>
    stage === null ? t('servedOnYou') : t(`stages.${stage}` as never);
}

export function MatterBadges({ matter }: { matter: MatterSummary }) {
  const t = useTranslations('helpdesk.confidential');
  const stageText = useStageText();
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Badge tone="accent" icon={false}>
        {t(`viewers.${matter.viewer}` as never)}
      </Badge>
      <Badge tone="neutral" icon={false}>
        {stageText(matter.stage)}
      </Badge>
      {matter.clock?.late && (
        <span data-testid="matter-late">
          <Badge tone="negative">{t('late', { days: matter.clock.daysLate ?? 0 })}</Badge>
        </span>
      )}
      {matter.presidingNamed && (
        <span data-testid="matter-presiding-named">
          <Badge tone="warning">{t('presidingNamed')}</Badge>
        </span>
      )}
      {matter.filedLate && <Badge tone="warning">{t('filedLate')}</Badge>}
    </span>
  );
}

function YearSummary({ kind }: { kind: 'grievance' | 'posh' }) {
  const t = useTranslations('helpdesk.confidential');
  const today = trpc.helpdesk.confidential.matters.today.useQuery(undefined, { retry: false });
  const year = Number((today.data?.today ?? '').slice(0, 4));
  const summary = trpc.helpdesk.confidential.matters.year.useQuery(
    { kind, year },
    { enabled: Number.isInteger(year) && year > 2000, retry: false },
  );
  if (!summary.data) return null;
  return (
    <Card className="flex flex-col gap-1" data-testid={`year-${kind}`}>
      <p className="text-callout font-medium text-text">
        {t('yearTitle', { kind: t(`kinds.${kind}` as never), year })}
      </p>
      <p className="text-callout text-text-2">
        {t('yearCounts', {
          received: summary.data.received,
          closed: summary.data.closed,
          open: summary.data.openBeyondInquiryLimit,
        })}
      </p>
    </Card>
  );
}

/**
 * The confidential area: only the matters the person is a party to or sits on the committee of.
 * Nothing else is listed, counted or hinted at.
 *
 * TESTIDS: matters-page, matters-new, matters-list, matter-row, matters-empty, year-posh, year-grievance
 */
export function MattersPage() {
  const t = useTranslations('helpdesk.confidential');
  const errorText = useErrorText();
  const stageText = useStageText();
  const list = trpc.helpdesk.confidential.matters.list.useQuery(undefined, { retry: false });
  const committeeKinds = new Set(
    (list.data ?? []).filter((m) => m.viewer === 'member').map((m) => m.kind),
  );
  const raise = (
    <LinkButton href="/staff/confidential/new" variant="primary" testId="matters-new">
      <Plus aria-hidden="true" /> {t('raise')}
    </LinkButton>
  );
  return (
    <div data-testid="matters-page">
      <CollectionPage
        header={{ title: t('title'), subtitle: t('subtitle'), actions: raise }}
        above={
          <div className="flex flex-col gap-3">
            <Banner tone="info" title={t('privacyTitle')}>
              {t('privacyText')}
            </Banner>
            {committeeKinds.has('posh') && <YearSummary kind="posh" />}
            {committeeKinds.has('grievance') && <YearSummary kind="grievance" />}
          </div>
        }
        table={
          <div data-testid="matters-list">
            <ListState
              query={list}
              errorTitle={errorText(list.error)}
              empty={{ title: t('emptyTitle'), description: t('emptyText'), action: raise }}
            >
              {(rows) => (
                <ul className="flex flex-col gap-3">
                  {rows.map((m) => (
                    <li key={m.id}>
                      <Link
                        href={`/staff/confidential/${m.id}`}
                        className="block rounded-card focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
                        data-testid="matter-row"
                      >
                        <Card interactive className="flex flex-col gap-2">
                          <span className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-body font-medium text-text">
                              {t(`kinds.${m.kind}` as never)} · {m.reference}
                            </span>
                            <MatterBadges matter={m} />
                          </span>
                          <span className="text-callout text-text-2">
                            {m.raisedOn
                              ? t('raisedOn', { date: dayFirst(m.raisedOn) })
                              : stageText(m.stage)}
                            {m.clock?.dueOn
                              ? ` · ${t('dueOn', { date: dayFirst(m.clock.dueOn) })}`
                              : ''}
                          </span>
                        </Card>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </ListState>
          </div>
        }
      />
    </div>
  );
}
