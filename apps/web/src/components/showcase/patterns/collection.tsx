'use client';

import {
  Avatar,
  Button,
  Card,
  CardGrid,
  CollectionPage,
  GradePill,
  SharedElement,
  Tag,
  sharedName,
} from '@solarhr/ui';
import { Plus, Upload } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { departmentOf, people } from '../data/org';
import { PeopleTable } from '../people-table';

export function CollectionPattern() {
  const t = useTranslations('showcase.pat.collection');
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle', { count: people.length }),
        actions: (
          <>
            <Button leading={<Upload />}>{t('import')}</Button>
            <Button variant="primary" leading={<Plus />}>
              {t('add')}
            </Button>
          </>
        ),
      }}
      table={<PeopleTable />}
      cards={
        <CardGrid min={240}>
          {people.map((p) => {
            const d = departmentOf(p.position.departmentId);
            return (
              <Link
                key={p.id}
                href={`/showcase/patterns/record?id=${p.id}`}
                className="block rounded-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <Card interactive className="flex h-full flex-col items-center gap-3 text-center">
                  <SharedElement name={sharedName('person', p.id)}>
                    <span className="inline-flex">
                      <Avatar name={p.name} size="lg" decorative />
                    </span>
                  </SharedElement>
                  <div className="min-w-0">
                    <SharedElement name={sharedName('person', p.id, 'title')}>
                      <p className="truncate text-headline">{p.name}</p>
                    </SharedElement>
                    <p className="truncate text-callout text-text-2">{p.position.title}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Tag tint={d.tint}>{d.name}</Tag>
                    <GradePill grade={p.position.grade} />
                  </div>
                </Card>
              </Link>
            );
          })}
        </CardGrid>
      }
      defaultMode="cards"
    />
  );
}
