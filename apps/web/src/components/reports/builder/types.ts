'use client';

import type { RouterOutputs } from '../../org/hooks';

export type DatasetView = RouterOutputs['reports']['builder']['datasets'][number];
export type BuiltData = RouterOutputs['reports']['builder']['preview'];
export type SavedView = RouterOutputs['reports']['saved']['get'];
export type ScheduleView = RouterOutputs['reports']['schedules']['list'][number];
export type BoardView = RouterOutputs['reports']['boards']['get'];
export type TileData = RouterOutputs['reports']['boards']['tile'];
/** A tile with every field, as its owner holds it. */
export interface KeptTile {
  key: string;
  reportId: string;
  kind: 'number' | 'table' | 'bar' | 'line' | 'donut';
  title: string;
  measure?: string | undefined;
}
