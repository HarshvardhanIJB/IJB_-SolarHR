'use client';

import { BoardPage, Button, Chip, Kanban, toast } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { CandidateCard } from '../candidate-card';
import { candidates, stages, type Candidate, type Stage } from '../data/hiring';

export function BoardPattern() {
  const t = useTranslations('showcase.pat.board');
  const tp = useTranslations('showcase.pipeline');
  const [items, setItems] = useState<Record<string, Candidate[]>>(() =>
    Object.fromEntries(stages.map((s) => [s.id, candidates.filter((c) => c.stage === s.id)])),
  );
  return (
    <BoardPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        actions: (
          <Button variant="primary" leading={<Plus />}>
            {t('add')}
          </Button>
        ),
      }}
      toolbar={
        <>
          <Chip selected>{t('mine')}</Chip>
          <Chip>{t('referrals')}</Chip>
        </>
      }
    >
      <Kanban
        label={t('title')}
        columns={stages.map((s) => ({
          id: s.id,
          title: tp(`stages.${s.id}`),
          tint: s.tint,
          emptyHint: tp('emptyColumn'),
        }))}
        items={items}
        getId={(c) => c.id}
        getLabel={(c) => c.name}
        renderCard={(c, s) => <CandidateCard c={c} overlay={s.overlay} />}
        onMove={(m, next) => {
          setItems(next);
          toast({ title: tp('moved', { stage: tp(`stages.${m.to as Stage}`) }) });
        }}
        onQuickAdd={() => toast({ title: t('quickAdd') })}
      />
    </BoardPage>
  );
}
