'use client';

import {
  Badge,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  toast,
  ConfirmDialog,
} from '@solarhr/ui';
import { BookOpen, CalendarDays, Paperclip, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CertificationSheet, CertificateUploadSheet, SkillSheet } from './record-sheets';
import {
  dayFirst,
  openLink,
  useErrorText,
  useRefresh,
  type AssignmentView,
  type CertificationRecord,
  type SkillRecord,
} from './hooks';
import {
  CertificateBadge,
  LinkButton,
  Note,
  RecordBadge,
  Section,
  SessionCard,
  StateBadge,
} from './parts';

function AssignmentCard({ row }: { row: AssignmentView }) {
  const t = useTranslations('learning.mine');
  return (
    <li>
      <Link
        href={`/staff/learning/courses/${row.trainingId}`}
        className="block rounded-card focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
        data-testid="assignment-row"
        data-training={row.trainingName}
      >
        <Card interactive className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-words text-body font-medium text-text">
              {row.trainingName}
            </span>
            <StateBadge state={row.state} />
          </div>
          <Note>
            {row.completedOn
              ? t('doneOn', { date: dayFirst(row.completedOn) })
              : t('dueOn', { date: dayFirst(row.dueOn) })}
          </Note>
          {row.uncounted && <Note>{t('uncounted', { date: dayFirst(row.uncounted.heldOn) })}</Note>}
        </Card>
      </Link>
    </li>
  );
}

