'use client';

import { Banner, DescriptionList, Sheet, SheetContent } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { DecisionButtons } from './decision';

/**
 * One request opened from a list: its facts and, for the person who may decide it, approve and
 * reject. (Buttons live here and not in table rows, so phone cards stay a single control.)
 */
export function DecisionSheet({
  title,
  description,
  items,
  requestId,
  canDecide,
  onClose,
  onDone,
}: {
  title: string;
  description: string;
  items: { label: ReactNode; value: ReactNode }[];
  requestId: string | null;
  canDecide: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('attendance.decision');
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={title}
        description={description}
        footer={
          canDecide && requestId ? (
            <DecisionButtons
              requestId={requestId}
              subject={`${title}, ${description}`}
              onDone={() => {
                onDone();
                onClose();
              }}
            />
          ) : undefined
        }
      >
        <div className="flex flex-col gap-5">
          {!canDecide && <Banner tone="info" title={t('notYours')} />}
          <DescriptionList columns={1} items={items} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
