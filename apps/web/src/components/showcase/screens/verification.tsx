'use client';

import {
  Avatar,
  Badge,
  Button,
  Card,
  CountBadge,
  DocumentViewer,
  Kbd,
  Page,
  PageHeader,
  ProgressBar,
  cn,
  toast,
  useHotkey,
  usePreset,
  m,
} from '@solarhr/ui';
import { Check, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useLayoutEffect, useRef, useState } from 'react';
import { SampleId } from '../sample-doc';

type Decision = 'accepted' | 'rejected' | null;
type Region = { x: number; y: number; w: number; h: number };

interface FieldRow {
  key: 'name' | 'number' | 'dob' | 'issuer';
  entered: string;
  mismatch?: boolean;
}

const queue = [
  { id: 'q1', name: 'Rahul Venkatesh', doc: 'idCard', docsLeft: 3 },
  { id: 'q2', name: 'Vivek Iyengar', doc: 'degree', docsLeft: 2 },
  { id: 'q3', name: 'Zainab Merchant', doc: 'idCard', docsLeft: 4 },
  { id: 'q4', name: 'Pooja Nair', doc: 'bank', docsLeft: 1 },
] as const;

export function VerificationScreen() {
  const t = useTranslations('screens.verify');
  const snappy = usePreset('snappy');
  const [active, setActive] = useState(0);
  const [current, setCurrent] = useState(0);
  const fields: FieldRow[] = [
    { key: 'name', entered: 'Rahul Venkatesh' },
    { key: 'dob', entered: '14/02/1991' },
    { key: 'number', entered: 'ABCPK 4821 Q' },
    { key: 'issuer', entered: 'Sample issuing authority' },
  ];
  // Highlight exactly the value being checked: measured from the document, never its label.
  const docRef = useRef<HTMLDivElement>(null);
  const [regions, setRegions] = useState<Partial<Record<FieldRow['key'], Region>>>({});
  useLayoutEffect(() => {
    const doc = docRef.current?.firstElementChild as HTMLElement | null;
    if (!doc) return;
    const measure = () => {
      const next: Partial<Record<FieldRow['key'], Region>> = {};
      doc.querySelectorAll<HTMLElement>('[data-doc-field]').forEach((el) => {
        const key = el.dataset.docField as FieldRow['key'];
        const pad = 4;
        next[key] = {
          x: (el.offsetLeft - pad) / doc.offsetWidth,
          // 1 px inside the value's line box so sub-pixel rounding never reaches the label.
          y: (el.offsetTop + 1) / doc.offsetHeight,
          w: (el.offsetWidth + pad * 2) / doc.offsetWidth,
          h: (el.offsetHeight - 2) / doc.offsetHeight,
        };
      });
      setRegions(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(doc);
    return () => ro.disconnect();
  }, [active]);
  const [decisions, setDecisions] = useState<Decision[]>(() => fields.map(() => null));
  const decided = decisions.filter(Boolean).length;
  const person = queue[active] ?? queue[0];

  const decide = (d: Decision) => {
    setDecisions((prev) => {
      const next = [...prev];
      next[current] = d;
      const firstOpen = next.findIndex((x, i) => x === null && i > current);
      const anyOpen = next.findIndex((x) => x === null);
      if (anyOpen === -1) {
        const rejected = next.filter((x) => x === 'rejected').length;
        toast({
          title: rejected
            ? t('sentBack', { count: rejected })
            : t('verified', { name: person.name }),
          tone: rejected ? 'warning' : 'positive',
        });
      } else setCurrent(firstOpen >= 0 ? firstOpen : anyOpen);
      return next;
    });
  };

  const nextDoc = () => {
    setActive((a) => (a + 1) % queue.length);
    setDecisions(fields.map(() => null));
    setCurrent(0);
  };

  useHotkey('a', () => decide('accepted'));
  useHotkey('r', () => decide('rejected'));
  useHotkey(['j', 'arrowdown'], () => setCurrent((c) => Math.min(fields.length - 1, c + 1)));
  useHotkey(['k', 'arrowup'], () => setCurrent((c) => Math.max(0, c - 1)));
  useHotkey('n', nextDoc);

  return (
    <Page width="full">
      <div className="mx-auto max-w-[1400px]">
        <PageHeader
          title={t('title')}
          subtitle={t('subtitle')}
          actions={
            <span className="hidden items-center gap-3 text-callout text-text-2 md:flex">
              <span className="inline-flex items-center gap-1">
                <Kbd combo="a" /> {t('keys.accept')}
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd combo="r" /> {t('keys.reject')}
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd combo="j" />
                <Kbd combo="k" /> {t('keys.move')}
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd combo="n" /> {t('keys.next')}
              </span>
            </span>
          }
        />
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[240px_minmax(0,1fr)_380px]">
          <nav aria-label={t('queue')} className="flex flex-col gap-2">
            <div className="flex items-center gap-2 px-1">
              <h2 className="text-headline">{t('queue')}</h2>
              <CountBadge count={6} tone="accent" />
            </div>
            <ul className="flex gap-2 overflow-x-auto lg:flex-col">
              {queue.map((q, i) => (
                <li key={q.id} className="shrink-0">
                  <button
                    type="button"
                    aria-current={i === active ? 'true' : undefined}
                    onClick={() => {
                      setActive(i);
                      setDecisions(fields.map(() => null));
                      setCurrent(0);
                    }}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-card px-3 py-2.5 text-left transition-colors',
                      i === active ? 'bg-surface shadow-card ring-1 ring-border' : 'hover:bg-hover',
                    )}
                  >
                    <Avatar name={q.name} size="sm" decorative />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-callout font-semibold">{q.name}</span>
                      <span className="block truncate text-caption font-normal text-text-2">
                        {t(`docs.${q.doc}`)} · {t('left', { count: q.docsLeft })}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <DocumentViewer
            alt={t('docAlt', { name: person.name })}
            className="h-[min(70dvh,620px)] min-w-0"
            highlight={regions[fields[current]?.key ?? 'name'] ?? null}
          >
            <div ref={docRef}>
              <SampleId name={person.name} />
            </div>
          </DocumentViewer>
          <Card padding="none" className="flex flex-col">
            <div className="border-b border-border p-4">
              <p className="text-headline">{t('entered')}</p>
              <p className="text-callout text-text-2">
                {t('progress', { done: decided, total: fields.length })}
              </p>
              <ProgressBar
                value={decided / fields.length}
                label={t('progressLabel')}
                className="mt-2"
                tone={decisions.includes('rejected') ? 'warning' : 'positive'}
              />
            </div>
            <ul aria-label={t('fields')} className="flex flex-col p-2">
              {fields.map((f, i) => {
                const d = decisions[i];
                return (
                  <li
                    key={f.key}
                    data-field={f.key}
                    aria-current={i === current ? 'true' : undefined}
                    onClick={() => setCurrent(i)}
                    className={cn(
                      'relative flex cursor-pointer flex-col gap-2 rounded-card p-3 transition-colors',
                      i === current ? 'bg-accent-soft' : 'hover:bg-hover',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setCurrent(i)}
                        className="min-w-0 rounded-control text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <span
                          className={cn(
                            'block text-caption font-normal',
                            i === current ? 'text-text' : 'text-text-2',
                          )}
                        >
                          {t(`f.${f.key}`)}
                        </span>
                        <span className="num block truncate text-body font-medium">
                          {f.entered}
                        </span>
                      </button>
                      {d && (
                        <m.span
                          initial={{ scale: 0.6, opacity: 0 }}
                          animate={{ scale: 1, opacity: 1 }}
                          transition={snappy}
                        >
                          <Badge tone={d === 'accepted' ? 'positive' : 'negative'}>
                            {t(`d.${d}`)}
                          </Badge>
                        </m.span>
                      )}
                    </div>
                    {i === current && (
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          leading={<Check />}
                          onClick={(e) => {
                            e.stopPropagation();
                            decide('accepted');
                          }}
                          aria-keyshortcuts="a"
                        >
                          {t('accept')}
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          leading={<X />}
                          onClick={(e) => {
                            e.stopPropagation();
                            decide('rejected');
                          }}
                          aria-keyshortcuts="r"
                        >
                          {t('reject')}
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="mt-auto border-t border-border p-4">
              <Button
                variant="primary"
                className="w-full"
                disabled={decided < fields.length}
                onClick={nextDoc}
                aria-keyshortcuts="n"
              >
                {t('nextDoc')}
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </Page>
  );
}
