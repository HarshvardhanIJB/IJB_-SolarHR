'use client';

import {
  Button,
  Card,
  Page,
  PageHeader,
  SegmentedControl,
  springs,
  useTheme,
  type SpringName,
  m,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Row, Specimen, SpecimenGrid } from './specimen';

const colorTokens = [
  'bg',
  'surface',
  'surface-2',
  'border',
  'text',
  'text-2',
  'text-3',
  'accent',
  'positive',
  'warning',
  'negative',
] as const;
const swatchClass: Record<(typeof colorTokens)[number], string> = {
  bg: 'bg-bg',
  surface: 'bg-surface',
  'surface-2': 'bg-surface-2',
  border: 'bg-border',
  text: 'bg-text',
  'text-2': 'bg-text-2',
  'text-3': 'bg-text-3',
  accent: 'bg-accent',
  positive: 'bg-positive',
  warning: 'bg-warning',
  negative: 'bg-negative',
};
const typeStyles = [
  'display',
  'title-1',
  'title-2',
  'headline',
  'body',
  'callout',
  'caption',
] as const;
const typeClass: Record<(typeof typeStyles)[number], string> = {
  display: 'text-display',
  'title-1': 'text-title-1',
  'title-2': 'text-title-2',
  headline: 'text-headline',
  body: 'text-body',
  callout: 'text-callout',
  caption: 'text-caption',
};

function useTokenValue(name: string, dep: string) {
  const [v, setV] = useState('');
  useEffect(() => {
    setV(getComputedStyle(document.documentElement).getPropertyValue(`--sh-${name}`).trim());
  }, [name, dep]);
  return v;
}

function Swatch({ token, theme }: { token: (typeof colorTokens)[number]; theme: string }) {
  const value = useTokenValue(token, theme);
  return (
    <div className="flex items-center gap-3">
      <span
        className={`size-10 shrink-0 rounded-control border border-border ${swatchClass[token]}`}
      />
      <span className="min-w-0">
        <span className="block font-mono text-callout">{token}</span>
        <span className="num block truncate font-mono text-caption text-text-2">{value}</span>
      </span>
    </div>
  );
}

function SpringDemo({ name }: { name: SpringName }) {
  const [on, setOn] = useState(false);
  return (
    <button
      type="button"
      onClick={() => setOn((v) => !v)}
      className="flex w-full flex-col gap-2 rounded-card bg-surface-2 p-3 text-left"
    >
      <span className="font-mono text-callout">{name}</span>
      <span className="relative h-8 w-full">
        <m.span
          className="absolute left-0 top-0 size-8 rounded-full bg-accent-fill"
          animate={{ x: on ? 'calc(100% * 6)' : 0 }}
          transition={springs[name]}
        />
      </span>
      <span className="num text-caption text-text-2">
        {springs[name].stiffness} / {springs[name].damping}
      </span>
    </button>
  );
}

