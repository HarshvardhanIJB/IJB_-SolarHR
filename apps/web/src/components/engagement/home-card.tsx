'use client';

import { Button, Card, CardHeader } from '@solarhr/ui';
import { Heart } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { HomeData } from '../home/hooks';
import { Feed } from './feed';
import { GiveKudosDialog } from './give-kudos';

/** The newest thank-you notes on the home page, and the way to add one. */
export function RecognitionCard({
  recognition,
}: {
  recognition: NonNullable<HomeData['recognition']>;
}) {
  const t = useTranslations('engagement.home');
  const [giving, setGiving] = useState(false);
  return (
    <Card data-testid="home-recognition" data-e2e-volatile>
      <CardHeader
        title={t('title')}
        action={
          <Button asChild variant="link" size="sm">
            <Link href="/staff/recognition">{t('all')}</Link>
          </Button>
        }
      />
      {recognition.items.length === 0 ? (
        <p className="text-callout text-text-2">{t('empty')}</p>
      ) : (
        <Feed items={recognition.items} />
      )}
      {recognition.canGive && (
        <div className="mt-4">
          <Button
            variant="secondary"
            leading={<Heart aria-hidden="true" />}
            onClick={() => setGiving(true)}
          >
            {t('give')}
          </Button>
          <GiveKudosDialog open={giving} onClose={() => setGiving(false)} />
        </div>
      )}
    </Card>
  );
}
