'use client';

import { Button, Card } from '@solarhr/ui';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { JOINING_PATHS, useT } from './hooks';

/**
 * A card on the candidate's home that leads them to their welcome page once their joining exists. It
 * shows nothing for someone who has none (the server says "not found"), so it is safe to place anywhere.
 */
export function JoiningEntry() {
  const t = useT('entry');
  const query = trpc.joining.me.welcome.useQuery(undefined, { retry: false });
  const view = query.data;
  if (!view) return null;
  const unsigned = view.policies.filter((p) => p.status !== 'signed').length;
  return (
    <Card className="flex flex-col gap-3" data-testid="joining-entry">
      <div>
        <h2 className="text-title-3">{t('title')}</h2>
        <p className="mt-1 text-callout text-text-2">
          {unsigned > 0 ? t('bodyPolicies', { count: unsigned }) : t('body')}
        </p>
      </div>
      <Button
        asChild
        variant="secondary"
        trailing={<ArrowRight aria-hidden="true" />}
        className="self-start"
      >
        <Link href={JOINING_PATHS.candidateWelcome} data-testid="joining-entry-link">
          {t('open')}
        </Link>
      </Button>
    </Card>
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