export function CertificationList({
  rows,
  onAttach,
  onCorrect,
}: {
  rows: CertificationRecord[];
  onAttach?: (id: string) => void;
  onCorrect?: (row: CertificationRecord) => void;
}) {
  const t = useTranslations('learning.record');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const fail = (error: unknown) => toast({ tone: 'negative', title: errorText(error) });
  const download = trpc.learning.record.download.useMutation({
    onSuccess: (file) => openLink(file.url),
    onError: fail,
  });
  const withdraw = trpc.learning.record.withdraw.useMutation({
    onSuccess: () => void refresh(),
    onError: fail,
  });
  const [withdrawing, setWithdrawing] = useState<{ id: string; name: string } | null>(null);
  return (
    <>
      <ul className="flex flex-col gap-3">
        {rows.map((row) => (
          <li key={row.id} data-testid="certification-row" data-name={row.name}>
            <Card className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-body font-medium text-text">{row.name}</span>
                <span className="flex flex-wrap items-center gap-2">
                  {row.safetyCritical && <Badge tone="neutral">{t('safety')}</Badge>}
                  {row.status === 'confirmed' ? (
                    <CertificateBadge state={row.state} />
                  ) : (
                    <RecordBadge status={row.status} />
                  )}
                </span>
              </div>
              <Note>
                {row.issuer}
                {row.certificateNumber ? ` · ${row.certificateNumber}` : ''} ·{' '}
                {t('issued', { date: dayFirst(row.issuedOn) })}
                {row.expiresOn ? ` · ${t('validUntil', { date: dayFirst(row.expiresOn) })}` : ''}
              </Note>
              {row.status === 'proposed' && row.requiresDocument && !row.hasDocument && (
                <Note>{t('needsFile')}</Note>
              )}
              {row.status === 'rejected' && <Note>{row.decisionNote}</Note>}
              <div className="flex flex-wrap gap-2">
                {onCorrect && row.canCorrect && (
                  <Button onClick={() => onCorrect(row)} data-testid="certificate-correct">
                    {t('correct')}
                  </Button>
                )}
                {row.hasDocument && (
                  <Button
                    onClick={() => download.mutate({ certificationId: row.id })}
                    data-testid="certificate-open"
                  >
                    {t('openFile')}
                  </Button>
                )}
                {onAttach && row.canUpload && (
                  <Button
                    leading={<Paperclip />}
                    onClick={() => onAttach(row.id)}
                    data-testid="certificate-attach"
                  >
                    {row.hasDocument ? t('replaceFile') : t('attach')}
                  </Button>
                )}
                {row.canWithdraw && (
                  <Button onClick={() => setWithdrawing({ id: row.id, name: row.name })}>
                    {t('withdraw')}
                  </Button>
                )}
              </div>
            </Card>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={withdrawing !== null}
        onOpenChange={(open) => !open && setWithdrawing(null)}
        title={t('withdrawTitle', { name: withdrawing?.name ?? '' })}
        description={t('withdrawText')}
        confirmLabel={t('withdraw')}
        destructive
        onConfirm={() => withdraw.mutate({ kind: 'certification', id: withdrawing!.id })}
      />
    </>
  );
}

export function SkillList({ rows }: { rows: SkillRecord[] }) {
  const t = useTranslations('learning.record');
  const refresh = useRefresh();
  const errorText = useErrorText();
  const withdraw = trpc.learning.record.withdraw.useMutation({
    onSuccess: () => void refresh(),
    onError: (error) => toast({ tone: 'negative', title: errorText(error) }),
  });
  const [withdrawing, setWithdrawing] = useState<{ id: string; name: string } | null>(null);
  return (
    <>
      <ul className="flex flex-col gap-3">
        {rows.map((row) => (
          <li key={row.id} data-testid="skill-row" data-name={row.name}>
            <Card className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-col">
                <span className="text-body font-medium text-text">{row.name}</span>
                <Note>{row.levelName}</Note>
                {row.status === 'rejected' && <Note>{row.decisionNote}</Note>}
              </span>
              <span className="flex flex-wrap items-center gap-2">
                <RecordBadge status={row.status} />
                {row.canWithdraw && (
                  <Button onClick={() => setWithdrawing({ id: row.id, name: row.name })}>
                    {t('withdraw')}
                  </Button>
                )}
              </span>
            </Card>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={withdrawing !== null}
        onOpenChange={(open) => !open && setWithdrawing(null)}
        title={t('withdrawTitle', { name: withdrawing?.name ?? '' })}
        description={t('withdrawText')}
        confirmLabel={t('withdraw')}
        destructive
        onConfirm={() => withdraw.mutate({ kind: 'skill', id: withdrawing!.id })}
      />
    </>
  );
}

/**
 * My learning: what is due, my certificates and skills, the sessions, and the plan for my role.
 * Works at 360 px: one column of cards.
 */
export function MyLearningPage() {
  const t = useTranslations('learning.mine');
  const mine = trpc.learning.mine.useQuery(undefined, { retry: false });
  const [certOpen, setCertOpen] = useState(false);
  const [skillOpen, setSkillOpen] = useState(false);
  const [attachTo, setAttachTo] = useState<string | null>(null);

  if (mine.isLoading) return <PageSkeleton kind="collection" label={t('loading')} />;
  if (!mine.data) {
    return (
      <Page>
        <LoadError query={mine} />
      </Page>
    );
  }
  const data = mine.data;
  const open = data.assignments.filter((a) => a.state !== 'done');
  const done = data.assignments.filter((a) => a.state === 'done');

  return (
    <Page width="reading">
      <div data-testid="learning-page">
        <PageHeader
          title={t('title')}
          subtitle={t('subtitle')}
          actions={
            <>
              <LinkButton href="/staff/learning/catalogue" testId="learning-catalogue">
                <BookOpen aria-hidden="true" /> {t('catalogue')}
              </LinkButton>
              <LinkButton href="/staff/learning/calendar" testId="learning-calendar">
                <CalendarDays aria-hidden="true" /> {t('calendar')}
              </LinkButton>
            </>
          }
        />
        {!data.personId ? (
          <EmptyState illustration="people" title={t('noPerson')} description={t('noPersonText')} />
        ) : (
          <>
            <Section title={t('todo')} testId="learning-todo">
              {open.length === 0 ? (
                <EmptyState
                  illustration="done"
                  title={t('nothingDue')}
                  description={t('nothingDueText')}
                />
              ) : (
                <ul className="flex flex-col gap-3">
                  {open.map((row) => (
                    <AssignmentCard key={row.id} row={row} />
                  ))}
                </ul>
              )}
            </Section>
            <Section
              title={t('certificates')}
              testId="learning-certificates"
              action={
                <Button
                  leading={<Plus />}
                  onClick={() => setCertOpen(true)}
                  data-testid="add-certificate"
                >
                  {t('addCertificate')}
                </Button>
              }
            >
              {data.certifications.length === 0 ? (
                <Note>{t('noCertificates')}</Note>
              ) : (
                <CertificationList rows={data.certifications} onAttach={setAttachTo} />
              )}
            </Section>
            <Section
              title={t('skills')}
              testId="learning-skills"
              action={
                <Button
                  leading={<Plus />}
                  onClick={() => setSkillOpen(true)}
                  data-testid="add-skill"
                >
                  {t('addSkill')}
                </Button>
              }
            >
              {data.skills.length === 0 ? (
                <Note>{t('noSkills')}</Note>
              ) : (
                <SkillList rows={data.skills} />
              )}
            </Section>
            {done.length > 0 && (
              <Section title={t('finished')} testId="learning-done">
                <ul className="flex flex-col gap-3">
                  {done.map((row) => (
                    <AssignmentCard key={row.id} row={row} />
                  ))}
                </ul>
              </Section>
            )}
          </>
        )}
        <Section title={t('sessions')} testId="learning-sessions">
          {data.sessions.length === 0 ? (
            <Note>{t('noSessions')}</Note>
          ) : (
            <ul className="flex flex-col gap-3">
              {data.sessions.map((session) => (
                <SessionCard key={session.id} session={session} />
              ))}
            </ul>
          )}
        </Section>
        {data.plans.map((plan) => (
          <Section key={plan.id} title={plan.name} testId="learning-plan">
            <Card className="flex flex-col gap-2">
              {plan.trainings.map((x) => (
                <Link
                  key={x.id}
                  href={`/staff/learning/courses/${x.id}`}
                  className="flex items-center justify-between gap-2 text-body text-accent-ink"
                >
                  <span>{x.name}</span>
                  <Badge tone={x.done ? 'positive' : 'neutral'}>
                    {x.done ? t('planDone') : t('planOpen')}
                  </Badge>
                </Link>
              ))}
            </Card>
          </Section>
        ))}
      </div>
      {data.personId && (
        <>
          <CertificationSheet
            own
            personId={data.personId}
            open={certOpen}
            onOpenChange={setCertOpen}
            onSaved={setAttachTo}
          />
          <SkillSheet own personId={data.personId} open={skillOpen} onOpenChange={setSkillOpen} />
          <CertificateUploadSheet certificationId={attachTo} onClose={() => setAttachTo(null)} />
        </>
      )}
    </Page>
  );
}
