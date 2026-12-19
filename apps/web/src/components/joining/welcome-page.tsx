'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogContent,
  EmptyState,
  Skeleton,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Check, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { LoadError } from '../load-error';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { Dated, DATE_TOKEN } from './dated';
import { SignBox } from './sign-box';
import { PolicyList } from './policy-list';
import { clock, useJoiningError, useT, type Welcome } from './hooks';
import { useUserActive } from '../../lib/user-activity';

/*
 * The welcome page (ONB-11): what happens on day one, for the joiner. Before joining it is on the
 * candidate side and shows names, job titles and work email only; after joining it is on the staff
 * side for the first days. The joiner also reads and signs their policies and the joining report here.
 */

export function WelcomePage({ side }: { side: 'candidate' | 'staff' }) {
  const t = useT('welcome');
  const query = trpc.joining.me.welcome.useQuery(undefined, { retry: false });
  const preparing = query.data?.policies.some((p) => p.preparing) ?? false;
  const active = useUserActive();
  useEffect(() => {
    if (!preparing || !active) return;
    const timer = setInterval(() => void query.refetch(), 3000);
    return () => clearInterval(timer);
  }, [preparing, active, query]);
  if (query.isLoading)
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-56 w-full" rounded="card" />
      </div>
    );
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(query)) return <LoadError query={query} />;
  if (query.isLoadingError || !query.data)
    return (
      <Card>
        <EmptyState illustration="inbox" title={t('noneTitle')} description={t('noneBody')} />
      </Card>
    );
  if (side === 'staff' && !query.data.open)
    return (
      <Card>
        <EmptyState illustration="inbox" title={t('closedTitle')} description={t('closedBody')} />
      </Card>
    );
  // A refresh that failed keeps the page on screen, with the error above it.
  const failed = query.isError ? <LoadError query={query} /> : null;
  return <Welcome view={query.data} side={side} failed={failed} />;
}

