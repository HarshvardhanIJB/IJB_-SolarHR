'use client';

import { Page, PageHeader, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { RecordSection } from '../org/record-section';
import { useCan, useErrorText } from './hooks';
import { PeopleSectionNav } from './section-nav';

/** Whether the reader both sees pay and proposes overtime classes: who the list is for. */
export const mayCheckExemptions = (can: (permission: string) => boolean): boolean =>
  can('compensation.pay.read') && can('people.employment.manage');

interface Person {
  personId: string;
  name: string;
  title: string;
  gradeCode: string;
}

/** HR's list of people classed exempt whose wages are at or under the supervisory wage. */
export function OvertimeCheckPage() {
  const t = useTranslations('people.overtimeCheck');
  const errorText = useErrorText();
  const { can, ready } = useCan();
  const allowed = mayCheckExemptions(can);
  const check = trpc.compensation.overtimeCheck.useQuery(undefined, {
    retry: false,
    enabled: allowed,
  });
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<PeopleSectionNav inHeader />}
      />
      <RecordSection title={t('listTitle')} subtitle={t('listNote')}>
        {ready && !allowed && (
          <p className="text-callout text-text-2" data-testid="overtime-check-hidden">
            {t('noAccess')}
          </p>
        )}
        {check.isError && (
          <LoadError query={{ refetch: check.refetch }} title={t('loadFailed')}>
            {errorText(check.error)}
          </LoadError>
        )}
        {check.isLoading && <Skeleton className="h-16" />}
        {check.data && <ExemptionList data={check.data} />}
      </RecordSection>
    </Page>
  );
}

/** Who to check, and who could not be: "nobody" is only said when everybody was looked at. */
function ExemptionList({
  data,
}: {
  data: {
    knownThreshold: boolean;
    people: Person[];
    notChecked: (Person & { why: 'no_pay' | 'not_worked_out' })[];
    outsideScope: number;
  };
}) {
  const t = useTranslations('people.overtimeCheck');
  if (!data.knownThreshold) return <p className="text-callout text-text-2">{t('noThreshold')}</p>;
  const list = (people: Person[], testId: string) => (
    <ul className="flex flex-col divide-y divide-border" data-testid={testId}>
      {people.map((person) => (
        <li key={person.personId} className="py-2">
          <span className="block text-body">{person.name}</span>
          <span className="block text-callout text-text-2">
            {person.title} · {person.gradeCode}
          </span>
        </li>
      ))}
    </ul>
  );
  const unchecked = data.notChecked.length + data.outsideScope;
  return (
    <div className="flex flex-col gap-3">
      {data.people.length > 0 ? (
        list(data.people, 'overtime-check')
      ) : (
        <p className="text-callout text-text-2">
          {t(unchecked > 0 ? 'nobodyAmongChecked' : 'nobody')}
        </p>
      )}
      {(['no_pay', 'not_worked_out'] as const).map((why) => {
        const found = data.notChecked.filter((p) => p.why === why);
        if (found.length === 0) return null;
        return (
          <div key={why}>
            <p className="text-callout">{t(`notChecked.${why}`)}</p>
            {list(found, `overtime-check-${why}`)}
          </div>
        );
      })}
      {data.outsideScope > 0 && (
        <p className="text-callout" data-testid="overtime-check-outside">
          {t('outsideScope', { count: data.outsideScope })}
        </p>
      )}
    </div>
  );
}
