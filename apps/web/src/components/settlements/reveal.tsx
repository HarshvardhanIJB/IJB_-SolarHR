'use client';

import { Button, Card, CardHeader, Field, Input } from '@solarhr/ui';
import { Eye } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

/*
 * Salary figures are masked until the reader says why they need them (the same rule as revealing
 * pay elsewhere): the reason goes with the request and is logged on the server with the opening.
 */
export function RevealGate({
  testId,
  onReveal,
  title,
}: {
  testId: string;
  onReveal: (reason: string) => void;
  title?: string;
}) {
  const t = useTranslations('settlements.reveal');
  const [reason, setReason] = useState('');
  const ok = reason.trim().length >= 3;
  return (
    <Card padding="md" data-testid={testId}>
      <CardHeader title={title ?? t('title')} subtitle={t('text')} />
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onReveal(reason.trim());
        }}
      >
        <div className="min-w-0 flex-1">
          <Field label={t('reason')}>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={200}
              data-testid={`${testId}-reason`}
            />
          </Field>
        </div>
        <Button
          type="submit"
          variant="primary"
          leading={<Eye />}
          disabled={!ok}
          data-testid={`${testId}-show`}
        >
          {t('show')}
        </Button>
      </form>
    </Card>
  );
}
