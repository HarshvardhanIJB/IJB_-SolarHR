'use client';

import { useNs } from '../records/shared';
import { day } from './shared';

/** What was recorded of a domestic enquiry, as the case's HR and the exit's approver read it. */
export function EnquiryFacts({
  record,
}: {
  record: {
    heldOn: string;
    heldBy: string;
    attended: boolean;
    response: string | null;
    responseUnreadable: boolean;
    finding: string | null;
    chargeSheet: { datedOn: string } | null;
  };
}) {
  const t = useNs('offboarding.absenceEnquiry');
  return (
    <div className="flex flex-col gap-1">
      <p className="text-callout text-text-2">
        {[
          t('held', { date: day(record.heldOn), by: record.heldBy }),
          t(record.attended ? 'attendedYes' : 'attendedNo'),
          record.chargeSheet ? t('chargedOn', { date: day(record.chargeSheet.datedOn) }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <p className="text-body whitespace-pre-wrap">
        {record.responseUnreadable
          ? t('responseUnreadable')
          : record.response === null
            ? t('saidNothing')
            : t('said', { response: record.response })}
      </p>
      <p className="text-body whitespace-pre-wrap">
        {record.finding === null ? t('findingUnreadable') : t('found', { finding: record.finding })}
      </p>
    </div>
  );
}
