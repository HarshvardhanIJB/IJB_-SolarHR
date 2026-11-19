import { TemplateError } from './fields';

/*
 * Template bodies are a small, restricted subset of HTML. The validator rejects (never silently
 * strips) anything outside it: scripts, event handlers, remote resources, forms, frames, images,
 * links, CSS that can fetch. Merge placeholders (`{{field}}`) may appear in text only, never
 * inside a tag, so a value can never become markup.
 */

const ALLOWED_TAGS = new Set([
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'strong',
  'b',
  'em',
  'i',
  'u',
  'small',
  'span',
  'div',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'blockquote',
  'section',
]);
const VOID_TAGS = new Set(['br', 'hr']);
const ALLOWED_ATTRIBUTES = new Set(['class', 'style', 'colspan', 'rowspan']);
const PLACEHOLDER = /\{\{\s*(@?[A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Classes the print stylesheet defines; templates may use these only. */
export const TEMPLATE_CLASSES = [
  'subject',
  'muted',
  'right',
  'center',
  'keep-together',
  'page-break',
  'signature-area',
  'signature-line',
  'details',
  'label',
  'amount',
] as const;

function checkStyle(value: string): void {
  const lowered = value.toLowerCase();
  if (
    /url\s*\(|@import|expression\s*\(|behavior|-moz-binding|javascript:/.test(lowered) ||
    lowered.includes('\\') ||
    /[<>{}]/.test(value) ||
    !/^[\w\s:;,.%#()\-"']*$/.test(value)
  ) {
    throw new TemplateError('errors.templates.unsafeStyle');
  }
}

export interface ParsedBody {
  /** Placeholder names used in the body, e.g. `candidateName`, `@letterNumber`. */
  placeholders: string[];
}

/** Validates a template body; throws a TemplateError describing the first problem. */
export function validateTemplateHtml(html: string): ParsedBody {
  if (html.length > 200_000) throw new TemplateError('errors.templates.tooLarge');
  const stack: string[] = [];
  let index = 0;
  const tag = /<\/?[^>]*>|<[^>]*$/y;
  const found = new Set<string>();

  const checkText = (text: string) => {
    if (/[<>]/.test(text)) throw new TemplateError('errors.templates.badMarkup');
    const leftover = text.replace(PLACEHOLDER, (_m, name: string) => {
      found.add(name);
      return '';
    });
    if (leftover.includes('{{') || leftover.includes('}}')) {
      throw new TemplateError('errors.templates.badPlaceholder');
    }
  };

  while (index < html.length) {
    const next = html.indexOf('<', index);
    if (next === -1) {
      checkText(html.slice(index));
      break;
    }
    checkText(html.slice(index, next));
    tag.lastIndex = next;
    const match = tag.exec(html);
    if (!match || !match[0].endsWith('>')) throw new TemplateError('errors.templates.badMarkup');
    const raw = match[0];
    index = next + raw.length;
    if (/^<(!|\?)/.test(raw)) throw new TemplateError('errors.templates.badMarkup');
    const parsed = /^<(\/?)([A-Za-z][A-Za-z0-9]*)([^>]*?)(\/?)>$/.exec(raw);
    if (!parsed) throw new TemplateError('errors.templates.badMarkup');
    const [, closing, rawName, attributes, selfClosing] = parsed as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    const name = rawName.toLowerCase();
    if (!ALLOWED_TAGS.has(name)) throw new TemplateError('errors.templates.tagNotAllowed', [name]);
    if (closing) {
      if (attributes.trim() || stack.pop() !== name)
        throw new TemplateError('errors.templates.badMarkup');
      continue;
    }
    if (attributes.includes('{{')) throw new TemplateError('errors.templates.placeholderInTag');
    const attributePattern = /\s+([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/gy;
    let consumed = 0;
    let attribute: RegExpExecArray | null;
    while ((attribute = attributePattern.exec(attributes)) !== null) {
      consumed = attributePattern.lastIndex;
      const attrName = attribute[1]!.toLowerCase();
      const attrValue = attribute[2] ?? attribute[3] ?? '';
      if (!ALLOWED_ATTRIBUTES.has(attrName)) {
        throw new TemplateError('errors.templates.attributeNotAllowed', [attrName]);
      }
      if (attrName === 'style') checkStyle(attrValue);
      if (attrName === 'class') {
        for (const cls of attrValue.split(/\s+/).filter(Boolean)) {
          if (!(TEMPLATE_CLASSES as readonly string[]).includes(cls)) {
            throw new TemplateError('errors.templates.classNotAllowed', [cls]);
          }
        }
      }
      if ((attrName === 'colspan' || attrName === 'rowspan') && !/^\d{1,2}$/.test(attrValue)) {
        throw new TemplateError('errors.templates.badMarkup');
      }
    }
    if (attributes.slice(consumed).trim()) throw new TemplateError('errors.templates.badMarkup');
    if (!VOID_TAGS.has(name) && !selfClosing) stack.push(name);
  }
  if (stack.length > 0) throw new TemplateError('errors.templates.badMarkup');
  return { placeholders: [...found] };
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export { PLACEHOLDER as PLACEHOLDER_PATTERN };
