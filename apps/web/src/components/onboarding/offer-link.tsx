'use client';

import { Button, toast } from '@solarhr/ui';
import { ClipboardCheck } from 'lucide-react';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { ONBOARDING_PATHS, useCan, useOnboardingError, useT } from './hooks';

/**
 * From an accepted offer to the joining formalities of the candidate: opens the case, or (for someone who may)
 * starts one by hand when the offer was accepted before there was a case.
 */
export function OnboardingLink({ applicationId }: { applicationId: string }) {
  const t = useT('offerLink');
  const { can } = useCan();
  const errorText = useOnboardingError();
  const utils = trpc.useUtils();
  const found = trpc.onboarding.forApplication.useQuery({ applicationId }, { retry: false });
  const start = trpc.onboarding.start.useMutation({
    onSuccess: () => void utils.onboarding.forApplication.invalidate({ applicationId }),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (found.isLoading || found.isError) return null;
  if (found.data?.caseId) {
    return (
      <Button asChild variant="secondary" leading={<ClipboardCheck aria-hidden="true" />}>
        <Link href={ONBOARDING_PATHS.case(found.data.caseId)} data-testid="open-onboarding">
          {t('open')}
        </Link>
      </Button>
    );
  }
  if (!can('onboarding.case.manage')) return null;
  return (
    <Button
      variant="secondary"
      leading={<ClipboardCheck aria-hidden="true" />}
      loading={start.isPending}
      onClick={() => start.mutate({ applicationId })}
      data-testid="start-onboarding"
    >
      {t('start')}
    </Button>
  );
}
