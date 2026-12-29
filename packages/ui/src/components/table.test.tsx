import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { overflows } from '../lib/table-box';
import {
  Table,
  TableBody,
  TableCell,
  TableFoot,
  TableHead,
  TableHeaderCell,
  TableRow,
  type TableProps,
} from './table';

const render = (props: Partial<TableProps> = {}) =>
  renderToStaticMarkup(
    <Table label="Cost by department" data-testid="cost" {...props}>
      <TableHead>
        <TableRow>
          <TableHeaderCell>Department</TableHeaderCell>
          <TableHeaderCell align="right" width="120px">
            Net pay
          </TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        <TableRow selected>
          <TableCell header>Projects</TableCell>
          <TableCell align="right">100</TableCell>
        </TableRow>
      </TableBody>
      <TableFoot>
        <TableRow>
          <TableCell header>Total</TableCell>
          <TableCell align="right">100</TableCell>
        </TableRow>
      </TableFoot>
    </Table>,
  );

/** The opening tags of one element. */
const tags = (html: string, name: string) => html.match(new RegExp(`<${name}[ >][^>]*`, 'g')) ?? [];

describe('Table', () => {
  it('names the table and passes attributes to it', () => {
    const [table] = tags(render(), 'table');
    expect(table).toContain('aria-label="Cost by department"');
    expect(table).toContain('data-testid="cost"');
  });

  it('scopes column and row headers', () => {
    const scopes = tags(render(), 'th').map((tag) => /scope="(\w+)"/.exec(tag)?.[1]);
    expect(scopes).toEqual(['col', 'col', 'row', 'row']);
  });

  it('sets right-aligned cells in tabular figures, and only those', () => {
    const html = render();
    const isNumber = (tag: string) => /class="[^"]*\bnum text-right\b/.test(tag);
    expect(tags(html, 'td').map(isNumber)).toEqual([true, true]);
    expect(tags(html, 'th').map(isNumber)).toEqual([false, true, false, false]);
  });

  it('keeps the totals row in the foot, in weight 600', () => {
    const foot = /<tfoot.*<\/tfoot>/s.exec(render())?.[0] ?? '';
    expect(foot).toContain('Total');
    expect(tags(foot, 'tr')).toHaveLength(1);
    expect(tags(foot, 'td')[0]).toContain('font-semibold');
  });

  it('pins the first column only when asked', () => {
    expect(render()).not.toContain('first:sticky');
    expect(render({ pinFirstColumn: true })).toContain('first:sticky');
  });

  it('wraps a long row header in the pinned column, and only there', () => {
    expect(render()).not.toContain('max-w-[calc(min(40vw,18rem)-28px)]');
    const html = render({ pinFirstColumn: true });
    expect(html.match(/max-w-\[calc\(min\(40vw,18rem\)-28px\)\]/g)).toHaveLength(2);
  });

  it('is a Tab stop only when there is something to scroll', () => {
    const box = { scrollWidth: 800, clientWidth: 800, scrollHeight: 400, clientHeight: 400 };
    expect(overflows(box)).toBe(false);
    expect(overflows({ ...box, scrollWidth: 801 })).toBe(false);
    expect(overflows({ ...box, scrollWidth: 900 })).toBe(true);
    expect(overflows({ ...box, scrollHeight: 900 })).toBe(true);
    expect(render()).not.toContain('tabindex');
  });
});
