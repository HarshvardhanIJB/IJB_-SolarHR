'use client';

import {
  Banner,
  Button,
  ConfirmDialog,
  Field,
  IconButton,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { FigureList } from './figure-list';
import { loose, useOffersError, type Figure, type WordingBlock, type WordingDraft } from './hooks';

interface Row {
  id: number;
  block: WordingBlock;
}

/** Unsaved words, kept by the builder while another tab is open. */
export interface UnsavedWording {
  draft: WordingDraft;
  rows: Row[];
  figures: Figure[];
}

/**
 * The words of this offer's letter, paragraph by paragraph. The table of pay and dates, the
 * signature and the annexure are shown but cannot be changed; merge fields are written as
 * `{{name}}` and `**bold**` prints bold. No markup is typed and none is accepted.
 */
export function WordingEditor({
  applicationId,
  onSaved,
  unsaved,
  onDirty,
}: {
  applicationId: string;
  onSaved: () => void;
  unsaved: { current: UnsavedWording | null };
  /** While true the proposal is neither saved nor submitted: the words would be left behind. */
  onDirty: (dirty: boolean) => void;
}) {
  const t = useTranslations('offers.wording');
  const tp = loose(useTranslations('offers.wording.parts'));
  const errorText = useOffersError();
  const [kept] = useState(() => unsaved.current);
  const [draft, setDraft] = useState<WordingDraft | null>(kept?.draft ?? null);
  const [rows, setRows] = useState<Row[]>(kept?.rows ?? []);
  const [dirty, setDirty] = useState(kept !== null);
  const [figures, setFigures] = useState<Figure[]>(kept?.figures ?? []);
  const [confirmReset, setConfirmReset] = useState(false);
  const [focus, setFocus] = useState<number | null>(null);
  const nextId = useRef(Math.max(-1, ...(kept?.rows.map((r) => r.id) ?? [])) + 1);
  const inputs = useRef(new Map<number, HTMLTextAreaElement>());

  const load = trpc.offers.wording.load.useMutation();
  const save = trpc.offers.wording.save.useMutation();
  const reset = trpc.offers.wording.reset.useMutation();

  const show = (next: WordingDraft) => {
    setDraft(next);
    setRows(next.blocks.map((block) => ({ id: nextId.current++, block })));
    setFigures(next.figures);
    setDirty(false);
  };
  const read = () =>
    load.mutate(
      { applicationId },
      { onSuccess: show, onError: (e) => toast({ title: errorText(e), tone: 'negative' }) },
    );
  useEffect(() => {
    unsaved.current = dirty && draft ? { draft, rows, figures } : null;
    onDirty(dirty);
  }, [dirty, draft, rows, figures, unsaved, onDirty]);
  const started = useRef(kept !== null);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    read();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the tab opens
  }, []);
  useEffect(() => {
    if (focus === null) return;
    inputs.current.get(focus)?.focus();
    setFocus(null);
  }, [focus, rows]);

  if (load.isError && !draft) return <Banner tone="negative" title={errorText(load.error)} />;
  if (!draft) return <Skeleton className="h-64 w-full" />;

  const change = (next: Row[]) => {
    setRows(next);
    setDirty(true);
  };
  const move = (index: number, by: -1 | 1) => {
    const next = [...rows];
    const [row] = next.splice(index, 1);
    next.splice(index + by, 0, row!);
    change(next);
  };
  const annexureAt = rows.findIndex((r) => r.block.kind === 'fixed' && r.block.part === 'annexure');
  const lastTextSlot = annexureAt === -1 ? rows.length - 1 : annexureAt - 1;
  const add = (after: number) => {
    const id = nextId.current++;
    const next = [...rows];
    next.splice(after + 1, 0, { id, block: { kind: 'text', text: '' } });
    change(next);
    setFocus(id);
  };
  const remove = (index: number) => {
    const next = rows.filter((_, i) => i !== index);
    change(next);
    const before = next
      .slice(0, index)
      .reverse()
      .find((r) => r.block.kind === 'text');
    setFocus((before ?? next.find((r) => r.block.kind === 'text'))?.id ?? null);
  };

  const submit = () =>
    save.mutate(
      {
        applicationId,
        wording: {
          blocks: rows.map((r) =>
            r.block.kind === 'text'
              ? {
                  kind: 'text' as const,
                  text: r.block.text,
                  ...(r.block.subject ? { subject: true } : {}),
                }
              : { kind: 'fixed' as const, ref: r.block.ref },
          ),
        },
      },
      {
        onSuccess: (result) => {
          setFigures(result.figures);
          setDirty(false);
          toast({ title: t('saved'), tone: 'positive' });
          read();
          onSaved();
        },
        onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
      },
    );

  let paragraph = 0;
  return (
    <div className="flex flex-col gap-4" data-testid="wording-editor">
      <p className="text-callout text-text-2">{t('intro')}</p>
      {!draft.editable && <Banner tone="info" title={t('saveDraftFirst')} />}
      {draft.standardChanged && <Banner tone="info" title={t('standardChanged')} />}
      <p className="text-caption text-text-2">
        {t('fields', { list: draft.fields.map((f) => `{{${f.key}}}`).join(', ') })}
      </p>
      <FigureList figures={figures} />
      <ol className="flex flex-col gap-3">
        {rows.map((row, index) => {
          if (row.block.kind === 'fixed') {
            return (
              <li
                key={row.id}
                className="rounded-control border border-border bg-surface-2 px-3 py-2"
              >
                <p className="text-callout font-medium">
                  {t('fixed', { part: tp(row.block.part) })}
                </p>
                <p className="mt-1 line-clamp-4 whitespace-pre-line text-caption text-text-2">
                  {row.block.preview}
                </p>
              </li>
            );
          }
          const n = ++paragraph;
          const block = row.block;
          return (
            <li key={row.id} className="flex flex-col gap-1">
              <Field label={t('paragraph', { n })}>
                <Textarea
                  ref={(element) => {
                    if (element) inputs.current.set(row.id, element);
                    else inputs.current.delete(row.id);
                  }}
                  value={block.text}
                  rows={Math.min(6, Math.max(2, Math.ceil(block.text.length / 60)))}
                  maxLength={2000}
                  disabled={!draft.editable}
                  onChange={(e) =>
                    change(
                      rows.map((r, i) =>
                        i === index ? { ...r, block: { ...block, text: e.target.value } } : r,
                      ),
                    )
                  }
                  data-testid={`paragraph-${n}`}
                />
              </Field>
              {draft.editable && (
                <div className="flex justify-end gap-1">
                  <IconButton
                    size="sm"
                    label={t('moveUp', { n })}
                    icon={<ArrowUp />}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  />
                  <IconButton
                    size="sm"
                    label={t('moveDown', { n })}
                    icon={<ArrowDown />}
                    disabled={index >= lastTextSlot}
                    onClick={() => move(index, 1)}
                  />
                  <IconButton
                    size="sm"
                    label={t('addBelow', { n })}
                    icon={<Plus />}
                    onClick={() => add(index)}
                  />
                  <IconButton
                    size="sm"
                    label={t('remove', { n })}
                    icon={<Trash2 />}
                    onClick={() => remove(index)}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {draft.editable && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={submit}
            loading={save.isPending}
            disabled={!dirty}
            data-testid="save-wording"
          >
            {t('save')}
          </Button>
          <Button
            variant="ghost"
            onClick={() => setConfirmReset(true)}
            disabled={!draft.edited && !dirty}
            data-testid="reset-wording"
          >
            {t('useStandard')}
          </Button>
          {dirty && (
            <span className="text-caption text-text-2" role="status">
              {t('unsaved')}
            </span>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={t('useStandard')}
        description={t('useStandardBody')}
        confirmLabel={t('useStandard')}
        cancelLabel={t('cancel')}
        destructive
        onConfirm={() =>
          reset.mutate(
            { applicationId },
            {
              onSuccess: () => {
                setConfirmReset(false);
                read();
                onSaved();
              },
              onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
            },
          )
        }
      />
    </div>
  );
}
