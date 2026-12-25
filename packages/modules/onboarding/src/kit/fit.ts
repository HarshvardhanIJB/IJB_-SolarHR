import { answerInfo, fullAskedBy } from './answers';
import {
  ROW_HEIGHT,
  TYPE_SIZE,
  type FormDefinition,
  type KitDefinition,
  type PageLayout,
} from './model';
import {
  blockRefs,
  emptyKitData,
  renderKitHtml,
  type Branding,
  type IndexEntry,
  type KitData,
} from './render';

/*
 * Whether a form fills the pages its company says it should. The page is made as it will print, by
 * the same renderer, with answers of an ordinary length, and counted. A form that runs over is
 * tried at smaller settings down to the floor, so the designer can say which setting would do, or
 * that none does. Nothing here shrinks a form by itself.
 */

export interface Density {
  typeSize: number;
  rowHeight: number;
}

export interface FormFit {
  /** Pages the company says the form fills. */
  stated: number;
  /** Pages it takes at the company's own setting. */
  pages: number;
  /** When it runs over: the roomiest smaller setting at which it fits, if any does. */
  fitsAt: Density | null;
}

/** Tried in turn, roomiest first; the last is the floor. */
const SMALLER: readonly Density[] = [
  { typeSize: 9, rowHeight: 5.4 },
  { typeSize: 8.5, rowHeight: 5.1 },
  { typeSize: 8, rowHeight: 4.8 },
  { typeSize: TYPE_SIZE.floor, rowHeight: ROW_HEIGHT.floor },
];

export const densitiesBelow = (layout: PageLayout): Density[] => {
  const chosen = {
    typeSize: layout.typeSize ?? TYPE_SIZE.standard,
    rowHeight: layout.rowHeight ?? ROW_HEIGHT.standard,
  };
  const out: Density[] = [];
  for (const step of SMALLER) {
    const next = {
      typeSize: Math.min(step.typeSize, chosen.typeSize),
      rowHeight: Math.min(step.rowHeight, chosen.rowHeight),
    };
    const last = out.at(-1) ?? chosen;
    if (next.typeSize !== last.typeSize || next.rowHeight !== last.rowHeight) out.push(next);
  }
  return out;
};

/** Pages of a PDF the renderer made: its page objects, which are never compressed. */
export const countPages = (bytes: Uint8Array): number =>
  (
    Buffer.from(bytes)
      .toString('latin1')
      .match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []
  ).length;

const ADDRESS = 'Flat 12, Sample Residency, Station Road, Sample Nagar, Pune, MH';

/** Answers of an ordinary length for everything a form asks. */
export function sampleData(kit: KitDefinition, form: Pick<FormDefinition, 'blocks'>): KitData {
  const data = emptyKitData();
  const sample = (ref: string): string => {
    const info = answerInfo(ref, kit.answers);
    if (!info) return '';
    if (ref.startsWith('address.')) return ADDRESS;
    switch (info.type) {
      case 'date':
        return '2026-01-01';
      case 'money':
        return '42000000';
      case 'yesno':
        return 'yes';
      case 'choice':
        return info.options[0]?.value ?? '';
      case 'phone':
        return '+919000000000';
      case 'number':
        return '12';
      default:
        return info.secret ? '999900001111' : 'Sample answer of usual length';
    }
  };
  const put = (ref: string, key: string) => {
    const info = answerInfo(ref, kit.answers);
    // A cell of a table holds a short entry (a size, a batch, a user name), not a sentence.
    data.values[key] = info?.perRow && info.type === 'text' ? 'Sample entry' : sample(ref);
    if (answerInfo(ref, kit.answers)?.secret) data.masked[key] = '•••• 1111';
  };
  for (const block of form.blocks) {
    for (const ref of blockRefs(block)) put(ref, ref);
    if (block.kind !== 'table') continue;
    const rows = block.rows?.length
      ? block.rows.map((r) => ({ key: r.key, match: r.match }))
      : Array.from({ length: Math.max(block.minRows ?? 0, 2) }, (_, i) => ({
          key: `sample${i}`,
          match: undefined,
        }));
    for (const column of block.columns) {
      if (column.answer) for (const row of rows) put(column.answer, `${column.answer}#${row.key}`);
    }
    if (!block.source) continue;
    data.rows[block.source] = rows.map((row) => ({
      key: row.key,
      fields: {
        ...Object.fromEntries(
          block.columns.flatMap((c) =>
            c.field ? [[c.field, c.field === 'dateOfBirth' ? '2000-01-01' : 'Sample entry']] : [],
          ),
        ),
        ...(row.match ? { [row.match.field]: row.match.values[0]! } : {}),
      },
    }));
  }
  return data;
}

