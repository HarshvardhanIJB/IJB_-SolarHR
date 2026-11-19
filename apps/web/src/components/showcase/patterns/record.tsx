'use client';

import {
  ApprovalTrail,
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  DescriptionList,
  GradePill,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  RecordPage,
  SharedElement,
  TabPanel,
  Tag,
  Timeline,
  formatMoney,
  sharedName,
} from '@solarhr/ui';
import { FileText, Mail, MoreHorizontal, Pencil } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { departmentOf, people } from '../data/org';

export function RecordPattern() {
  const t = useTranslations('showcase.pat.record');
  const params = useSearchParams();
  const p =
    people.find((x) => x.id === params.get('id')) ??
    people.find((x) => x.name === 'Priya Subramanian') ??
    people[0]!;
  const d = departmentOf(p.position.departmentId);
  return (
    <RecordPage
      header={{
        title: p.name,
        back: { href: '/showcase/patterns/collection', label: t('back') },
        leading: (
          <SharedElement name={sharedName('person', p.id)}>
            <span className="inline-flex">
              <Avatar name={p.name} size="xl" status="in" />
            </span>
          </SharedElement>
        ),
        subtitle: `${p.position.title} · ${d.name}`,
        meta: (
          <>
            <GradePill grade={p.position.grade} />
            <Badge tone={p.status === 'probation' ? 'accent' : 'positive'}>
              {t(`status.${p.status}`)}
            </Badge>
            <Tag tint={d.tint}>{p.location}</Tag>
          </>
        ),
        actions: (
          <>
            <Button leading={<Mail />}>{t('email')}</Button>
            <Button variant="primary" leading={<Pencil />}>
              {t('edit')}
            </Button>
            <Menu>
              <MenuTrigger asChild>
                <Button aria-label={t('more')} className="w-9 px-0">
                  <MoreHorizontal aria-hidden="true" />
                </Button>
              </MenuTrigger>
              <MenuContent>
                <MenuItem icon={<FileText />}>{t('letters')}</MenuItem>
                <MenuItem destructive>{t('offboard')}</MenuItem>
              </MenuContent>
            </Menu>
          </>
        ),
      }}
      tabs={[
        { value: 'overview', label: t('tabs.overview') },
        { value: 'job', label: t('tabs.job') },
        { value: 'pay', label: t('tabs.pay') },
        { value: 'documents', label: t('tabs.documents'), count: 9 },
      ]}
      aside={
        <>
          <Card>
            <CardHeader title={t('activity')} />
            <Timeline
              items={[
                {
                  id: '1',
                  actor: 'Ishita Rao',
                  title: t('tl.e1'),
                  time: t('tl.t1'),
                  tone: 'accent',
                },
                { id: '2', actor: 'Rajat Verma', title: t('tl.e2'), time: t('tl.t2') },
                { id: '3', title: t('tl.e3'), time: p.joined, tone: 'positive' },
              ]}
            />
          </Card>
          <Card>
            <CardHeader title={t('approvals')} />
            <ApprovalTrail
              label={t('approvals')}
              steps={[
                {
                  id: 'a',
                  approver: 'Rajat Verma',
                  role: t('ap.manager'),
                  state: 'approved',
                  stateLabel: t('ap.approved'),
                  time: t('ap.t'),
                },
                {
                  id: 'b',
                  approver: 'Ishita Rao',
                  role: t('ap.hr'),
                  state: 'pending',
                  stateLabel: t('ap.pending'),
                },
              ]}
            />
          </Card>
        </>
      }
    >
      <TabPanel value="overview">
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title={t('about')} />
            <DescriptionList
              columns={2}
              items={[
                { label: t('f.email'), value: p.email },
                { label: t('f.phone'), value: <span className="num">{p.phone}</span> },
                { label: t('f.manager'), value: 'Rajat Verma' },
                { label: t('f.joined'), value: <span className="num">{p.joined}</span> },
                { label: t('f.location'), value: p.location },
                { label: t('f.code'), value: <span className="num">SR-0142</span> },
              ]}
            />
          </Card>
          <Card>
            <CardHeader title={t('pay')} subtitle={t('paySub')} />
            <DescriptionList
              columns={2}
              items={[
                {
                  label: t('f.ctc'),
                  value: <span className="num">{formatMoney(24_00_000_00n)}</span>,
                },
                { label: t('f.bank'), value: <span className="num">XXXX XXXX 4417</span> },
              ]}
            />
          </Card>
        </div>
      </TabPanel>
      {(['job', 'pay', 'documents'] as const).map((v) => (
        <TabPanel key={v} value={v}>
          <Card>
            <p className="text-body text-text-2">{t('placeholder', { tab: t(`tabs.${v}`) })}</p>
          </Card>
        </TabPanel>
      ))}
    </RecordPage>
  );
}
