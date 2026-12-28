'use client';

import { Button, Card, Checkbox, Field, Input, Select, Textarea } from '@solarhr/ui';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  BLOCK_KINDS,
  BUILTIN_ANSWERS,
  PARTIES,
  ROW_SOURCES,
  isPrintableInFull,
  sealedColumnRef,
  type AnswerDef,
  type Block,
  type Column,
  type FieldRef,
  type FixedRow,
  type KitChecklistRow,
  type SignatureSlot,
} from '@solarhr/module-onboarding/client';
import { useT } from './hooks';

/*
 * The designer's editors: an ordered list of blocks, each with the few inputs its kind needs. What
 * is typed here is the company's own wording; the designer checks it against the same schema and
 * rules the server uses.
 */

const NONE = 'none';

type StrikeLine = Extract<Block, { kind: 'strike' }>['lines'][number];

/** The block without one of its optional parts. */
function without<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const next = { ...value };
  delete next[key];
  return next;
}

export const splitList = (text: string) =>
  text
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

/** A list with add, remove and move up or down, one card per entry. */
export function Entries<T>({
  items,
  onChange,
  blank,
  title,
  addLabel,
  render,
  testId,
}: {
  items: T[];
  onChange: (next: T[]) => void;
  blank: () => T;
  title: (item: T, index: number) => string;
  addLabel: string;
  render: (item: T, set: (next: T) => void, index: number) => ReactNode;
  testId?: string | undefined;
}) {
  const t = useT('kit.designer');
  const move = (from: number, by: number) => {
    const next = [...items];
    const [item] = next.splice(from, 1);
    next.splice(from + by, 0, item!);
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      {items.map((item, index) => (
        <Card key={index} padding="md" className="flex flex-col gap-3 bg-surface-2">
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-callout font-medium">{title(item, index)}</p>
            <div className="flex shrink-0 gap-1">
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('moveUp', { number: index + 1 })}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp aria-hidden="true" className="size-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('moveDown', { number: index + 1 })}
                disabled={index === items.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown aria-hidden="true" className="size-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('remove', { number: index + 1 })}
                onClick={() => onChange(items.filter((_, i) => i !== index))}
              >
                <Trash2 aria-hidden="true" className="size-4" />
              </Button>
            </div>
          </div>
          {render(item, (next) => onChange(items.map((x, i) => (i === index ? next : x))), index)}
        </Card>
      ))}
      <Button
        variant="secondary"
        size="sm"
        className="self-start"
        leading={<Plus aria-hidden="true" />}
        onClick={() => onChange([...items, blank()])}
      >
        {addLabel}
      </Button>
    </div>
  );
}

export function Text({
  label,
  value,
  onChange,
  hint,
  testId,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string | undefined;
  testId?: string | undefined;
}) {
  return (
    <Field label={label} hint={hint}>
      <Input value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} />
    </Field>
  );
}

