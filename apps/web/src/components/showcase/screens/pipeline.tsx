'use client';

import {
  Avatar,
  BoardPage,
  Button,
  Chip,
  Dialog,
  DialogContent,
  Kanban,
  SegmentedControl,
  SharedElement,
  sharedName,
  toast,
} from '@solarhr/ui';
import { ArrowRight, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { CandidateCard } from '../candidate-card';
import { candidates, stages, type Candidate, type Stage } from '../data/hiring';

export function PipelineScreen() {
  const t = useTranslations('screens.pipeline');
  const tp = useTranslations('showcase.pipeline');
  const router = useRouter();
  const [items, setItems] = useState<Record<string, Candidate[]>>(() =>
    Object.fromEntries(stages.map((s) => [s.id, candidates.filter((c) => c.stage === s.id)])),
  );
  const [offerFor, setOfferFor] = useState<Candidate | null>(null);
  const [sort, setSort] = useState<'match' | 'recent'>('match');
  const sorted = Object.fromEntries(
    Object.entries(items).map(([k, v]) => [
      k,
      sort === 'match' ? [...v].sort((a, b) => b.match - a.match) : v,
    ]),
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
          <Chip selected>{t('opening')}</Chip>
          <Chip>{t('referrals')}</Chip>
          <div className="ml-auto">
            <SegmentedControl
              aria-label={t('sort')}
              size="sm"
              value={sort}
              onValueChange={setSort}
              options={[
                { value: 'match', label: t('byMatch') },
                { value: 'recent', label: t('byRecent') },
              ]}
            />
          </div>
        </>
      }
    >
      <Kanban
        label={t('title')}
        columns={stages.map((s) => ({
          id: s.id,
          title: tp(`stages.${s.id}`),
          tint: s.tint,
          emptyHint: s.id === 'offer' ? t('offerHint') : tp('emptyColumn'),
        }))}
        items={sorted}
        getId={(c) => c.id}
        getLabel={(c) => c.name}
        renderCard={(c, s) =>
          s.overlay ? (
            <CandidateCard c={c} overlay />
          ) : (
            <SharedElement name={sharedName('candidate', c.id)}>
              <div>
                <CandidateCard c={c} />
              </div>
            </SharedElement>
          )
        }
        onOpen={(c) => router.push(`/showcase/screens/candidate?id=${c.id}`)}
        onMove={(m, next) => {
          setItems(next);
          const moved = Object.values(next)
            .flat()
            .find((c) => c.id === m.itemId);
          if (m.to === 'offer' && moved) setOfferFor(moved);
          else
            toast({
              title: tp('moved', { stage: tp(`stages.${m.to as Stage}`) }),
              action: { label: t('undo'), onClick: () => setItems(items) },
            });
        }}
        onQuickAdd={() => toast({ title: t('quickAdd') })}
      />
      <Dialog open={!!offerFor} onOpenChange={(o) => !o && setOfferFor(null)}>
        {offerFor && (
          <DialogContent
            size="sm"
            title={t('offerTitle', { name: offerFor.name })}
            description={t('offerBody')}
            footer={
              <>
                <Button variant="ghost" onClick={() => setOfferFor(null)}>
                  {t('later')}
                </Button>
                <Button
                  variant="primary"
                  trailing={<ArrowRight />}
                  onClick={() => router.push(`/showcase/screens/offer?candidate=${offerFor.id}`)}
                >
                  {t('startOffer')}
                </Button>
              </>
            }
          >
            <div className="flex items-center gap-3 rounded-card bg-surface-2 p-3">
              <Avatar name={offerFor.name} size="lg" decorative />
              <div className="min-w-0">
                <p className="text-headline">{offerFor.name}</p>
                <p className="text-callout text-text-2">
                  {offerFor.currentTitle} · {offerFor.currentCompany}
                </p>
              </div>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </BoardPage>
  );
}
