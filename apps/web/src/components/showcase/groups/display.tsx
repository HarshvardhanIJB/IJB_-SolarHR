'use client';

import {
  Avatar,
  AvatarStack,
  Badge,
  Card,
  CardHeader,
  Chip,
  CountBadge,
  DescriptionList,
  GradePill,
  Money,
  Sparkline,
  StatTile,
  Tag,
  formatCount,
  formatMoney,
} from '@solarhr/ui';
import { MapPin } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { foundationText as f } from '../data/foundation';
import { people } from '../data/org';
import { Row, Specimen, SpecimenGrid } from '../specimen';

export function DisplayGroup() {
  const t = useTranslations('showcase.g.display');
  const [chips, setChips] = useState<Record<string, boolean>>({
    pune: true,
    site: false,
    probation: false,
  });
  const [counted, setCounted] = useState<Record<string, boolean>>({ pune: true, site: false });
  const [applied, setApplied] = useState(['L6', 'L7']);
  return (
    <SpecimenGrid>
      <Specimen title={t('avatar.title')} description={t('avatar.description')}>
        <Row label={t('sizes')}>
          {(['xs', 'sm', 'md', 'lg', 'xl'] as const).map((s, i) => (
            <Avatar key={s} name={people[i]?.name ?? ''} size={s} />
          ))}
        </Row>
        <Row label={t('avatar.presence')}>
          <Avatar name={people[5]?.name ?? ''} status="in" size="lg" />
          <Avatar name={people[6]?.name ?? ''} status="away" size="lg" />
          <Avatar name={people[7]?.name ?? ''} status="off" size="lg" />
        </Row>
        <Row label={t('avatar.stack')}>
          <AvatarStack
            people={people.slice(8, 15)}
            label={t('avatar.stackLabel', { count: 7 })}
            size="md"
          />
        </Row>
      </Specimen>
      <Specimen
        title={t('badge.title')}
        description={t('badge.description')}
        notes={t('badge.notes')}
      >
        <Row label={t('badge.status')}>
          <Badge tone="positive">{t('badge.approved')}</Badge>
          <Badge tone="warning">{t('badge.pending')}</Badge>
          <Badge tone="negative">{t('badge.rejected')}</Badge>
          <Badge tone="accent">{t('badge.inReview')}</Badge>
          <Badge tone="neutral">{t('badge.draft')}</Badge>
        </Row>
        <Row label={f.badge.quiet}>
          {(['positive', 'neutral', 'accent', 'warning', 'negative'] as const).map((tone) => (
            <Badge key={tone} tone={tone} emphasis="quiet">
              {f.badge.tones[tone]}
            </Badge>
          ))}
        </Row>
        <Row label={f.badge.wash}>
          {(['positive', 'neutral', 'accent', 'warning', 'negative'] as const).map((tone) => (
            <Badge key={tone} tone={tone} emphasis="wash">
              {f.badge.tones[tone]}
            </Badge>
          ))}
        </Row>
        <Row label={t('badge.counts')}>
          <CountBadge count={3} />
          <CountBadge count={12} tone="accent" />
          <CountBadge count={140} tone="negative" />
        </Row>
        <Row label={t('badge.grades')}>
          {['C-Suite', 'L9', 'L7', 'L4', 'L1'].map((g) => (
            <GradePill key={g} grade={g} />
          ))}
        </Row>
      </Specimen>
      <Specimen title={f.money.title} description={f.money.description}>
        <div className="flex max-w-[240px] flex-col gap-1 text-body">
          <Money value={9_10_372_00n} />
          <Money value={9_56_111_82n} />
          <Money value={-12_500_50n} />
        </div>
        <p className="mt-3 text-callout text-text-2">
          {f.money.inline} <Money value={1_24_500_00n} paise="never" inline />
        </p>
      </Specimen>
      <Specimen title={t('chip.title')} description={t('chip.description')}>
        <Row label={t('chip.toggle')}>
          {(['pune', 'site', 'probation'] as const).map((k) => (
            <Chip
              key={k}
              selected={!!chips[k]}
              onSelectedChange={(v) => setChips((c) => ({ ...c, [k]: v }))}
            >
              {t(`chip.${k}`)}
            </Chip>
          ))}
        </Row>
        <Row label={t('chip.counted')}>
          {(['pune', 'site'] as const).map((k, i) => (
            <Chip
              key={k}
              count={i === 0 ? 18 : 6}
              selected={!!counted[k]}
              onSelectedChange={(v) => setCounted((c) => ({ ...c, [k]: v }))}
              data-testid={`chip-count-${k}`}
            >
              {t(`chip.${k}`)}
            </Chip>
          ))}
        </Row>
        <Row label={t('chip.applied')}>
          {applied.map((g) => (
            <Chip key={g} selected onRemove={() => setApplied((a) => a.filter((x) => x !== g))}>
              {t('chip.grade', { grade: g })}
            </Chip>
          ))}
          {applied.length === 0 && (
            <span className="text-callout text-text-2">{t('chip.none')}</span>
          )}
        </Row>
        <Row label={t('tag.title')}>
          <Tag tint={3}>{t('tag.engineering')}</Tag>
          <Tag tint={4}>{t('tag.projects')}</Tag>
          <Tag tint={5}>{t('tag.referral')}</Tag>
          <Tag>{t('tag.plain')}</Tag>
        </Row>
      </Specimen>
      <Specimen title={t('card.title')} description={t('card.description')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Card>
            <CardHeader
              title={people[3]?.name}
              subtitle={people[3]?.position.title}
              action={<GradePill grade={people[3]?.position.grade ?? ''} />}
            />
            <DescriptionList
              items={[
                {
                  label: t('card.location'),
                  value: (
                    <span className="inline-flex items-center gap-1">
                      <MapPin aria-hidden="true" className="size-3.5 text-text-2" />
                      {people[3]?.location}
                    </span>
                  ),
                },
                {
                  label: t('card.joined'),
                  value: <span className="num">{people[3]?.joined}</span>,
                },
              ]}
            />
          </Card>
          <Card interactive tabIndex={0} role="button">
            <p className="text-headline">{t('card.interactive')}</p>
            <p className="mt-1 text-callout text-text-2">{t('card.interactiveHint')}</p>
          </Card>
        </div>
      </Specimen>
      <Specimen title={t('stat.title')} description={t('stat.description')} wide>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            label={t('stat.headcount')}
            value={37}
            delta={0.028}
            deltaLabel={t('stat.vsLast')}
            onOpen={() => {}}
            visual={<Sparkline values={[33, 33, 34, 35, 35, 36, 37]} />}
          />
          <StatTile
            label={t('stat.openRoles')}
            value={14}
            hint={t('stat.openHint')}
            onOpen={() => {}}
          />
          <StatTile
            label={t('stat.payroll')}
            value={46_82_350_00n}
            format={(n) => formatMoney(BigInt(Math.round(Number(n))), { compact: true })}
            delta={0.031}
            deltaLabel={t('stat.vsLast')}
            invertDelta
          />
          <StatTile
            label={t('stat.attrition')}
            value={4}
            format={(n) => `${formatCount(Number(n))}%`}
            delta={-0.012}
            deltaLabel={t('stat.trailing')}
            invertDelta
            visual={<Sparkline values={[7, 6, 6, 5, 5, 4, 4]} tone="positive" />}
          />
        </div>
      </Specimen>
    </SpecimenGrid>
  );
}