export function Area({
  label,
  value,
  onChange,
  hint,
  rows = 3,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string | undefined;
  rows?: number;
}) {
  return (
    <Field label={label} hint={hint}>
      <Textarea rows={rows} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

export function Pick({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <Field label={label}>
      <Select options={options} value={value} onValueChange={onChange} />
    </Field>
  );
}

/** Every answer a form can name: what the record holds, and the company's own questions. */
function useAnswerOptions(answers: readonly AnswerDef[]) {
  const t = useT('kit.designer');
  return [
    ...answers.map((a) => ({ value: `own.${a.key}`, label: t('ownAnswer', { label: a.label }) })),
    ...BUILTIN_ANSWERS.map((a) => ({ value: a.key, label: a.label })),
  ];
}

function AnswerPick({
  label,
  value,
  onChange,
  answers,
  optional,
}: {
  label: string;
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  answers: readonly AnswerDef[];
  optional?: boolean;
}) {
  const t = useT('kit.designer');
  const options = useAnswerOptions(answers);
  return (
    <Pick
      label={label}
      value={value ?? NONE}
      onChange={(v) => onChange(v === NONE ? undefined : v)}
      options={optional ? [{ value: NONE, label: t('none') }, ...options] : options}
    />
  );
}

/** Tick boxes: the words printed, and the stored values that tick each. */
function TickOptions({
  options,
  onChange,
}: {
  options: { label: string; values: string[] }[];
  onChange: (next: { label: string; values: string[] }[]) => void;
}) {
  const t = useT('kit.designer');
  return (
    <Entries
      items={options}
      onChange={onChange}
      blank={() => ({ label: '', values: [] })}
      title={(o, i) => o.label || t('boxNumber', { number: i + 1 })}
      addLabel={t('addBox')}
      render={(option, set) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Text
            label={t('boxLabel')}
            value={option.label}
            onChange={(v) => set({ ...option, label: v })}
          />
          <Text
            label={t('boxValues')}
            hint={t('boxValuesHint')}
            value={option.values.join(', ')}
            onChange={(v) => set({ ...option, values: splitList(v) })}
          />
        </div>
      )}
    />
  );
}

function ColumnEditor({
  column,
  set,
  source,
  answers,
}: {
  column: Column;
  set: (next: Column) => void;
  source: string | undefined;
  answers: readonly AnswerDef[];
}) {
  const t = useT('kit.designer');
  const fields = source ? (ROW_SOURCES[source]?.fields ?? []) : [];
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Text
          label={t('columnLabel')}
          value={column.label}
          onChange={(v) => set({ ...column, label: v })}
        />
        {fields.length > 0 && (
          <Pick
            label={t('columnField')}
            value={column.field ?? NONE}
            onChange={(v) => {
              const rest = without(column, 'field');
              set(v === NONE ? rest : { ...rest, field: v });
            }}
            options={[
              { value: NONE, label: t('none') },
              ...fields.map((f) => ({ value: f, label: f })),
            ]}
          />
        )}
        <AnswerPick
          label={t('columnAnswer')}
          value={column.answer}
          optional
          answers={answers}
          onChange={(v) => {
            const rest = without(column, 'answer');
            set(v ? { ...rest, answer: v } : rest);
          }}
        />
      </div>
      {sealedColumnRef(source, column) && (
        <Checkbox
          checked={column.full ?? false}
          onCheckedChange={(v) => set({ ...column, full: v === true })}
          label={t('printInFull')}
        />
      )}
      <Checkbox
        checked={column.options !== undefined}
        onCheckedChange={(v) => {
          const rest = without(column, 'options');
          set(v === true ? { ...rest, options: [{ label: '', values: [] }] } : rest);
        }}
        label={t('asBoxes')}
      />
      {column.options && (
        <TickOptions options={column.options} onChange={(options) => set({ ...column, options })} />
      )}
    </div>
  );
}

type Table = Extract<Block, { kind: 'table' }>;

function TableEditor({
  block,
  set,
  answers,
}: {
  block: Table;
  set: (next: Block) => void;
  answers: readonly AnswerDef[];
}) {
  const t = useT('kit.designer');
  const rows = block.rows ?? [];
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Pick
          label={t('tableSource')}
          value={block.source ?? NONE}
          onChange={(v) => {
            const rest = without(block, 'source');
            set(v === NONE ? rest : { ...rest, source: v });
          }}
          options={[
            { value: NONE, label: t('fixedOnly') },
            ...Object.entries(ROW_SOURCES).map(([value, s]) => ({ value, label: s.label })),
          ]}
        />
        <Text
          label={t('minRows')}
          value={String(block.minRows ?? 0)}
          onChange={(v) => set({ ...block, minRows: Math.min(20, Number(v) || 0) })}
        />
      </div>
      <Checkbox
        checked={block.numbered ?? false}
        onCheckedChange={(v) => set({ ...block, numbered: v === true })}
        label={t('numbered')}
      />
      <p className="text-callout font-medium">{t('columns')}</p>
      <Entries<Column>
        items={block.columns}
        onChange={(columns) => set({ ...block, columns })}
        blank={() => ({ label: '' })}
        title={(c, i) => c.label || t('columnNumber', { number: i + 1 })}
        addLabel={t('addColumn')}
        render={(column, setColumn) => (
          <ColumnEditor column={column} set={setColumn} source={block.source} answers={answers} />
        )}
      />
      <p className="text-callout font-medium">{t('fixedRows')}</p>
      <Entries<FixedRow>
        items={rows}
        onChange={(next) => {
          const rest = without(block, 'rows');
          set(next.length > 0 ? { ...rest, rows: next } : rest);
        }}
        blank={() => ({ key: `row${rows.length + 1}` })}
        title={(r, i) => r.cells?.find(Boolean) ?? t('rowNumber', { number: i + 1 })}
        addLabel={t('addRow')}
        render={(row, setRow) => (
          <div className="grid gap-3 sm:grid-cols-2">
            <Text
              label={t('rowKey')}
              value={row.key}
              onChange={(v) => setRow({ ...row, key: v })}
            />
            <Text
              label={t('rowCells')}
              hint={t('rowCellsHint')}
              value={(row.cells ?? []).join(' | ')}
              onChange={(v) => setRow({ ...row, cells: v.split('|').map((c) => c.trim()) })}
            />
            {block.source && (
              <>
                <Pick
                  label={t('matchField')}
                  value={row.match?.field ?? NONE}
                  onChange={(v) => {
                    const { match, ...rest } = row;
                    setRow(
                      v === NONE
                        ? rest
                        : { ...rest, match: { field: v, values: match?.values ?? [] } },
                    );
                  }}
                  options={[
                    { value: NONE, label: t('none') },
                    ...(ROW_SOURCES[block.source]?.fields ?? []).map((f) => ({
                      value: f,
                      label: f,
                    })),
                  ]}
                />
                {row.match && (
                  <Text
                    label={t('matchValues')}
                    value={row.match.values.join(', ')}
                    onChange={(v) =>
                      setRow({ ...row, match: { field: row.match!.field, values: splitList(v) } })
                    }
                  />
                )}
              </>
            )}
          </div>
        )}
      />
    </div>
  );
}