export function Foundations() {
  const t = useTranslations('showcase.foundations');
  const theme = useTheme();
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <SegmentedControl
            aria-label={t('theme')}
            value={theme.preference}
            onValueChange={theme.setPreference}
            options={[
              { value: 'light', label: t('light') },
              { value: 'dark', label: t('dark') },
              { value: 'system', label: t('system') },
            ]}
          />
        }
      />
      <SpecimenGrid>
        <Specimen title={t('colour.title')} description={t('colour.description')} wide>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {colorTokens.map((c) => (
              <Swatch key={c} token={c} theme={theme.resolved} />
            ))}
            <div className="flex items-center gap-3">
              <span className="bg-solar size-10 shrink-0 rounded-control" />
              <span>
                <span className="block font-mono text-callout">solar</span>
                <span className="block text-caption text-text-2">{t('colour.solar')}</span>
              </span>
            </div>
          </div>
        </Specimen>
        <Specimen title={t('type.title')} description={t('type.description')} wide>
          <div className="flex flex-col gap-4">
            {typeStyles.map((s) => (
              <div key={s} className="grid items-baseline gap-2 sm:grid-cols-[120px_1fr]">
                <span className="font-mono text-caption text-text-2">{s}</span>
                <span className={typeClass[s]}>{t('type.sample')}</span>
              </div>
            ))}
            <div className="grid items-baseline gap-2 sm:grid-cols-[120px_1fr]">
              <span className="font-mono text-caption text-text-2">num</span>
              <span className="num text-title-2">₹12,34,567 · 1,11,111 · 19 Nov 2026</span>
            </div>
          </div>
        </Specimen>
        <Specimen title={t('depth.title')} description={t('depth.description')}>
          <div className="grid grid-cols-3 gap-4 py-2">
            {(
              [
                ['shadow-card', 'level1'],
                ['shadow-popover', 'level2'],
                ['shadow-modal', 'level3'],
              ] as const
            ).map(([s, lvl]) => (
              <div
                key={s}
                className={`grid h-24 place-items-center rounded-card border border-border bg-surface text-caption text-text-2 ${s}`}
              >
                {t(`depth.${lvl}`)}
              </div>
            ))}
          </div>
        </Specimen>
        <Specimen title={t('material.title')} description={t('material.description')}>
          <div className="relative h-40 overflow-hidden rounded-card">
            <div className="absolute inset-0 grid grid-cols-4 gap-2 p-2">
              {[
                'bg-tint-1',
                'bg-tint-2',
                'bg-tint-3',
                'bg-tint-4',
                'bg-tint-5',
                'bg-tint-6',
                'bg-tint-7',
                'bg-tint-8',
              ].map((c) => (
                <div key={c} className={`rounded-control ${c}`} />
              ))}
            </div>
            <div className="material absolute inset-x-6 top-1/2 flex h-16 -translate-y-1/2 items-center rounded-sheet border border-border px-4 text-headline shadow-popover">
              {t('material.sample')}
            </div>
          </div>
        </Specimen>
        <Specimen title={t('shape.title')} description={t('shape.description')}>
          <Row label={t('shape.radii')}>
            {(
              [
                'rounded-control',
                'rounded-card',
                'rounded-sheet',
                'rounded-hero',
                'rounded-full',
              ] as const
            ).map((r) => (
              <span
                key={r}
                className={`grid size-16 place-items-center border border-border-strong bg-surface-2 font-mono text-caption text-text-2 ${r}`}
              >
                {r.replace('rounded-', '')}
              </span>
            ))}
          </Row>
          <Row label={t('shape.spacing')}>
            {[1, 2, 3, 4, 6, 8, 12, 16].map((s) => (
              <span key={s} className="flex flex-col items-center gap-1">
                <span className="block bg-accent-soft" style={{ width: s * 4, height: s * 4 }} />
                <span className="num text-caption text-text-2">{s * 4}</span>
              </span>
            ))}
          </Row>
        </Specimen>
        <Specimen title={t('motion.title')} description={t('motion.description')}>
          <div className="grid gap-3 sm:grid-cols-3">
            {(Object.keys(springs) as SpringName[]).map((s) => (
              <SpringDemo key={s} name={s} />
            ))}
          </div>
          <p className="mt-3 text-callout text-text-2">{t('motion.reduced')}</p>
        </Specimen>
        <Specimen title={t('density.title')} description={t('density.description')}>
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              aria-label={t('density.title')}
              value={theme.density}
              onValueChange={theme.setDensity}
              options={[
                { value: 'comfortable', label: t('density.comfortable') },
                { value: 'compact', label: t('density.compact') },
              ]}
            />
            <Button
              variant="ghost"
              onClick={() => theme.setPreference(theme.resolved === 'dark' ? 'light' : 'dark')}
            >
              {t('toggleTheme')}
            </Button>
          </div>
        </Specimen>
        <Card className="lg:col-span-2" padding="lg">
          <p className="text-headline">{t('rules.title')}</p>
          <ul className="mt-2 grid gap-1 text-body text-text-2 sm:grid-cols-2">
            {(['r1', 'r2', 'r3', 'r4', 'r5', 'r6'] as const).map((r) => (
              <li key={r}>— {t(`rules.${r}`)}</li>
            ))}
          </ul>
        </Card>
      </SpecimenGrid>
    </Page>
  );
}
