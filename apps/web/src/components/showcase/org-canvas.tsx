'use client';

import {
  Avatar,
  Button,
  Canvas,
  Combobox,
  DescriptionList,
  GradePill,
  OrgCluster,
  OrgSeat,
  cn,
  useInspector,
  type CanvasHandle,
  type MinimapItem,
} from '@solarhr/ui';
import { UserPlus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useRef, useState } from 'react';
import { departments, grades, positions, type Position } from './data/org';

const SEAT_W = 212;
const SEAT_H = 78;
const GAP = 12;
const PAD = 16;
const HEAD = 36;
const COL_GAP = 40;

interface Laid {
  dept: (typeof departments)[number];
  x: number;
  y: number;
  w: number;
  h: number;
  seats: { pos: Position; x: number; y: number }[];
}

function layout(deptIds: string[] | undefined, columns: number) {
  const depts = departments.filter((d) => !deptIds || deptIds.includes(d.id));
  const colHeights = Array.from({ length: columns }, () => 0);
  const laid: Laid[] = [];
  for (const dept of depts) {
    const seats = positions
      .filter((p) => p.departmentId === dept.id)
      .sort((a, b) => grades.indexOf(a.grade) - grades.indexOf(b.grade));
    const cols = seats.length > 1 ? 2 : 1;
    const rows = Math.ceil(seats.length / cols);
    const w = PAD * 2 + 2 * SEAT_W + GAP;
    const h = PAD * 2 + HEAD + rows * SEAT_H + (rows - 1) * GAP;
    // Wide clusters take two columns' worth of width; place in the shortest column.
    let col = 0;
    for (let i = 1; i < columns; i++) if ((colHeights[i] ?? 0) < (colHeights[col] ?? 0)) col = i;
    const colW = PAD * 2 + 2 * SEAT_W + GAP;
    const x = col * (colW + COL_GAP);
    const y = colHeights[col] ?? 0;
    colHeights[col] = y + h + COL_GAP;
    laid.push({
      dept,
      x,
      y,
      w,
      h,
      seats: seats.map((pos, i) => ({
        pos,
        x: PAD + (i % cols) * (SEAT_W + GAP),
        y: PAD + HEAD + Math.floor(i / cols) * (SEAT_H + GAP),
      })),
    });
  }
  const colW = PAD * 2 + 2 * SEAT_W + GAP;
  return {
    laid,
    width: columns * colW + (columns - 1) * COL_GAP,
    height: Math.max(...colHeights) - COL_GAP,
  };
}