function Welcome({
  view,
  side,
  failed,
}: {
  view: Welcome;
  side: 'candidate' | 'staff';
  failed: ReactNode;
}) {
  const t = useT('welcome');
  const tp = useT('plan');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const [signingReport, setSigningReport] = useState(false);
  const signReport = trpc.joining.me.signReport.useMutation();
  const reportLink = trpc.joining.me.reportLink.useMutation();
  const complete = trpc.joining.me.completeTask.useMutation();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const refresh = () => void utils.joining.invalidate();
  const days = Math.round(
    (Date.parse(`${view.joining.date}T00:00:00Z`) - Date.parse(`${view.today}T00:00:00Z`)) /
      86_400_000,
  );
  const plan = (when: 'first_day' | 'first_week') =>
    view.plan?.items.filter((i) => i.when === when) ?? [];
  const unsigned = view.policies.filter((p) => p.status !== 'signed');

  return (
    <div className="flex flex-col gap-6" data-testid="welcome">
      {failed}
      <header className="flex flex-col gap-2">
        <h1 className="text-title-1 md:text-display">
          {t('hello', { name: view.joiner.name.split(' ')[0] ?? '' })}
        </h1>
        <p className="text-headline font-normal text-text-2" data-testid="welcome-position">
          {t('role', {
            position: view.joiner.positionTitle,
            department: view.joiner.departmentName,
          })}
        </p>
      </header>

      <Card padding="md" data-testid="welcome-when">
        <CardHeader title={view.joined ? t('joinedOn') : t('youJoin')} />
        <p data-testid="welcome-joining-date">
          <time dateTime={view.joining.date} className="num inline-block text-title-2">
            {formatDate(view.joining.date)}
          </time>
        </p>
        <p className="mt-1 text-callout text-text-2">
          {view.joined
            ? t('welcomeAboard')
            : days > 0
              ? t('daysToGo', { count: days })
              : days === 0
                ? t('today')
                : t('daysAgo', { count: -days })}
        </p>
        <dl className="mt-4 grid gap-4 sm:grid-cols-3">
          <div>
            <dt className="text-caption text-text-2">{t('reportAt')}</dt>
            <dd className="text-body" data-testid="welcome-place">
              {view.joining.place ?? t('toBeConfirmed')}
            </dd>
          </div>
          <div>
            <dt className="text-caption text-text-2">{t('reportTime')}</dt>
            <dd className="text-body num" data-testid="welcome-time">
              {view.joining.reportTime ? clock(view.joining.reportTime) : t('toBeConfirmed')}
            </dd>
          </div>
          <div>
            <dt className="text-caption text-text-2">{t('askFor')}</dt>
            <dd className="text-body" data-testid="welcome-contact">
              {view.joining.contactName ?? t('toBeConfirmed')}
            </dd>
          </div>
        </dl>
      </Card>

      {view.plan && (
        <Card padding="md" data-testid="welcome-plan">
          <CardHeader title={view.plan.title} />
          <div className="grid gap-6 sm:grid-cols-2">
            {(['first_day', 'first_week'] as const).map((when) => (
              <section key={when} aria-label={tp(when)}>
                <h3 className="mb-2 text-headline">{tp(when)}</h3>
                <ul className="flex flex-col gap-2">
                  {plan(when).map((item, i) => (
                    <li key={i} className="flex gap-3 text-body">
                      <span className="num w-12 shrink-0 text-text-2">{item.time ?? ''}</span>
                      <span>{item.text}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </Card>
      )}

      <Card padding="md" data-testid="welcome-people">
        <CardHeader
          title={t('peopleTitle')}
          subtitle={side === 'candidate' ? t('peopleNote') : undefined}
        />
        <div className="grid gap-6 sm:grid-cols-2">
          <section>
            <h3 className="mb-2 text-headline">{t('manager')}</h3>
            {view.manager ? (
              <p className="text-body" data-testid="welcome-manager">
                {view.manager.name}
                {view.manager.positionTitle ? (
                  <span className="block text-callout text-text-2">
                    {view.manager.positionTitle}
                  </span>
                ) : null}
                {view.manager.workEmail ? (
                  <span className="block text-callout text-text-2">{view.manager.workEmail}</span>
                ) : null}
              </p>
            ) : (
              <p className="text-callout text-text-2">{t('toBeConfirmed')}</p>
            )}
            <h3 className="mb-2 mt-4 text-headline">{t('buddy')}</h3>
            {view.buddy ? (
              <p className="text-body" data-testid="welcome-buddy">
                {view.buddy.name}
                {view.buddy.workEmail ? (
                  <span className="block text-callout text-text-2">{view.buddy.workEmail}</span>
                ) : null}
              </p>
            ) : (
              <p className="text-callout text-text-2">{t('noBuddy')}</p>
            )}
          </section>
          <section>
            <h3 className="mb-2 text-headline">{t('team')}</h3>
            {view.team.length === 0 ? (
              <p className="text-callout text-text-2">{t('noTeam')}</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {view.team.map((m, i) => (
                  <li key={i} className="text-body">
                    {m.name}
                    <span className="text-callout text-text-2"> · {m.positionTitle}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </Card>

      {view.toBring.length > 0 && (
        <Card padding="md" data-testid="welcome-bring">
          <CardHeader title={t('bringTitle')} subtitle={t('bringBody')} />
          <ul className="flex flex-col gap-1">
            {view.toBring.map((b, i) => (
              <li key={i} className="text-body">
                {b.label}
                {b.dueDate ? (
                  <span className="text-callout text-text-2">
                    {' '}
                    · <Dated text={t('bringBy', { date: DATE_TOKEN })} date={b.dueDate} />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {view.report.recorded && !view.joined && (
        <Card padding="md" data-testid="welcome-report">
          <CardHeader
            title={t('reportTitle')}
            subtitle={
              <Dated
                text={t('reportBody', { date: DATE_TOKEN, place: view.report.place ?? '' })}
                date={view.report.date}
              />
            }
          />
          {view.report.signed ? (
            <Banner tone="positive" title={t('reportSigned')} />
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                leading={<ExternalLink aria-hidden="true" />}
                loading={reportLink.isPending}
                onClick={() =>
                  reportLink.mutate(undefined, {
                    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
                    onError: fail,
                  })
                }
              >
                {t('openReport')}
              </Button>
              <Button
                variant="primary"
                onClick={() => setSigningReport(true)}
                data-testid="sign-report"
              >
                {t('signReport')}
              </Button>
            </div>
          )}
        </Card>
      )}

      <Card padding="md" data-testid="welcome-todo">
        <CardHeader
          title={t('todoTitle')}
          subtitle={
            unsigned.length === 0 && view.tasks.every((x) => x.status !== 'open')
              ? t('todoDone')
              : t('todoBody')
          }
        />
        {view.tasks.length > 0 && (
          <ul className="mb-4">
            {view.tasks.map((task) => (
              <li
                key={task.id}
                className="flex items-center gap-3 border-b border-border py-3 last:border-b-0"
                data-testid="my-joiner-task"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium">{task.title}</p>
                  {task.description && (
                    <p className="text-callout text-text-2">{task.description}</p>
                  )}
                </div>
                {task.status === 'open' ? (
                  <Button
                    size="sm"
                    leading={<Check aria-hidden="true" />}
                    loading={complete.isPending}
                    onClick={() =>
                      complete.mutate({ taskId: task.id }, { onSuccess: refresh, onError: fail })
                    }
                  >
                    {t('markDone')}
                  </Button>
                ) : (
                  <Badge tone="positive">{t('done')}</Badge>
                )}
              </li>
            ))}
          </ul>
        )}
        <h3 className="mb-1 text-headline">{t('policiesTitle')}</h3>
        <PolicyList policies={view.policies} onChanged={refresh} />
      </Card>

      {view.letters.length > 0 && (
        <Card padding="md" data-testid="welcome-letters">
          <CardHeader title={t('lettersTitle')} />
          <p className="text-callout text-text-2">{t('lettersBody')}</p>
        </Card>
      )}

      <Dialog open={signingReport} onOpenChange={(o) => !o && setSigningReport(false)}>
        <DialogContent title={t('signReportTitle')} description={t('signReportBody')} size="md">
          <SignBox
            testId="sign-box"
            busy={signReport.isPending}
            onSign={(signature) =>
              signReport.mutate(
                { signature },
                {
                  onSuccess: () => {
                    setSigningReport(false);
                    toast({ title: t('signedToast'), tone: 'positive' });
                    refresh();
                  },
                  onError: fail,
                },
              )
            }
          />
        </DialogContent>
      </Dialog>
      {side === 'candidate' && view.joined && (
        <Banner tone="info" title={t('nowEmployeeTitle')}>
          {t('nowEmployeeBody')}{' '}
          <Link href="/staff/sign-in" className="text-accent-ink underline">
            {t('signIn')}
          </Link>
        </Banner>
      )}
    </div>
  );
}
