'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { JOINING_PATHS, useT } from './hooks';

/**
 * A quiet row on the candidate's home that leads them to their welcome page once their joining exists. It
 * shows nothing for someone who has none (the server says "not found"), so it is safe to place anywhere.
 */
export function JoiningEntry() {
  const t = useT('entry');
  const query = trpc.joining.me.welcome.useQuery(undefined, { retry: false });
  const view = query.data;
  if (!view) return null;
  const unsigned = view.policies.filter((p) => p.status !== 'signed').length;
  return (
    <div className="border-y border-border py-4" data-testid="joining-entry">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-body text-text-2">
        {unsigned > 0 ? t('bodyPolicies', { count: unsigned }) : t('body')}
      </p>
      <Link
        href={JOINING_PATHS.candidateWelcome}
        className="mt-1 inline-flex min-h-[44px] items-center gap-1 rounded-control text-body font-medium text-text underline-offset-4 hover:underline"
        data-testid="joining-entry-link"
      >
        {t('open')}
        <ChevronRight aria-hidden="true" className="size-[20px] shrink-0 text-text-2" />
      </Link>
    </div>
  );
}

/**
 * Links from an onboarding case or an employee record to the joining record and the probation, for
 * the people who may read them. Renders nothing when there is nothing to link to.
 */
export function JoiningLinks({ personId }: { personId: string }) {
  const t = useT('links');
  const query = trpc.joining.links.useQuery({ personId }, { retry: false });
  const links = query.data;
  if (!links || (!links.joiningId && !links.probationEmploymentId)) return null;
  return (
    <nav
      aria-label={t('label')}
      className="flex flex-wrap items-center gap-3 text-callout"
      data-testid="joining-links"
    >
      {links.joiningId && (
        <Link
          href={JOINING_PATHS.joiner(links.joiningId)}
          className="text-accent-ink underline-offset-2 hover:underline"
          data-testid="link-joining"
        >
          {t('joining')}
        </Link>
      )}
      {links.probationEmploymentId && (
        <Link
          href={JOINING_PATHS.probationRecord(links.probationEmploymentId)}
          className="text-accent-ink underline-offset-2 hover:underline"
          data-testid="link-probation"
        >
          {t('probation')}
        </Link>
      )}
    </nav>
  );
}
