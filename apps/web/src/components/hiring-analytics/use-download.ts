'use client';

import { toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

/** Saves a file under the name the server gave it. */
function save(blob: Blob, disposition: string | null): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = /filename="([^"]+)"/.exec(disposition ?? '')?.[1] ?? 'hiring.xlsx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** Fetches an export and saves it; a refusal or failure is said, not left as a dead download. */
export function useDownload() {
  const t = useTranslations('analytics.errors');
  const [pending, setPending] = useState(false);
  const why = (status: number) => {
    if (status === 401) return t('signedOut');
    if (status === 403) return t('noAccess');
    if (status === 404) return t('noFigure');
    return status === 400 ? t('analytics.badPeriod') : t('generic');
  };
  const start = async (href: string) => {
    setPending(true);
    try {
      const response = await fetch(href);
      if (!response.ok) {
        toast({ title: why(response.status), tone: 'negative' });
        return;
      }
      save(await response.blob(), response.headers.get('content-disposition'));
    } catch {
      toast({ title: t('generic'), tone: 'negative' });
    } finally {
      setPending(false);
    }
  };
  return { pending, start };
}