function SlotEditor({ slot, set }: { slot: SignatureSlot; set: (next: SignatureSlot) => void }) {
  const t = useT('kit.designer');
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Text
          label={t('slotTitle')}
          value={slot.title}
          onChange={(v) => set({ ...slot, title: v })}
        />
        <Text label={t('slotId')} value={slot.id} onChange={(v) => set({ ...slot, id: v })} />
        <Pick
          label={t('slotParty')}
          value={slot.party}
          onChange={(v) => set({ ...slot, party: v as SignatureSlot['party'] })}
          options={PARTIES.map((p) => ({ value: p, label: t(`party.${p}`) }))}
        />
        <Pick
          label={t('slotHow')}
          value={slot.how}
          onChange={(v) => set({ ...slot, how: v as SignatureSlot['how'] })}
          options={(['either', 'online', 'paper'] as const).map((h) => ({
            value: h,
            label: t(`how.${h}`),
          }))}
        />
      </div>
      <div className="flex flex-wrap gap-4">
        {(['name', 'date', 'place', 'designation', 'code'] as const).map((line) => (
          <Checkbox
            key={line}
            checked={slot.lines.includes(line)}
            onCheckedChange={(v) =>
              set({
                ...slot,
                lines: v === true ? [...slot.lines, line] : slot.lines.filter((x) => x !== line),
              })
            }
            label={t(`line.${line}`)}
          />
        ))}
      </div>
      {slot.party !== 'joiner' && slot.party !== 'witness' && (
        <Checkbox
          checked={slot.atExit ?? false}
          onCheckedChange={(v) => {
            const rest = without(slot, 'atExit');
            set(v === true ? { ...rest, atExit: true } : rest);
          }}
          label={t('atExit')}
        />
      )}
      <Area
        label={t('statement')}
        value={slot.statement ?? ''}
        onChange={(v) => {
          const rest = without(slot, 'statement');
          set(v ? { ...rest, statement: v } : rest);
        }}
      />
    </div>
  );
}