export interface PageMaker {
  fontCss: string;
  render(input: { html: string; footerLeft?: string }): Promise<Uint8Array>;
}

interface Measured {
  layout: PageLayout;
  /** The document at one setting. */
  html: (density: Density | null) => string;
}

async function fitOf(
  renderer: PageMaker,
  footer: string,
  { layout, html }: Measured,
): Promise<FormFit | null> {
  const stated = layout.pages;
  if (!stated) return null;
  const count = async (density: Density | null) =>
    countPages(await renderer.render({ html: html(density), footerLeft: footer }));
  const pages = await count(null);
  if (pages <= stated) return { stated, pages, fitsAt: null };
  for (const density of densitiesBelow(layout)) {
    if ((await count(density)) <= stated) return { stated, pages, fitsAt: density };
  }
  return { stated, pages, fitsAt: null };
}

/** What a printed form took against what it is meant to fill; the cover sheet's code is ''. */
export interface PageCount {
  code: string;
  stated: number;
  pages: number;
}

/**
 * The same for a document already made for a real joiner, whose name or address may run longer than
 * any sample. A document of several forms is counted form by form when it is not one page each.
 */
export async function sectionPages(
  renderer: PageMaker,
  html: string,
  pdf: Uint8Array,
  footer: string,
): Promise<PageCount[]> {
  const [head, ...sections] = html.split(/(?=<section class="form")/);
  const marks = sections.map((section) =>
    /^<section class="form" data-form="([^"]*)" data-pages="(\d+)"/.exec(section),
  );
  if (!marks.some(Boolean)) return [];
  const total = countPages(pdf);
  const out: PageCount[] = [];
  for (const [i, section] of sections.entries()) {
    const mark = marks[i];
    if (!mark) continue;
    let pages = total;
    if (sections.length > 1) {
      const alone = `${head}${section.replace('</body></html>', '')}</body></html>`;
      pages =
        total === sections.length
          ? 1
          : countPages(await renderer.render({ html: alone, footerLeft: footer }));
    }
    out.push({ code: mark[1]!, stated: Number(mark[2]), pages });
  }
  return out;
}

export function measureForm(
  renderer: PageMaker,
  kit: KitDefinition,
  branding: Branding,
  form: FormDefinition,
): Promise<FormFit | null> {
  const data = sampleData(kit, form);
  return fitOf(renderer, kit.footer, {
    layout: form.layout ?? {},
    html: (density) =>
      renderKitHtml(
        { kit, branding, fontCss: renderer.fontCss },
        {
          title: form.code,
          forms: [
            {
              form: density ? { ...form, layout: { ...form.layout, ...density } } : form,
              data,
              marks: {},
              inFull: new Set(fullAskedBy(form)),
              stamp: '000000000000',
            },
          ],
        },
      ),
  });
}

/** The cover sheet, with every form of the kit on its index. */
export function measureCover(
  renderer: PageMaker,
  kit: KitDefinition,
  branding: Branding,
  forms: readonly FormDefinition[],
): Promise<FormFit | null> {
  const data = sampleData(kit, kit.cover);
  const index: IndexEntry[] = forms.map((f) => ({
    code: f.code,
    title: f.title,
    applicability: f.applicability,
    applies: 'applies',
    done: false,
  }));
  return fitOf(renderer, kit.footer, {
    layout: kit.cover.layout ?? {},
    html: (density) => {
      const cover = density
        ? { ...kit.cover, layout: { ...kit.cover.layout, ...density } }
        : kit.cover;
      return renderKitHtml(
        { kit: { ...kit, cover }, branding, fontCss: renderer.fontCss },
        { title: kit.cover.title, cover: { data, index }, forms: [] },
      );
    },
  });
}

/** Whether a measured form fills no more pages than it says. */
export const fits = (fit: FormFit): boolean => fit.pages <= fit.stated;
