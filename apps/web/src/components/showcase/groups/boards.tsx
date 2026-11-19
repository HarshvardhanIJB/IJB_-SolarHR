'use client';

import {
  ApprovalTrail,
  Calendar,
  Kanban,
  OrgCluster,
  OrgSeat,
  Timeline,
  toast,
  type KanbanColumnDef,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { CandidateCard } from '../candidate-card';
import { candidates, stages, type Candidate, type Stage } from '../data/hiring';
import { TODAY } from '../data/org';
import { Specimen, SpecimenGrid } from '../specimen';

export function BoardsGroup() {
  const t = useTranslations('showcase.g.boards');
  const tp = useTranslations('showcase.pipeline');
  const subset = candidates.filter((c) => c.stage !== 'hired').slice(0, 7);
  const [board, setBoard] = useState<Record<string, Candidate[]>>(() =>
    Object.fromEntries(
      stages.slice(0, 3).map((s) => [s.id, subset.filter((c) => c.stage === s.id)]),
    ),
  );
  const columns: KanbanColumnDef[] = stages.slice(0, 3).map((s) => ({
    id: s.id,
    title: tp(`stages.${s.id}`),
    tint: s.tint,
    emptyHint: tp('emptyColumn'),
  }));
  return (
    <SpecimenGrid>
      <Specimen
        title={t('kanban.title')}
        description={t('kanban.description')}
        notes={t('kanban.notes')}
        wide
      >
        <Kanban
          label={t('kanban.label')}
          columns={columns}
          items={board}
          getId={(c) => c.id}
          getLabel={(c) => c.name}
          renderCard={(c, s) => <CandidateCard c={c} overlay={s.overlay} />}
          onMove={(m, next) => {
            setBoard(next);
            toast({ title: tp('moved', { stage: tp(`stages.${m.to as Stage}`) }) });
          }}
          onQuickAdd={() => toast({ title: t('kanban.add') })}
        />
      </Specimen>
      <Specimen title={t('seat.title')} description={t('seat.description')} wide>
        <OrgCluster name={t('seat.dept')} tint={4} meta={t('seat.meta')}>
          <div className="flex flex-wrap gap-3">
            <OrgSeat
              title="Head of Projects"
              grade="L9"
              person={{ name: 'Rajat Verma' }}
              vacantLabel={t('seat.vacant')}
              hireLabel={t('seat.hire')}
              onOpen={() => {}}
            />
            <OrgSeat
              title="Project Manager"
              grade="L7"
              vacantLabel={t('seat.vacant')}
              hireLabel={t('seat.hire')}
              onHire={() => toast({ title: t('seat.hiring') })}
            />
            <OrgSeat
              title="Project Manager"
              grade="L7"
              person={{ name: 'Priya Subramanian' }}
              vacantLabel={t('seat.vacant')}
              hireLabel={t('seat.hire')}
              selected
              onOpen={() => {}}
            />
          </div>
        </OrgCluster>
        <div className="mt-4 flex items-center gap-3 text-callout text-text-2">
          <OrgSeat
            condensed
            title="Site Engineer"
            grade="L4"
            person={{ name: 'Manav Gill' }}
            vacantLabel={t('seat.vacant')}
            hireLabel={t('seat.hire')}
          />
          <OrgSeat
            condensed
            title="Site Engineer"
            grade="L4"
            vacantLabel={t('seat.vacant')}
            hireLabel={t('seat.hire')}
          />
          {t('seat.condensed')}
        </div>
      </Specimen>
      <Specimen title={t('timeline.title')} description={t('timeline.description')}>
        <Timeline
          items={[
            {
              id: '1',
              actor: 'Kabir Malhotra',
              title: t('timeline.e1'),
              time: t('timeline.t1'),
              body: t('timeline.b1'),
            },
            {
              id: '2',
              actor: 'Priya Subramanian',
              title: t('timeline.e2'),
              time: t('timeline.t2'),
            },
            { id: '3', title: t('timeline.e3'), time: t('timeline.t3'), tone: 'accent' },
          ]}
        />
      </Specimen>
      <Specimen title={t('approval.title')} description={t('approval.description')}>
        <ApprovalTrail
          label={t('approval.label')}
          steps={[
            {
              id: '1',
              approver: 'Rajat Verma',
              role: t('approval.r1'),
              state: 'approved',
              stateLabel: t('approval.approved'),
              time: t('approval.t1'),
            },
            {
              id: '2',
              approver: 'Rohan Kulkarni',
              role: t('approval.r2'),
              state: 'approved',
              stateLabel: t('approval.approved'),
              time: t('approval.t2'),
              comment: t('approval.c2'),
            },
            {
              id: '3',
              approver: 'Aarav Mehta',
              role: t('approval.r3'),
              state: 'pending',
              stateLabel: t('approval.pending'),
            },
            {
              id: '4',
              approver: 'Ishita Rao',
              role: t('approval.r4'),
              state: 'waiting',
              stateLabel: t('approval.waiting'),
            },
          ]}
        />
      </Specimen>
      <Specimen title={t('calendar.title')} description={t('calendar.description')} wide>
        <Calendar
          view="month"
          date={TODAY}
          today={TODAY}
          label={t('calendar.label')}
          holidays={{ '2026-11-24': t('calendar.holiday') }}
          events={[
            {
              id: 'l1',
              title: 'Kavya Iyer · ' + t('calendar.leave'),
              start: '2026-11-09',
              end: '2026-11-11',
              tint: 2,
            },
            {
              id: 'l2',
              title: 'Manav Gill · ' + t('calendar.leave'),
              start: '2026-11-19',
              end: '2026-11-20',
              tint: 4,
              tentative: true,
            },
            {
              id: 'i1',
              title: t('calendar.interview'),
              start: '2026-11-19',
              end: '2026-11-19',
              tint: 7,
            },
          ]}
          onCreate={(s) => toast({ title: t('calendar.created', { from: s.from, to: s.to }) })}
        />
      </Specimen>
    </SpecimenGrid>
  );
}