function BlockEditor({
  block,
  set,
  answers,
}: {
  block: Block;
  set: (next: Block) => void;
  answers: readonly AnswerDef[];
}) {
  const t = useT('kit.designer');
  switch (block.kind) {
    case 'heading':
      return (
        <Text
          label={t('headingText')}
          value={block.text}
          onChange={(v) => set({ ...block, text: v })}
        />
      );
    case 'text':
      return (
        <div className="flex flex-col gap-3">
          <Area
            label={t('wording')}
            hint={t('wordingHint')}
            rows={6}
            value={block.text}
            onChange={(v) => set({ ...block, text: v })}
          />
          <Checkbox
            checked={block.note ?? false}
            onCheckedChange={(v) => set({ ...block, note: v === true })}
            label={t('boxed')}
          />
        </div>
      );
    case 'fields':
      return (
        <Entries<FieldRef>
          items={block.fields}
          onChange={(fields) => set({ ...block, fields })}
          blank={() => ({ answer: 'person.fullName', label: '' })}
          title={(f, i) => f.label || t('fieldNumber', { number: i + 1 })}
          addLabel={t('addField')}
          render={(field, setField) => (
            <div className="flex flex-col gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Text
                  label={t('fieldLabel')}
                  value={field.label}
                  onChange={(v) => setField({ ...field, label: v })}
                />
                <AnswerPick
                  label={t('fieldAnswer')}
                  value={field.answer}
                  answers={answers}
                  onChange={(v) => setField({ ...field, answer: v! })}
                />
              </div>
              {isPrintableInFull(field.answer) && (
                <Checkbox
                  checked={field.full ?? false}
                  onCheckedChange={(v) => setField({ ...field, full: v === true })}
                  label={t('printInFull')}
                />
              )}
            </div>
          )}
        />
      );
    case 'ticks':
      return (
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Text
              label={t('ticksLabel')}
              value={block.label}
              onChange={(v) => set({ ...block, label: v })}
            />
            <AnswerPick
              label={t('fieldAnswer')}
              value={block.answer}
              answers={answers}
              onChange={(v) => set({ ...block, answer: v! })}
            />
            <Text
              label={t('otherLabel')}
              value={block.other?.label ?? ''}
              onChange={(v) => {
                const { other, ...rest } = block;
                set(v ? { ...rest, other: { ...other, label: v } } : rest);
              }}
            />
          </div>
          <TickOptions options={block.options} onChange={(options) => set({ ...block, options })} />
        </div>
      );
    case 'table':
      return <TableEditor block={block} set={set} answers={answers} />;
    case 'strike':
      return (
        <Entries<StrikeLine>
          items={block.lines}
          onChange={(lines) => set({ ...block, lines })}
          blank={() => ({ text: '' })}
          title={(_line, i) => t('sentenceNumber', { number: i + 1 })}
          addLabel={t('addSentence')}
          render={(line, setLine) => (
            <div className="flex flex-col gap-3">
              <Area
                label={t('wording')}
                value={line.text}
                onChange={(v) => setLine({ ...line, text: v })}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <AnswerPick
                  label={t('strikeAnswer')}
                  value={line.answer}
                  optional
                  answers={answers}
                  onChange={(v) => {
                    const rest = without(line, 'answer');
                    setLine(v ? { ...rest, answer: v } : rest);
                  }}
                />
                {line.answer && (
                  <Text
                    label={t('keepWhen')}
                    value={(line.keepWhen ?? []).join(', ')}
                    onChange={(v) => setLine({ ...line, keepWhen: splitList(v) })}
                  />
                )}
              </div>
            </div>
          )}
        />
      );
    case 'checklist':
      return (
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {(['description', 'requirement', 'submitted', 'verified', 'remarks'] as const).map(
              (key) => (
                <Text
                  key={key}
                  label={t(`checkHeading.${key}`)}
                  value={block.headings[key]}
                  onChange={(v) => set({ ...block, headings: { ...block.headings, [key]: v } })}
                />
              ),
            )}
          </div>
          <Entries<KitChecklistRow>
            items={block.rows}
            onChange={(rows) => set({ ...block, rows })}
            blank={() => ({
              key: `line${block.rows.length + 1}`,
              description: '',
              requirement: '',
            })}
            title={(r, i) => r.description || t('rowNumber', { number: i + 1 })}
            addLabel={t('addRow')}
            render={(row, setRow) => (
              <div className="grid gap-3 sm:grid-cols-2">
                <Text
                  label={t('checkHeading.description')}
                  value={row.description}
                  onChange={(v) => setRow({ ...row, description: v })}
                />
                <Text
                  label={t('checkHeading.requirement')}
                  value={row.requirement}
                  onChange={(v) => setRow({ ...row, requirement: v })}
                />
                <Text
                  label={t('checkDocument')}
                  hint={t('checkDocumentHint')}
                  value={row.document ?? ''}
                  onChange={(v) => {
                    const rest = without(row, 'document');
                    setRow(v ? { ...rest, document: v } : rest);
                  }}
                />
                <Text
                  label={t('rowKey')}
                  value={row.key}
                  onChange={(v) => setRow({ ...row, key: v })}
                />
              </div>
            )}
          />
        </div>
      );
    case 'index':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          {(['code', 'title', 'applicability', 'status'] as const).map((key) => (
            <Text
              key={key}
              label={t(`indexHeading.${key}`)}
              value={block.headings[key]}
              onChange={(v) => set({ ...block, headings: { ...block.headings, [key]: v } })}
            />
          ))}
        </div>
      );
    case 'photo':
      return (
        <Text
          label={t('photoLabel')}
          value={block.label}
          onChange={(v) => set({ ...block, label: v })}
        />
      );
    case 'signatures':
      return (
        <Entries<SignatureSlot>
          items={block.slots}
          onChange={(slots) => set({ ...block, slots })}
          blank={() => ({
            id: `signer${block.slots.length + 1}`,
            party: 'joiner',
            title: '',
            how: 'either',
            lines: ['name', 'date'],
          })}
          title={(s, i) => s.title || t('slotNumber', { number: i + 1 })}
          addLabel={t('addSlot')}
          render={(slot, setSlot) => <SlotEditor slot={slot} set={setSlot} />}
        />
      );
  }
}

