import { describe, expect, it } from 'vitest';
import { formatDate, formatRupees, maskText, TemplateError, type MergeField } from './fields';
import { validateTemplateHtml } from './html';
import { hashMergeData, mergeTemplate, validateTemplateDefinition } from './merge';

const fields: MergeField[] = [
  { key: 'name', label: 'Name', type: 'text', required: true, sensitive: false },
  { key: 'pay', label: 'Pay', type: 'money', required: true, sensitive: true },
  {
    key: 'since',
    label: 'Since',
    type: 'date',
    format: 'dd MMM yyyy',
    required: false,
    sensitive: false,
  },
  { key: 'notes', label: 'Notes', type: 'multiline', required: false, sensitive: false },
];
const body = '<p>Dear {{name}},</p><p>{{pay}} from {{since}}</p><p>{{notes}}</p>';

describe('formatting', () => {
  it('prints integer paise as Indian rupees without floating point', () => {
    expect(formatRupees(123456789n)).toBe('₹12,34,567.89');
    expect(formatRupees(5n)).toBe('₹0.05');
    expect(formatRupees(100000000000000n)).toBe('₹10,00,00,00,00,000.00');
    expect(formatRupees(-250n)).toBe('-₹2.50');
  });
  it('writes dates in the declared format only', () => {
    expect(formatDate('2026-04-01', 'dd MMM yyyy')).toBe('01 Apr 2026');
    expect(formatDate('2026-04-01', 'd MMMM yyyy')).toBe('1 April 2026');
    expect(formatDate('2026-04-01', 'dd/MM/yyyy')).toBe('01/04/2026');
  });
  it('masks all but the last four characters', () => {
    expect(maskText('ABCDE1234F')).toBe('XXXXXX234F');
  });
});

describe('template body validation', () => {
  const bad = (html: string) => () => validateTemplateHtml(html);
  it('accepts the restricted subset with placeholders in text', () => {
    expect(
      validateTemplateHtml('<p class="muted">Hi {{name}} {{@letterNumber}}</p>').placeholders,
    ).toEqual(['name', '@letterNumber']);
  });
  it.each([
    ['script tag', '<script>alert(1)</script>'],
    ['event handler', '<p onclick="x()">a</p>'],
    ['image', '<img src="http://evil.example/x.png">'],
    ['link', '<a href="http://evil.example">x</a>'],
    ['iframe', '<iframe src="x"></iframe>'],
    ['style tag', '<style>p{background:url(http://e/x)}</style>'],
    ['css url', '<p style="background:url(http://e/x)">a</p>'],
    ['css import', '<p style="@import x">a</p>'],
    ['unknown class', '<p class="x-evil">a</p>'],
    ['placeholder in tag', '<p class="{{name}}">a</p>'],
    ['comment', '<!-- hi --><p>a</p>'],
    ['unclosed', '<p>a'],
    ['stray bracket', '<p>a < b</p>'],
    ['half placeholder', '<p>{{name</p>'],
  ])('rejects %s', (_label, html) => {
    expect(bad(html)).toThrow(TemplateError);
  });
});

describe('safe merge', () => {
  const template = { subject: 'Hello {{name}}', bodyHtml: body, fields };
  it('escapes values and never re-evaluates them', () => {
    const merged = mergeTemplate(
      template,
      { name: '<script>alert(1)</script>{{pay}}', pay: 100n },
      { reveal: true },
    );
    expect(merged.bodyHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;{{pay}}');
    expect(merged.bodyHtml).not.toContain('<script');
    expect(merged.bodyHtml).toContain('₹1.00');
  });
  it('turns line breaks of multiline fields into <br> after escaping', () => {
    const merged = mergeTemplate(template, { name: 'A', pay: 1n, notes: 'one\n<b>two</b>' });
    expect(merged.bodyHtml).toContain('one<br>&lt;b&gt;two&lt;/b&gt;');
  });
  it('masks sensitive fields unless revealed', () => {
    expect(mergeTemplate(template, { name: 'A', pay: 123456n }).bodyHtml).toContain('₹XXXXXX');
    expect(
      mergeTemplate(template, { name: 'A', pay: 123456n }, { reveal: true }).bodyHtml,
    ).toContain('₹1,234.56');
  });
  it('reports missing, extra and badly typed fields by name', () => {
    const code = (data: Record<string, never>) => {
      try {
        mergeTemplate(template, data);
      } catch (error) {
        return [(error as TemplateError).code, (error as TemplateError).fields];
      }
      return undefined;
    };
    expect(code({ name: 'A' } as never)).toEqual(['errors.templates.missingField', ['pay']]);
    expect(code({ name: 'A', pay: 1n, secret: 'x' } as never)).toEqual([
      'errors.templates.extraField',
      ['secret'],
    ]);
    expect(code({ name: 'A', pay: 12.5 } as never)).toEqual([
      'errors.templates.invalidField',
      ['pay'],
    ]);
    expect(code({ name: 'A', pay: 1n, since: '2026-02-30' } as never)).toEqual([
      'errors.templates.invalidField',
      ['since'],
    ]);
  });
  it('refuses placeholders for fields that are not declared, and declared fields that are unused', () => {
    expect(() =>
      validateTemplateDefinition({
        bodyHtml: '<p>{{name}} {{pay}} {{since}} {{notes}} {{ghost}}</p>',
        fields,
      }),
    ).toThrow(/undeclaredField/);
    expect(() => validateTemplateDefinition({ bodyHtml: '<p>{{name}}</p>', fields })).toThrow(
      /unusedField/,
    );
    expect(() =>
      validateTemplateDefinition({
        bodyHtml: '<p>{{@secret}} {{name}} {{pay}} {{since}} {{notes}}</p>',
        fields,
      }),
    ).toThrow(/undeclaredField/);
  });
  it('requires an explicit format on date fields', () => {
    expect(() =>
      validateTemplateDefinition({
        bodyHtml: '<p>{{d}}</p>',
        fields: [
          { key: 'd', label: 'D', type: 'date', required: true, sensitive: false } as MergeField,
        ],
      }),
    ).toThrow(TemplateError);
  });
  it('hashes merge data with a key, deterministically and independent of key order', () => {
    const a = hashMergeData({ b: 1n, a: 'x' }, 'k1');
    expect(a).toBe(hashMergeData({ a: 'x', b: 1n }, 'k1'));
    expect(a).not.toBe(hashMergeData({ a: 'x', b: 2n }, 'k1'));
    expect(a).not.toBe(hashMergeData({ a: 'x', b: 1n }, 'k2'));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});