/** Org chart canvas: departments as soft-tinted clusters, seats as cards; condenses when zoomed out. */
export function OrgCanvas({
  departmentIds,
  className,
  columns = 4,
}: {
  departmentIds?: string[];
  className?: string;
  columns?: number;
}) {
  const t = useTranslations('screens.org');
  const router = useRouter();
  const inspector = useInspector();
  const canvas = useRef<CanvasHandle>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const { laid, width, height } = useMemo(
    () => layout(departmentIds, departmentIds ? Math.min(columns, departmentIds.length) : columns),
    [departmentIds, columns],
  );

  const minimap: MinimapItem[] = useMemo(
    () => [
      ...laid.map((c) => ({
        id: c.dept.id,
        x: c.x,
        y: c.y,
        w: c.w,
        h: c.h,
        kind: 'cluster' as const,
      })),
      ...laid.flatMap((c) =>
        c.seats.map((s) => ({
          id: s.pos.id,
          x: c.x + s.x,
          y: c.y + s.y,
          w: SEAT_W,
          h: SEAT_H,
          kind: s.pos.holder ? ('filled' as const) : ('vacant' as const),
        })),
      ),
    ],
    [laid],
  );

  const seatRect = (id: string) => {
    for (const c of laid)
      for (const s of c.seats)
        if (s.pos.id === id) return { x: c.x + s.x, y: c.y + s.y, w: SEAT_W, h: SEAT_H };
    return null;
  };

  const open = (pos: Position) => {
    setSelected(pos.id);
    inspector.open({
      key: pos.id,
      title: pos.holder?.name ?? pos.title,
      description: pos.holder ? pos.title : t('vacantSeat'),
      content: (
        <div className="flex flex-col gap-5">
          <div className="flex items-center gap-3">
            {pos.holder ? (
              <Avatar name={pos.holder.name} size="lg" />
            ) : (
              <span className="grid size-12 place-items-center rounded-full border border-dashed border-border-strong text-text-3">
                <UserPlus aria-hidden="true" className="size-5" />
              </span>
            )}
            <div>
              <p className="text-headline">{pos.title}</p>
              <p className="text-callout text-text-2">
                {departments.find((d) => d.id === pos.departmentId)?.name}
              </p>
            </div>
          </div>
          <DescriptionList
            columns={2}
            items={[
              { label: t('grade'), value: <GradePill grade={pos.grade} /> },
              {
                label: t('reportsTo'),
                value: positions.find((x) => x.id === pos.reportsTo)?.holder?.name ?? t('none'),
              },
              {
                label: t('directReports'),
                value: (
                  <span className="num">
                    {positions.filter((x) => x.reportsTo === pos.id).length}
                  </span>
                ),
              },
              { label: t('status'), value: pos.holder ? t('filled') : t('vacant') },
            ]}
          />
          {!pos.holder && (
            <Button
              variant="primary"
              leading={<UserPlus />}
              onClick={() => router.push('/showcase/screens/pipeline')}
            >
              {t('startHiring')}
            </Button>
          )}
        </div>
      ),
    });
  };

  const options = positions.map((p) => ({
    value: p.id,
    label: p.holder?.name ?? `${p.title} (${t('vacant')})`,
    hint: p.holder ? p.title : (departments.find((d) => d.id === p.departmentId)?.name ?? ''),
    keywords: [p.title],
  }));

  return (
    <Canvas
      ref={canvas}
      initialZoom={departmentIds ? undefined : 0.72}
      width={width}
      height={height}
      minimap={minimap}
      label={t('canvasLabel')}
      className={className}
      toolbar={
        <div className="material w-72 rounded-control shadow-popover" data-canvas-no-pan>
          <Combobox
            aria-label={t('search')}
            placeholder={t('search')}
            searchPlaceholder={t('searchHint')}
            options={options}
            value={selected}
            onValueChange={(id) => {
              setSelected(id);
              const r = id ? seatRect(id) : null;
              if (r) canvas.current?.focus(r, 1.1);
            }}
          />
        </div>
      }
    >
      {({ zoom }) => {
        const condensed = zoom < 0.45;
        return laid.map((c) => {
          const vacant = c.seats.filter((s) => !s.pos.holder).length;
          return (
            <div
              key={c.dept.id}
              className="absolute"
              style={{ left: c.x, top: c.y, width: c.w, height: c.h }}
            >
              <OrgCluster
                name={c.dept.name}
                tint={c.dept.tint}
                meta={t('clusterMeta', { seats: c.seats.length, vacant })}
                condensed={condensed}
                headcount={c.seats.length - vacant}
                className={cn('relative h-full', condensed && 'grid content-center')}
              >
                {condensed && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute left-4 top-4 origin-top-left"
                    style={{ transform: `scale(${Math.min(2.6, 0.9 / zoom)})` }}
                  >
                    <p className="text-headline">{c.dept.name}</p>
                    <p className="num text-title-1">{c.seats.length - vacant}</p>
                    <p className="num text-callout text-text-2">
                      {t('clusterMeta', { seats: c.seats.length, vacant })}
                    </p>
                  </div>
                )}
                {condensed
                  ? c.seats.map((s) => (
                      <OrgSeat
                        key={s.pos.id}
                        condensed
                        title={s.pos.title}
                        grade={s.pos.grade}
                        person={s.pos.holder ?? undefined}
                        vacantLabel={t('vacant')}
                        hireLabel={t('hire')}
                      />
                    ))
                  : c.seats.map((s) => (
                      <div key={s.pos.id} className="absolute" style={{ left: s.x, top: s.y }}>
                        <OrgSeat
                          title={s.pos.title}
                          grade={s.pos.grade}
                          person={s.pos.holder ? { name: s.pos.holder.name } : undefined}
                          vacantLabel={t('vacant')}
                          hireLabel={t('hire')}
                          selected={selected === s.pos.id}
                          onOpen={() => open(s.pos)}
                          onHire={() => router.push('/showcase/screens/pipeline')}
                        />
                      </div>
                    ))}
              </OrgCluster>
            </div>
          );
        });
      }}
    </Canvas>
  );
}
