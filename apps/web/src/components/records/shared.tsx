'use client';

import {
  cn,
  DatePicker,
  FileUploader,
  formatDate,
  formatMoney,
  SearchField,
  toast,
} from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { putToSignedUrl } from '../documents';
import { useOrgToday } from '../org-today';

/* Small pieces the WP-55 screens (assets, moves, record changes) share. */

export type T = {
  (key: string, values?: Record<string, string | number>): string;
  has: (key: string) => boolean;
};

/**
 * The translator of one message group, e.g. `assets.register`. Keys are checked by a test that
 * reads the sources (`records/messages.test.ts`).
 */
export function useNs(namespace: string): T {
  return useTranslations(namespace as never) as unknown as T;
}

/** Turns an API error (a translation key from the server) into words. */
export function useErrorText() {
  const t = useNs('records.errors');
  const documents = useNs('documents.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      // Some messages name a date, carried as a last part of the key.
      const [, module, code, date] =
        /^errors\.(\w+)\.(\w+)(?:\.(\d{4}-\d{2}-\d{2}))?$/.exec(message) ?? [];
      if (module && code) {
        if (t.has(`${module}.${code}`))
          return t(`${module}.${code}`, date ? { date: formatDate(date, 'en-IN') } : {});
        if (module === 'documents' && documents.has(code)) return documents(code);
      }
      return t('generic');
    },
    [t, documents],
  );
}

export function useFail() {
  const text = useErrorText();
  return useCallback((error: unknown) => toast({ title: text(error), tone: 'negative' }), [text]);
}

/**
 * Gives the focus back to whatever opened a sheet or dialog when it closes (these are opened from
 * state, not from a trigger of the dialog library, which then leaves the focus nowhere).
 */
export function useReturnFocus(open: boolean): void {
  const opener = useRef<HTMLElement | null>(null);
  const pending = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) return;
    window.clearTimeout(pending.current);
    opener.current ??=
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Runs on close and also when the sheet is taken off the page.
    return () => {
      // The library restores focus on a timer; this runs just after it.
      pending.current = window.setTimeout(() => {
        setTimeout(() => {
          opener.current?.focus();
          opener.current = null;
        }, 0);
      }, 0);
    };
  }, [open]);
}

export const day = (iso: string) => formatDate(iso, 'en-IN');
export const money = (paise: string | bigint) => formatMoney(BigInt(paise));

export function SectionLinks({
  label,
  items,
}: {
  label: string;
  items: { href: string; label: string; exact?: boolean }[];
}) {
  const pathname = usePathname();
  return (
    <nav aria-label={label} className="mb-6 flex flex-wrap gap-1">
      {items.map((item) => {
        const active = item.exact
          ? pathname === item.href
          : pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'inline-flex h-8 shrink-0 items-center rounded-control px-3 text-callout outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
              active ? 'bg-accent-soft text-accent-ink' : 'text-text-2 hover:bg-hover',
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** A bordered list row: content on the left, actions on the right (stacked on a phone). */
export function Row({
  children,
  actions,
  testId,
}: {
  children: ReactNode;
  actions?: ReactNode;
  testId?: string;
}) {
  return (
    <li
      className="flex flex-col gap-3 border-b border-border py-4 last:border-b-0 sm:flex-row sm:items-start"
      data-testid={testId}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </li>
  );
}

/** Choose a person by typing part of a name. */
export function PersonPicker({
  label,
  empty,
  people,
  query,
  onQuery,
  onPick,
}: {
  label: string;
  empty: string;
  people: { personId: string; name: string; title?: string | null }[] | undefined;
  query: string;
  onQuery: (q: string) => void;
  onPick: (personId: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <SearchField value={query} onValueChange={onQuery} placeholder={label} aria-label={label} />
      {people && people.length === 0 && <p className="text-callout text-text-2">{empty}</p>}
      <ul aria-label={label} className="flex flex-col gap-1">
        {(people ?? []).map((person) => (
          <li key={person.personId}>
            <button
              type="button"
              onClick={() => onPick(person.personId)}
              className="flex w-full flex-col items-start rounded-control px-3 py-2 text-left outline-none hover:bg-hover focus-visible:ring-3 focus-visible:ring-accent-soft"
              data-testid="person-option"
            >
              <span className="text-body">{person.name}</span>
              {person.title && <span className="text-callout text-text-2">{person.title}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A file to a signed URL: ask for it, put it, tell the server it is there. */
export async function sendFile<
  R extends { intentId: string; url: string; headers: Record<string, string> },
>(
  file: File,
  request: (meta: { fileName: string; mediaType: string; sizeBytes: number }) => Promise<R>,
  complete: (intentId: string) => Promise<unknown>,
): Promise<void> {
  const ticket = await request({
    fileName: file.name,
    mediaType: file.type,
    sizeBytes: file.size,
  });
  await putToSignedUrl(ticket.url, ticket.headers, file, () => undefined);
  await complete(ticket.intentId);
}

export function FilePick({
  title,
  accept = 'application/pdf,image/jpeg,image/png,image/webp',
  camera,
  onFile,
}: {
  title: string;
  accept?: string;
  camera?: boolean;
  onFile: (file: File) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const t = useNs('assets.upload');
  const fail = useFail();
  return (
    <FileUploader
      compact
      accept={accept}
      title={busy ? t('uploading') : title}
      disabled={busy}
      {...(camera ? { camera: true } : {})}
      onFiles={(files) => {
        const [file] = files;
        if (!file) return;
        setBusy(true);
        onFile(file)
          .then(() => toast({ title: t('done'), tone: 'positive' }))
          .catch(fail)
          .finally(() => setBusy(false));
      }}
    />
  );
}

export const openLink = (link: { url: string }) => {
  window.open(link.url, '_blank', 'noopener');
};

/** A date field that keeps ISO text and shows it day-first; "today" is the organisation's. */
export function DateField({
  value,
  onChange,
  min,
  max,
  testId,
  openOn,
  clearable,
}: {
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  testId?: string;
  openOn?: string;
  /** False where a date is always needed. */
  clearable?: boolean;
}) {
  const today = useOrgToday();
  const picker = (
    <DatePicker
      value={value || null}
      onValueChange={(d) => onChange(d ?? '')}
      today={today}
      {...(openOn ? { openOn } : {})}
      {...(clearable === false ? { clearable } : {})}
      {...(min ? { min } : {})}
      {...(max ? { max } : {})}
    />
  );
  return testId ? <div data-testid={testId}>{picker}</div> : picker;
}
