'use client';

import { Badge, Button, Card, Page, PageHeader, PageSkeleton, toast } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useCan } from '../org/hooks';
import { LoadError } from '../load-error';
import { dayFirst, useErrorText } from './hooks';
import { CertificationList, SkillList } from './my-learning';
import { Note, Section, StateBadge } from './parts';
import { CertificateUploadSheet, CertificationSheet, SkillSheet } from './record-sheets';

/** One person's learning record, for them, their manager and HR. */
export function PersonLearningPage({ personId }: { personId: string }) {
  const t = useTranslations('learning.person');
  const record = trpc.learning.record.get.useQuery({ personId }, { retry: false });
  const assignments = trpc.learning.record.assignments.useQuery({ personId }, { retry: false });
  // Scores answer only to the person, their manager and the training administrator.
  const scores = trpc.learning.record.scores.useQuery({ personId }, { retry: false });
  const { can } = useCan();
  const errorText = useErrorText();
  const canGrant = can('learning.catalogue.manage');
  const grant = trpc.learning.assignments.grantAttempt.useMutation({
    onSuccess: () => toast({ tone: 'positive', title: t('granted') }),
    onError: (error) => toast({ tone: 'negative', title: errorText(error) }),
  });
  const [certOpen, setCertOpen] = useState(false);
  const [skillOpen, setSkillOpen] = useState(false);
  const [attachTo, setAttachTo] = useState<string | null>(null);
  if (record.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!record.data) {
    return (
      <Page>
        <LoadError query={record} />
      </Page>
    );
  }
  const data = record.data;
  return (
    <Page width="reading">
      <div data-testid="person-learning">
        <PageHeader
          title={data.personName}
          subtitle={t('subtitle')}
          back={
            data.own
              ? { href: '/staff/learning', label: t('back') }
              : { href: '/staff/learning/tracking', label: t('backTracking') }
          }
          {...(data.canPropose
            ? {
                actions: (
                  <>
                    <Button leading={<Plus />} onClick={() => setCertOpen(true)}>
                      {t('addCertificate')}
                    </Button>
                    <Button leading={<Plus />} onClick={() => setSkillOpen(true)}>
                      {t('addSkill')}
                    </Button>
                  </>
                ),
              }
            : {})}
        />
        <Section title={t('training')}>
          {(assignments.data ?? []).length === 0 ? (
            <Note>{t('noTraining')}</Note>
          ) : (
            <ul className="flex flex-col gap-3">
              {assignments.data!.map((row) => (
                <li key={row.id} data-testid="assignment-row" data-training={row.trainingName}>
                  <Card className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-col">
                      <span className="text-body text-text">{row.trainingName}</span>
                      <Note>
                        {row.completedOn
                          ? t('doneOn', { date: dayFirst(row.completedOn) })
                          : t('dueOn', { date: dayFirst(row.dueOn) })}
                      </Note>
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      <StateBadge state={row.state} />
                      {canGrant && row.assessed && row.state !== 'done' && !data.own && (
                        <Button onClick={() => grant.mutate({ assignmentId: row.id })}>
                          {t('grantAttempt')}
                        </Button>
                      )}
                    </span>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title={t('certificates')}>
          {data.certifications.length === 0 ? (
            <Note>{t('noCertificates')}</Note>
          ) : (
            <CertificationList rows={data.certifications} onAttach={setAttachTo} />
          )}
        </Section>
        <Section title={t('skills')}>
          {data.skills.length === 0 ? (
            <Note>{t('noSkills')}</Note>
          ) : (
            <SkillList rows={data.skills} />
          )}
        </Section>
        {(scores.data?.length ?? 0) > 0 && (
          <Section title={t('scores')} testId="person-scores">
            <ul className="flex flex-col gap-3">
              {scores.data!.map((row) => (
                <li key={row.attemptId}>
                  <Card className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-body text-text">
                      {row.trainingName} · {dayFirst(row.date)}
                    </span>
                    <Badge tone={row.passed ? 'positive' : 'warning'}>
                      {t('score', { score: row.scorePercent })}
                    </Badge>
                  </Card>
                </li>
              ))}
            </ul>
          </Section>
        )}
      </div>
      <CertificationSheet
        own={data.own}
        personId={personId}
        open={certOpen}
        onOpenChange={setCertOpen}
        onSaved={setAttachTo}
      />
      <SkillSheet own={data.own} personId={personId} open={skillOpen} onOpenChange={setSkillOpen} />
      <CertificateUploadSheet certificationId={attachTo} onClose={() => setAttachTo(null)} />
    </Page>
  );
}
