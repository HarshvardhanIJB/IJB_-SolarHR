'use client';

import { SearchField, Select } from '@solarhr/ui';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';

const ALL = '__all__';

/**
 * Search and filters for the openings list. They live in the address (`?q=&department=&location=`)
 * so a filtered list can be shared, and the list itself is rendered on the server.
 */
export function CareersFilters({
  departments,
  locations,
}: {
  departments: string[];
  locations: string[];
}) {
  const t = useTranslations('hiring.careers.list');
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [, startTransition] = useTransition();
  const [q, setQ] = useState(params.get('q') ?? '');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const push = (next: Record<string, string | null>) => {
    const search = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(next)) {
      if (value) search.set(key, value);
      else search.delete(key);
    }
    const query = search.toString();
    startTransition(() =>
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }),
    );
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <form
      role="search"
      aria-label={t('filters')}
      className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px_200px]"
      onSubmit={(e) => {
        e.preventDefault();
        push({ q: q.trim() || null });
      }}
    >
      <SearchField
        value={q}
        onValueChange={(value) => {
          setQ(value);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => push({ q: value.trim() || null }), 250);
        }}
        placeholder={t('search')}
        aria-label={t('search')}
      />
      <Select
        aria-label={t('department')}
        value={params.get('department') ?? ALL}
        onValueChange={(v) => push({ department: v === ALL ? null : v })}
        options={[
          { value: ALL, label: t('allDepartments') },
          ...departments.map((d) => ({ value: d, label: d })),
        ]}
      />
      <Select
        aria-label={t('location')}
        value={params.get('location') ?? ALL}
        onValueChange={(v) => push({ location: v === ALL ? null : v })}
        options={[
          { value: ALL, label: t('allLocations') },
          ...locations.map((l) => ({ value: l, label: l })),
        ]}
      />
    </form>
  );
}
