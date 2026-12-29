'use client';

import { COUNT_KEY, showCell, sumKey, type FieldType } from '@solarhr/module-reports/client';
import {
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  IconButton,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { BarChart, DonutChart, LineChart } from '@solarhr/ui/charts';
import { ArrowLeft, ArrowRight, Plus, Share2, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import { ShareDialog, type SharesValue } from './share-dialog';
import { wholeRing } from './decide';
import { shareTileReports, type TileSharing } from './share-tiles';
import type { BoardView, KeptTile, TileData } from './types';

/** One dashboard. Each tile is its own report, run as the person looking. */
export function BoardPage({ id }: { id: string }) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const board = trpc.reports.boards.get.useQuery({ id }, { retry: false });
  if (board.data)
    return (
      <Board
        board={board.data}
        notice={board.isError && <LoadError query={board} title={errorText(board.error)} />}
      />
    );
  return (
    <Page>
      <PageHeader
        title={t('boards')}
        back={{ href: '/staff/reports/boards', label: t('boards') }}
      />
      {board.isLoading && <Skeleton className="h-64" rounded="card" />}
      {board.isError && <LoadError query={board} title={errorText(board.error)} />}
    </Page>
  );
}

function Board({ board, notice }: { board: BoardView; notice?: ReactNode }) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [alsoReports, setAlsoReports] = useState(true);
  const failed = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const tiles = board.mine ? (board.tiles as KeptTile[]) : [];

  const update = trpc.reports.boards.update.useMutation({
    onSuccess: () => {
      setAdding(false);
      void utils.reports.boards.get.invalidate({ id: board.id });
      void utils.reports.boards.tile.invalidate();
    },
    onError: failed,
  });
  const save = (next: KeptTile[]) => update.mutate({ id: board.id, name: board.name, tiles: next });
  const move = (index: number, by: -1 | 1) => {
    const next = [...tiles];
    const [tile] = next.splice(index, 1);
    next.splice(index + by, 0, tile!);
    save(next);
  };
  const remove = trpc.reports.boards.remove.useMutation({
    onSuccess: () => {
      void utils.reports.boards.list.invalidate();
      router.push('/staff/reports/boards');
    },
    onError: failed,
  });
  const share = trpc.reports.boards.share.useMutation({ onError: failed });
  const shareReport = trpc.reports.saved.share.useMutation();

  /** Sharing a dashboard shares no report; this adds the same people to your own ones if ticked. */
  const shareAll = async (value: SharesValue) => {
    try {
      await share.mutateAsync({ id: board.id, ...value });
    } catch {
      return; // Said by the mutation that failed.
    }
    let done: TileSharing = { failed: [], left: [] };
    if (alsoReports) {
      try {
        const choices = await utils.reports.saved.choices.fetch();
        done = await shareTileReports(tiles, value, {
          fetch: (id) => utils.reports.saved.get.fetch({ id }),
          share: (input) => shareReport.mutateAsync(input),
          offered: {
            roleIds: choices.roles.map((x) => x.id),
            userIds: choices.people.map((x) => x.id),
          },
        });
      } catch (error) {
        failed(error);
        return;
      }
    }
    void utils.reports.boards.get.invalidate({ id: board.id });
    void utils.reports.saved.get.invalidate();
    if (done.failed.length === 0 && done.left.length === 0) {
      setSharing(false);
      toast({ title: t('sharedDone'), tone: 'positive' });
      return;
    }
    // Left open, to try again or to drop the person named.
    if (done.failed.length > 0)
      toast({ title: t('sharedPartly', { reports: done.failed.join(', ') }), tone: 'warning' });
    if (done.left.length > 0) {
      const names = done.left.map((id) => board.sharedWith.find((x) => x.id === id)?.name ?? id);
      toast({ title: t('sharedExcept', { people: names.join(', ') }), tone: 'warning' });
    }
  };

  return (
    <Page>
      <PageHeader
        title={board.name}
        subtitle={board.mine ? t('boardHint') : t('boardBy', { owner: board.ownerName })}
        back={{ href: '/staff/reports/boards', label: t('boards') }}
        actions={
          board.mine ? (
            <>
              {board.canShare && (
                <Button leading={<Share2 />} onClick={() => setSharing(true)}>
                  {t('share')}
                </Button>
              )}
              <Button leading={<Trash2 />} onClick={() => setRemoving(true)}>
                {t('delete')}
              </Button>
              <Button
                variant="primary"
                leading={<Plus />}
                disabled={board.tiles.length >= 12}
                onClick={() => setAdding(true)}
                data-testid="add-tile"
              >
                {t('addTile')}
              </Button>
            </>
          ) : undefined
        }
      />
      {notice}
      {board.tiles.length === 0 ? (
        <EmptyState
          illustration="chart"
          title={t('noTiles')}
          description={board.mine ? t('noTilesHint') : t('noTilesOther')}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {board.tiles.map((tile, index) => (
            <Card key={tile.key} padding="md" data-testid={`board-tile-${tile.key}`}>
              <TileView boardId={board.id} tileKey={tile.key} />
              {board.mine && (
                <div className="mt-3 flex justify-end gap-1">
                  <IconButton
                    variant="ghost"
                    size="sm"
                    label={t('moveEarlier', { title: tile.title ?? '' })}
                    icon={<ArrowLeft />}
                    disabled={index === 0 || update.isPending}
                    onClick={() => move(index, -1)}
                  />
                  <IconButton
                    variant="ghost"
                    size="sm"
                    label={t('moveLater', { title: tile.title ?? '' })}
                    icon={<ArrowRight />}
                    disabled={index === board.tiles.length - 1 || update.isPending}
                    onClick={() => move(index, 1)}
                  />
                  <IconButton
                    variant="ghost"
                    size="sm"
                    label={t('removeTile', { title: tile.title ?? '' })}
                    icon={<X />}
                    disabled={update.isPending}
                    onClick={() => save(tiles.filter((x) => x.key !== tile.key))}
                  />
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      <Dialog open={adding} onOpenChange={setAdding}>
        {adding && <AddTile saving={update.isPending} onAdd={(tile) => save([...tiles, tile])} />}
      </Dialog>
      {board.shares && (
        <ShareDialog
          open={sharing}
          onOpenChange={setSharing}
          title={t('shareBoardTitle')}
          hint={t('shareBoardHint')}
          value={board.shares}
          sharedWith={board.sharedWith}
          saving={share.isPending || shareReport.isPending}
          extra={
            <Checkbox
              label={t('alsoReports')}
              description={t('alsoReportsHint')}
              checked={alsoReports}
              onCheckedChange={(on) => setAlsoReports(on === true)}
            />
          }
          onSave={(value) => void shareAll(value)}
        />
      )}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t('deleteBoardTitle')}
        description={t('deleteBoardHint')}
        confirmLabel={t('delete')}
        destructive
        onConfirm={() => remove.mutate({ id: board.id })}
      />
    </Page>
  );
}

/** Rupees for a chart only: the figures beside it are exact. */
const plotted = (type: FieldType, value: string) =>
  type === 'money' ? Number(BigInt(value) / 100n) : Number(value);

function TileView({ boardId, tileKey }: { boardId: string; tileKey: string }) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const tile = trpc.reports.boards.tile.useQuery(
    { boardId, key: tileKey },
    { retry: false, refetchOnWindowFocus: false, staleTime: 60_000 },
  );
  const data: TileData | undefined = tile.data;
  // A refresh that fails is said above the figures it could not replace.
  const failure = tile.isError && <LoadError query={tile} title={errorText(tile.error)} />;
  if (!data) return tile.isLoading ? <Skeleton className="h-40" /> : <>{failure}</>;
  if (data.status !== 'ok') {
    return (
      <>
        {failure}
        <p className="py-8 text-center text-callout text-text-2">{t(`tile.${data.status}`)}</p>
      </>
    );
  }
  const format = (n: number) =>
    (data.kind !== 'table' && data.type === 'money' ? '₹' : '') + n.toLocaleString('en-IN');
  return (
    <div className="flex flex-col gap-2">
      {failure}
      <h2 className="text-headline">{data.title}</h2>
      {data.kind === 'number' && (
        <p className="num text-title-1" data-testid="tile-number">
          {showCell(data.type, data.value)}
        </p>
      )}
      {data.kind === 'table' && (
        <table className="w-full text-callout">
          <thead>
            <tr>
              {data.columns.map((c) => (
                <th key={c.key} className="py-1 pr-2 text-left font-medium text-text-2">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row, i) => (
              <tr key={i} className="border-t border-border">
                {data.columns.map((c) => (
                  <td key={c.key} className="break-words py-1 pr-2">
                    {showCell(c.type, row[c.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.kind === 'table' && (data.more.rows > 0 || data.more.columns > 0) && (
        <p className="text-callout text-text-2" data-testid="tile-cut">
          {t('tileCut', {
            shown: data.rows.length,
            total: data.total,
            columns: data.more.columns,
          })}
        </p>
      )}
      {(data.kind === 'bar' || data.kind === 'line') && (
        <SeriesChart
          kind={data.kind}
          title={data.title}
          measure={data.measure}
          points={data.points.map((p) => ({ label: p.label, value: plotted(data.type, p.value) }))}
          format={format}
        />
      )}
      {data.kind === 'donut' && wholeRing(data) && (
        <DonutChart
          title={data.title}
          data={data.points.map((p, i) => ({
            key: String(i),
            label: p.label,
            value: plotted(data.type, p.value),
          }))}
          format={format}
        />
      )}
      {/* A ring would read as the whole: what is there is drawn as bars instead. */}
      {data.kind === 'donut' && !wholeRing(data) && (
        <>
          <SeriesChart
            kind="bar"
            title={data.title}
            measure={data.measure}
            points={data.points.map((p) => ({
              label: p.label,
              value: plotted(data.type, p.value),
            }))}
            format={format}
          />
          <p className="text-callout text-text-2" data-testid="ring-as-bars">
            {t('ringAsBars')}
          </p>
        </>
      )}
      {(data.kind === 'bar' || data.kind === 'line' || data.kind === 'donut') &&
        (data.more > 0 || data.withheld > 0 || data.empty > 0) && (
          <p className="text-callout text-text-2" data-testid="tile-cut">
            {[
              data.more > 0 ? t('chartOmitted', { count: data.more }) : null,
              data.withheld > 0 ? t('chartHidden', { count: data.withheld }) : null,
              data.empty > 0 ? t('chartEmpty', { count: data.empty }) : null,
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        )}
      {data.truncated && <p className="text-callout text-warning">{t('tileShort')}</p>}
      {data.notes.map((note) => (
        <p key={note} className="text-callout text-warning">
          {note}
        </p>
      ))}
      <Link
        href={`/staff/reports/saved/${data.reportId}`}
        className="text-callout text-accent hover:underline"
      >
        {t('openReport', { name: data.reportName })}
      </Link>
    </div>
  );
}

function SeriesChart({
  kind,
  title,
  measure,
  points,
  format,
}: {
  kind: 'bar' | 'line';
  title: string;
  measure: string;
  points: { label: string; value: number }[];
  format: (n: number) => string;
}) {
  const series = [{ key: 'value', label: measure }];
  return kind === 'bar' ? (
    <BarChart title={title} data={points} x="label" series={series} format={format} height={200} />
  ) : (
    <LineChart title={title} data={points} x="label" series={series} format={format} height={200} />
  );
}

const KINDS = ['number', 'table', 'bar', 'line', 'donut'] as const;

function AddTile({ saving, onAdd }: { saving: boolean; onAdd: (tile: KeptTile) => void }) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const list = trpc.reports.saved.list.useQuery(undefined, { retry: false });
  const [reportId, setReportId] = useState('');
  const report = trpc.reports.saved.get.useQuery(
    { id: reportId },
    { retry: false, enabled: reportId !== '' },
  );
  const datasets = trpc.reports.builder.datasets.useQuery(undefined, { retry: false });
  const [kind, setKind] = useState<KeptTile['kind']>('number');
  const [title, setTitle] = useState('');
  const [measure, setMeasure] = useState<string>(COUNT_KEY);
  const grouped = (report.data?.query.groups.length ?? 0) > 0;
  const fields = datasets.data?.find((d) => d.id === report.data?.datasetId)?.fields ?? [];
  const measures = [
    { value: COUNT_KEY, label: t('count') },
    ...(report.data?.query.sums ?? []).map((key) => ({
      value: sumKey(key),
      label: t('totalOf', { column: fields.find((f) => f.key === key)?.label ?? key }),
    })),
  ];
  const chart = kind === 'bar' || kind === 'line' || kind === 'donut';
  const usable = !chart || grouped;
  return (
    <DialogContent
      title={t('addTile')}
      footer={
        <Button
          variant="primary"
          loading={saving}
          disabled={!report.data || title.trim() === '' || !usable}
          onClick={() =>
            onAdd({
              key: crypto.randomUUID().slice(0, 13),
              reportId,
              kind,
              title: title.trim(),
              ...(grouped && kind !== 'table' ? { measure } : {}),
            })
          }
          data-testid="tile-save"
        >
          {t('addTile')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {list.isError && <LoadError query={list} title={errorText(list.error)} />}
        {list.data?.length === 0 && <p className="text-body">{t('noSavedHint')}</p>}
        {report.isError && <LoadError query={report} title={errorText(report.error)} />}
        {datasets.isError && <LoadError query={datasets} title={errorText(datasets.error)} />}
        <Field label={t('report')}>
          <Select
            aria-label={t('report')}
            placeholder={t('chooseReport')}
            value={reportId}
            onValueChange={(v) => {
              setReportId(v);
              setMeasure(COUNT_KEY);
              setTitle(list.data?.find((r) => r.id === v)?.name ?? '');
            }}
            options={(list.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
          />
        </Field>
        <Field label={t('shows')} {...(usable ? {} : { error: t('chartNeedsGroup') })}>
          <Select
            aria-label={t('shows')}
            value={kind}
            onValueChange={(v) => setKind(v as KeptTile['kind'])}
            options={KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) }))}
          />
        </Field>
        {grouped && kind !== 'table' && (
          <Field label={t('measure')}>
            <Select
              aria-label={t('measure')}
              value={measure}
              onValueChange={setMeasure}
              options={measures}
            />
          </Field>
        )}
        <Field label={t('tileTitle')}>
          <Input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        </Field>
      </div>
    </DialogContent>
  );
}
