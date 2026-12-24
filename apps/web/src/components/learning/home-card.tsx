'use client';

import { Badge, Card, CardHeader } from '@solarhr/ui';
import { Award, ChevronRight, GraduationCap, Users } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { useCan } from '../org/hooks';

/**
 * Learning on the home: the person's own due training and certificates, what is overdue in their
 * team and what waits for their confirmation. A request of its own, and nothing at all when there
 * is nothing to do.
 */
export function LearningHomeCard() {
  const t = useTranslations('learning.home');
  const { can } = useCan();
  const query = trpc.learning.home.useQuery(undefined, {
    enabled: can('learning.self.use'),
    retry: false,
  });
  const work = query.data;
  if (!work) return null;
  const rows = [
    work.myTraining && {
      key: 'due',
      text: t('due', { count: work.myTraining.count }),
      href: '/staff/learning',
      late: work.myTraining.overdue > 0,
      icon: <GraduationCap aria-hidden="true" />,
    },
    work.myCertificates && {
      key: 'certificate',
      text: t('certificate', { count: work.myCertificates.count }),
      href: '/staff/learning',
      late: work.myCertificates.expired > 0,
      icon: <Award aria-hidden="true" />,
    },
    work.teamOverdue && {
      key: 'team',
      text: t('team', { count: work.teamOverdue.count }),
      href: '/staff/learning/tracking',
      late: true,
      icon: <Users aria-hidden="true" />,
    },
    work.toConfirm && {
      key: 'confirm',
      text: t('confirm', { count: work.toConfirm.count }),
      href: '/staff/learning/certifications',
      late: false,
      icon: <Award aria-hidden="true" />,
    },
  ].filter((row) => row !== null);
  if (rows.length === 0) return null;
  return (
    <Card data-testid="home-learning">
      <CardHeader title={t('title')} />
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.key}>
            <Link
              href={row.href}
              className="flex min-h-12 items-center gap-3 rounded-card px-2 py-2 hover:bg-hover focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
            >
              <span className="text-accent [&_svg]:size-5">{row.icon}</span>
              <span className="min-w-0 flex-1 text-body text-text">{row.text}</span>
              {row.late && <Badge tone="negative">{t('late')}</Badge>}
              <ChevronRight aria-hidden="true" className="size-4 text-text-2" />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
