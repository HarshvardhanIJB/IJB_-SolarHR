'use client';

import {
  ActivityDots,
  Button,
  IconButton,
  Kbd,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
  SegmentedControl,
  toast,
} from '@solarhr/ui';
import {
  Archive,
  ArrowRight,
  Copy,
  Download,
  Filter,
  LayoutGrid,
  List,
  MoreHorizontal,
  Pencil,
  Plus,
  Send,
  Trash2,
  Calendar as CalIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Row, Specimen, SpecimenGrid } from '../specimen';

export function ActionsGroup() {
  const t = useTranslations('showcase.g.actions');
  const [view, setView] = useState<'list' | 'board' | 'calendar'>('list');
  const [period, setPeriod] = useState<'week' | 'month' | 'quarter'>('month');
  const [loading, setLoading] = useState(false);
  const [cols, setCols] = useState({ grade: true, location: false });
  return (
    <SpecimenGrid>
      <Specimen
        title={t('button.title')}
        description={t('button.description')}
        notes={t('button.notes')}
        wide
      >
        <Row label={t('variants')}>
          <Button variant="primary">{t('saveOffer')}</Button>
          <Button variant="secondary">{t('preview')}</Button>
          <Button variant="ghost">{t('cancel')}</Button>
          <Button variant="destructive" leading={<Trash2 />}>
            {t('withdraw')}
          </Button>
          <Button variant="link">{t('viewPolicy')}</Button>
        </Row>
        <Row label={t('sizes')}>
          <Button size="sm" leading={<Plus />}>
            {t('add')}
          </Button>
          <Button size="md" leading={<Plus />}>
            {t('add')}
          </Button>
          <Button size="lg" variant="primary" trailing={<ArrowRight />}>
            {t('continue')}
          </Button>
        </Row>
        <Row label={t('states')}>
          <Button disabled>{t('disabled')}</Button>
          <Button
            variant="primary"
            loading={loading}
            leading={<Send />}
            onClick={() => {
              setLoading(true);
              setTimeout(() => {
                setLoading(false);
                toast({ title: t('sentToast') });
              }, 1200);
            }}
          >
            {t('sendOffer')}
          </Button>
          <span className="inline-flex items-center gap-2 text-callout text-text-2">
            <ActivityDots /> {t('inline')}
          </span>
        </Row>
      </Specimen>
      <Specimen title={t('icon.title')} description={t('icon.description')}>
        <Row>
          <IconButton label={t('edit')} icon={<Pencil />} shortcut="e" />
          <IconButton label={t('duplicate')} icon={<Copy />} />
          <IconButton label={t('download')} icon={<Download />} variant="secondary" />
          <IconButton label={t('filter')} icon={<Filter />} size="sm" />
          <IconButton label={t('archive')} icon={<Archive />} disabled />
        </Row>
      </Specimen>
      <Specimen title={t('segmented.title')} description={t('segmented.description')}>
        <Row>
          <SegmentedControl
            aria-label={t('segmented.view')}
            value={view}
            onValueChange={setView}
            options={[
              { value: 'list', label: t('segmented.list'), icon: <List aria-hidden="true" /> },
              {
                value: 'board',
                label: t('segmented.board'),
                icon: <LayoutGrid aria-hidden="true" />,
              },
              {
                value: 'calendar',
                label: t('segmented.calendar'),
                icon: <CalIcon aria-hidden="true" />,
              },
            ]}
          />
        </Row>
        <Row>
          <SegmentedControl
            aria-label={t('segmented.period')}
            size="sm"
            value={period}
            onValueChange={setPeriod}
            options={[
              { value: 'week', label: t('segmented.week') },
              { value: 'month', label: t('segmented.month') },
              { value: 'quarter', label: t('segmented.quarter') },
            ]}
          />
        </Row>
      </Specimen>
      <Specimen title={t('menu.title')} description={t('menu.description')} notes={t('menu.notes')}>
        <Row>
          <Menu>
            <MenuTrigger asChild>
              <Button trailing={<MoreHorizontal />}>{t('menu.open')}</Button>
            </MenuTrigger>
            <MenuContent align="start">
              <MenuLabel>{t('menu.candidate')}</MenuLabel>
              <MenuItem icon={<Pencil />} shortcut="e">
                {t('edit')}
              </MenuItem>
              <MenuItem icon={<Copy />} shortcut="mod+d">
                {t('duplicate')}
              </MenuItem>
              <MenuSub>
                <MenuSubTrigger>{t('menu.moveTo')}</MenuSubTrigger>
                <MenuSubContent>
                  <MenuItem>{t('menu.screening')}</MenuItem>
                  <MenuItem>{t('menu.interview')}</MenuItem>
                  <MenuItem>{t('menu.offer')}</MenuItem>
                </MenuSubContent>
              </MenuSub>
              <MenuSeparator />
              <MenuLabel>{t('menu.columns')}</MenuLabel>
              <MenuCheckboxItem
                checked={cols.grade}
                onCheckedChange={(v) => setCols((c) => ({ ...c, grade: !!v }))}
                onSelect={(e) => e.preventDefault()}
              >
                {t('menu.grade')}
              </MenuCheckboxItem>
              <MenuCheckboxItem
                checked={cols.location}
                onCheckedChange={(v) => setCols((c) => ({ ...c, location: !!v }))}
                onSelect={(e) => e.preventDefault()}
              >
                {t('menu.location')}
              </MenuCheckboxItem>
              <MenuSeparator />
              <MenuItem icon={<Trash2 />} destructive>
                {t('withdraw')}
              </MenuItem>
            </MenuContent>
          </Menu>
          <span className="text-callout text-text-2">
            {t('menu.hint')} <Kbd combo="mod+d" />
          </span>
        </Row>
      </Specimen>
    </SpecimenGrid>
  );
}