const NEW_BLOCK: Record<Block['kind'], () => Block> = {
  heading: () => ({ kind: 'heading', text: '' }),
  text: () => ({ kind: 'text', text: '' }),
  fields: () => ({ kind: 'fields', fields: [{ answer: 'person.fullName', label: '' }] }),
  ticks: () => ({
    kind: 'ticks',
    label: '',
    answer: 'person.gender',
    options: [{ label: '', values: [] }],
  }),
  table: () => ({ kind: 'table', columns: [{ label: '' }] }),
  strike: () => ({ kind: 'strike', lines: [{ text: '' }] }),
  checklist: () => ({
    kind: 'checklist',
    headings: { description: '', requirement: '', submitted: '', verified: '', remarks: '' },
    rows: [{ key: 'line1', description: '', requirement: '' }],
  }),
  index: () => ({
    kind: 'index',
    headings: { code: '', title: '', applicability: '', status: '' },
  }),
  photo: () => ({ kind: 'photo', label: '' }),
  signatures: () => ({
    kind: 'signatures',
    slots: [{ id: 'joiner', party: 'joiner', title: '', how: 'either', lines: ['name', 'date'] }],
  }),
};

/** The blocks of a form or of the cover, in the order they print. */
export function BlockList({
  blocks,
  onChange,
  answers,
  cover,
}: {
  blocks: Block[];
  onChange: (next: Block[]) => void;
  answers: readonly AnswerDef[];
  cover?: boolean;
}) {
  const t = useT('kit.designer');
  const kinds = BLOCK_KINDS.filter((k) => (cover ? k !== 'signatures' : k !== 'index'));
  const move = (from: number, by: number) => {
    const next = [...blocks];
    const [item] = next.splice(from, 1);
    next.splice(from + by, 0, item!);
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-3" data-testid="kit-blocks">
      {blocks.map((block, index) => (
        <Card
          key={index}
          padding="md"
          className="flex flex-col gap-3"
          data-testid={`block-${index}`}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-callout font-medium">{t(`kind.${block.kind}`)}</p>
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('moveUp', { number: index + 1 })}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp aria-hidden="true" className="size-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('moveDown', { number: index + 1 })}
                disabled={index === blocks.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown aria-hidden="true" className="size-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('remove', { number: index + 1 })}
                onClick={() => onChange(blocks.filter((_, i) => i !== index))}
              >
                <Trash2 aria-hidden="true" className="size-4" />
              </Button>
            </div>
          </div>
          <BlockEditor
            block={block}
            answers={answers}
            set={(next) => onChange(blocks.map((b, i) => (i === index ? next : b)))}
          />
          {index > 0 && block.kind !== 'signatures' && (
            <Checkbox
              checked={block.newPage ?? false}
              onCheckedChange={(v) => {
                const next = { ...block };
                if (v === true) next.newPage = true;
                else delete next.newPage;
                onChange(blocks.map((b, i) => (i === index ? next : b)));
              }}
              label={t('newPage')}
            />
          )}
        </Card>
      ))}
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('addBlock')}>
        {kinds.map((kind) => (
          <Button
            key={kind}
            variant="secondary"
            size="sm"
            leading={<Plus aria-hidden="true" />}
            onClick={() => onChange([...blocks, NEW_BLOCK[kind]()])}
            data-testid={`add-${kind}`}
          >
            {t(`kind.${kind}`)}
          </Button>
        ))}
      </div>
    </div>
  );
}
