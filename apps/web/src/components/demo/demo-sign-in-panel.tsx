'use client';

import { Banner, Button, Card } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { goTo } from '../../lib/navigation';

export interface DemoPersonOption {
  key: string;
  name: string;
  userType: 'staff' | 'candidate';
}

/**
 * Demo mode only (the page does not render it otherwise): sign in as one of the seeded, invented
 * people, listed by role, with no password. Starts the session on the server and goes to the
 * person's home (or to `next` for staff).
 */
export function DemoSignInPanel({
  people,
  next,
}: {
  people: DemoPersonOption[];
  next: string | null;
}) {
  const t = useTranslations('demo.signInAs');
  const tr = useTranslations('demo.signInAs.roles');
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  async function signIn(person: DemoPersonOption) {
    if (pendingKey) return;
    setPendingKey(person.key);
    setFailed(false);
    try {
      const response = await fetch('/api/auth/demo/sign-in', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: person.key }),
      });
      const body = (await response.json()) as { ok?: boolean; redirect?: string | null };
      if (!response.ok || !body.ok || !body.redirect) throw new Error('refused');
      goTo(person.userType === 'staff' && next ? next : body.redirect);
    } catch {
      setFailed(true);
      setPendingKey(null);
    }
  }

  if (people.length === 0) return null;
  return (
    <section
      aria-labelledby="demo-sign-in-title"
      data-demo-panel
      className="mx-auto flex w-full max-w-md flex-col gap-3"
    >
      <header className="flex flex-col gap-1">
        <h2 id="demo-sign-in-title" className="text-headline">
          {t('title')}
        </h2>
        <p className="text-callout text-text-2">{t('subtitle')}</p>
      </header>
      {failed && <Banner tone="negative" title={t('failed')} />}
      <Card padding="none" className="flex flex-col divide-y divide-border">
        {people.map((person) => {
          const role = tr(person.key as 'hradmin');
          return (
            <div key={person.key} className="flex items-center gap-3 px-4 py-3">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-body font-medium">{role}</span>
                <span className="truncate text-callout text-text-2">{person.name}</span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                loading={pendingKey === person.key}
                disabled={pendingKey !== null && pendingKey !== person.key}
                aria-label={t('action', { role })}
                data-demo-person={person.key}
                onClick={() => void signIn(person)}
              >
                {t('signIn')}
              </Button>
            </div>
          );
        })}
      </Card>
    </section>
  );
}
