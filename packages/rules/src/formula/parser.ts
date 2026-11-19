import { RulesError } from '../errors';
import { MAX_PAISE, parseDecimal, rational } from '../rational';
import {
  DEFAULT_LIMITS,
  diagnostic,
  type BinaryOp,
  type FormulaDiagnostic,
  type FormulaErrorCode,
  type FormulaLimits,
  type Node,
  type Span,
} from './ast';

/*
 * Grammar (lowest precedence first). Hand-written lexer and recursive-descent parser.
 *
 *   expr     := or
 *   or       := and ("or" and)*
 *   and      := not ("and" not)*
 *   not      := "not" not | compare
 *   compare  := sum (("=="|"!="|"<"|"<="|">"|">=") sum | "in" "[" [expr ("," expr)*] "]")?
 *   sum      := product (("+"|"-") product)*
 *   product  := unary (("*"|"/") unary)*
 *   unary    := "-" unary | primary
 *   primary  := NUMBER ["%"] | "₹" MONEY | STRING | "true" | "false"
 *             | IDENT "(" [expr ("," expr)*] ")"      function call
 *             | IDENT "." IDENT                        rule lookup: pack.field
 *             | IDENT                                  component or context variable
 *             | "(" expr ")"
 *
 *   NUMBER   := digits ["." digits]          (≤ 30 integer, ≤ 12 fraction digits; exact)
 *   MONEY    := digits ["." d [d]]           after ₹; rupees with up to 2 paise digits
 *   STRING   := '"' chars '"'                (escapes \" and \\; ≤ 200 chars; one line)
 *   IDENT    := [A-Za-z_][A-Za-z0-9_]*       (≤ 64 chars; case-sensitive)
 */

const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'true', 'false']);
const SYMBOLS = [
  '==',
  '!=',
  '<=',
  '>=',
  '<',
  '>',
  '+',
  '-',
  '*',
  '/',
  '(',
  ')',
  '[',
  ']',
  ',',
  '.',
] as const;
type Sym = (typeof SYMBOLS)[number];
const COMPARE: ReadonlySet<string> = new Set(['==', '!=', '<', '<=', '>', '>=']);
const HINTS: Record<string, string> = {
  '=': 'Use == to compare.',
  '&': 'Use "and".',
  '|': 'Use "or".',
  '!': 'Use "not" or !=.',
  '%': '% may only follow a number, as in 12%.',
  "'": 'Text uses double quotes.',
};

interface Token {
  readonly k: 'num' | 'money' | 'str' | 'ident' | 'sym' | 'eof';
  readonly text: string;
  readonly pct: boolean;
  readonly start: number;
  readonly end: number;
}

class Fail extends Error {
  constructor(
    readonly code: FormulaErrorCode,
    message: string,
    readonly span: Span,
    readonly params: Record<string, string | number> = {},
  ) {
    super(message);
  }
}

const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';
const isIdentStart = (c: string | undefined) =>
  c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_');
const isIdentPart = (c: string | undefined) => isIdentStart(c) || isDigit(c);

function lex(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const push = (k: Token['k'], text: string, start: number, pct = false) =>
    tokens.push({ k, text, pct, start, end: i });
  const digits = () => {
    const s = i;
    while (isDigit(src[i])) i++;
    return src.slice(s, i);
  };
  while (i < src.length) {
    const c = src[i];
    const start = i;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }
    if (isDigit(c)) {
      const intPart = digits();
      let frac = '';
      if (src[i] === '.' && isDigit(src[i + 1])) {
        i++;
        frac = digits();
      }
      if (isIdentPart(src[i]) || src[i] === '.') {
        throw new Fail('INVALID_NUMBER', 'Malformed number.', { start, end: i + 1 });
      }
      if (intPart.length > 30 || frac.length > 12) {
        throw new Fail('INVALID_NUMBER', 'Number has too many digits.', { start, end: i });
      }
      let pct = false;
      if (src[i] === '%') {
        i++;
        pct = true;
      }
      push('num', frac ? `${intPart}.${frac}` : intPart, start, pct);
      continue;
    }
    if (c === '₹') {
      i++;
      if (!isDigit(src[i]))
        throw new Fail('INVALID_NUMBER', 'Expected an amount after ₹.', { start, end: i });
      const intPart = digits();
      let frac = '';
      if (src[i] === '.' && isDigit(src[i + 1])) {
        i++;
        frac = digits();
      }
      if (
        isIdentPart(src[i]) ||
        src[i] === '.' ||
        src[i] === '%' ||
        frac.length > 2 ||
        intPart.length > 17
      ) {
        throw new Fail(
          'INVALID_NUMBER',
          'Money is rupees with at most 2 paise digits, as in ₹1500.50.',
          {
            start,
            end: i + 1,
          },
        );
      }
      push('money', `${intPart}${frac.padEnd(2, '0')}`, start);
      continue;
    }
    if (c === '"') {
      i++;
      let value = '';
      for (;;) {
        const ch = src[i];
        if (ch === undefined || ch === '\n' || ch === '\r') {
          throw new Fail('UNTERMINATED_STRING', 'Text is missing its closing quote.', {
            start,
            end: i,
          });
        }
        if (ch === '"') {
          i++;
          break;
        }
        if (ch === '\\') {
          const next = src[i + 1];
          if (next !== '"' && next !== '\\') {
            throw new Fail('SYNTAX', 'Only \\" and \\\\ escapes are allowed.', {
              start: i,
              end: i + 2,
            });
          }
          value += next;
          i += 2;
        } else {
          value += ch;
          i++;
        }
        if (value.length > 200)
          throw new Fail('SYNTAX', 'Text is longer than 200 characters.', { start, end: i });
      }
      push('str', value, start);
      continue;
    }
    if (isIdentStart(c)) {
      while (isIdentPart(src[i])) i++;
      if (i - start > 64)
        throw new Fail('SYNTAX', 'Name is longer than 64 characters.', { start, end: i });
      push('ident', src.slice(start, i), start);
      continue;
    }
    const sym = SYMBOLS.find((s) => src.startsWith(s, i));
    if (sym) {
      i += sym.length;
      push('sym', sym, start);
      continue;
    }
    const shown = c ?? '';
    throw new Fail(
      'SYNTAX',
      `Unexpected character "${shown}". ${HINTS[shown] ?? ''}`.trim(),
      {
        start,
        end: start + 1,
      },
      { char: shown },
    );
  }
  tokens.push({ k: 'eof', text: '', pct: false, start: src.length, end: src.length });
  return tokens;
}

class Parser {
  private pos = 0;
  private nesting = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly limits: FormulaLimits,
  ) {}

  private get tok(): Token {
    return this.tokens[this.pos] ?? (this.tokens[this.tokens.length - 1] as Token);
  }
  private next(): Token {
    const t = this.tok;
    if (t.k !== 'eof') this.pos++;
    return t;
  }
  private isSym(s: Sym): boolean {
    return this.tok.k === 'sym' && this.tok.text === s;
  }
  private isWord(w: string): boolean {
    return this.tok.k === 'ident' && this.tok.text === w;
  }
  private expectSym(s: Sym, what: string): Token {
    if (!this.isSym(s)) throw this.unexpected(what);
    return this.next();
  }
  private unexpected(expected: string): Fail {
    const t = this.tok;
    const found = t.k === 'eof' ? 'end of formula' : `"${t.text}"`;
    return new Fail(
      'SYNTAX',
      `Expected ${expected} but found ${found}.`,
      { start: t.start, end: Math.max(t.end, t.start + 1) },
      {
        expected,
      },
    );
  }
  private enter(span: Span): void {
    if (++this.nesting > this.limits.maxDepth) {
      throw new Fail(
        'TOO_DEEP',
        `Formula is nested deeper than ${this.limits.maxDepth} levels.`,
        span,
      );
    }
  }
  private leave(): void {
    this.nesting--;
  }
  private checkDepth(depth: number, span: Span): number {
    if (depth > this.limits.maxDepth) {
      throw new Fail(
        'TOO_DEEP',
        `Formula is nested deeper than ${this.limits.maxDepth} levels.`,
        span,
      );
    }
    return depth;
  }
  private binary(op: BinaryOp, left: Node, right: Node): Node {
    const span = { start: left.span.start, end: right.span.end };
    return {
      type: 'binary',
      op,
      left,
      right,
      span,
      depth: this.checkDepth(1 + Math.max(left.depth, right.depth), span),
    };
  }

  parse(): Node {
    const node = this.or();
    if (this.tok.k !== 'eof') throw this.unexpected('an operator or end of formula');
    return node;
  }

  private or(): Node {
    let left = this.and();
    while (this.isWord('or')) {
      this.next();
      left = this.binary('or', left, this.and());
    }
    return left;
  }

  private and(): Node {
    let left = this.not();
    while (this.isWord('and')) {
      this.next();
      left = this.binary('and', left, this.not());
    }
    return left;
  }

  private not(): Node {
    if (this.isWord('not')) {
      const t = this.next();
      this.enter(t);
      const arg = this.not();
      this.leave();
      const span = { start: t.start, end: arg.span.end };
      return { type: 'unary', op: 'not', arg, span, depth: this.checkDepth(arg.depth + 1, span) };
    }
    return this.compare();
  }

  private compare(): Node {
    const left = this.sum();
    if (this.tok.k === 'sym' && COMPARE.has(this.tok.text)) {
      const op = this.next().text as BinaryOp;
      const node = this.binary(op, left, this.sum());
      if ((this.tok.k === 'sym' && COMPARE.has(this.tok.text)) || this.isWord('in')) {
        throw new Fail('SYNTAX', 'Comparisons cannot be chained; join them with "and".', this.tok);
      }
      return node;
    }
    if (this.isWord('in')) {
      this.next();
      const open = this.expectSym('[', '"[" to start a list');
      this.enter(open);
      const items: Node[] = [];
      if (!this.isSym(']')) {
        for (;;) {
          items.push(this.or());
          if (items.length > this.limits.maxItems) {
            throw new Fail(
              'TOO_MANY_ITEMS',
              `A list may have at most ${this.limits.maxItems} items.`,
              open,
            );
          }
          if (!this.isSym(',')) break;
          this.next();
        }
      }
      const close = this.expectSym(']', '"," or "]"');
      this.leave();
      const span = { start: left.span.start, end: close.end };
      const depth = 1 + Math.max(left.depth, ...items.map((n) => n.depth));
      return { type: 'in', value: left, items, span, depth: this.checkDepth(depth, span) };
    }
    return left;
  }

  private sum(): Node {
    let left = this.product();
    while (this.isSym('+') || this.isSym('-')) {
      const op = this.next().text as '+' | '-';
      left = this.binary(op, left, this.product());
    }
    return left;
  }

  private product(): Node {
    let left = this.unary();
    while (this.isSym('*') || this.isSym('/')) {
      const op = this.next().text as '*' | '/';
      left = this.binary(op, left, this.unary());
    }
    return left;
  }

  private unary(): Node {
    if (this.isSym('-')) {
      const t = this.next();
      this.enter(t);
      const arg = this.unary();
      this.leave();
      const span = { start: t.start, end: arg.span.end };
      return { type: 'unary', op: '-', arg, span, depth: this.checkDepth(arg.depth + 1, span) };
    }
    return this.primary();
  }

  private primary(): Node {
    const t = this.tok;
    const span = { start: t.start, end: t.end };
    switch (t.k) {
      case 'num': {
        this.next();
        const value = parseDecimal(t.text, 30, 12);
        return {
          type: 'number',
          value: t.pct ? rational(value.n, value.d * 100n) : value,
          pct: t.pct,
          span,
          depth: 0,
        };
      }
      case 'money': {
        this.next();
        const paise = BigInt(t.text);
        if (paise > MAX_PAISE) throw new Fail('INVALID_NUMBER', 'Amount is too large.', span);
        return { type: 'money', paise, span, depth: 0 };
      }
      case 'str':
        this.next();
        return { type: 'text', value: t.text, span, depth: 0 };
      case 'ident':
        return this.identifier(t);
      case 'sym':
        if (t.text === '(') {
          this.next();
          this.enter(t);
          const inner = this.or();
          this.leave();
          this.expectSym(')', '")"');
          return inner;
        }
        throw this.unexpected('a value');
      case 'eof':
        throw this.unexpected('a value');
    }
  }

  private identifier(t: Token): Node {
    if (t.text === 'true' || t.text === 'false') {
      this.next();
      return { type: 'boolean', value: t.text === 'true', span: t, depth: 0 };
    }
    if (KEYWORDS.has(t.text)) throw this.unexpected('a value');
    this.next();
    if (this.isSym('(')) {
      const open = this.next();
      this.enter(open);
      const args: Node[] = [];
      if (!this.isSym(')')) {
        for (;;) {
          args.push(this.or());
          if (args.length > this.limits.maxItems) {
            throw new Fail(
              'TOO_MANY_ITEMS',
              `A call may have at most ${this.limits.maxItems} arguments.`,
              open,
            );
          }
          if (!this.isSym(',')) break;
          this.next();
        }
      }
      const close = this.expectSym(')', '"," or ")"');
      this.leave();
      const span = { start: t.start, end: close.end };
      const depth = 1 + Math.max(0, ...args.map((a) => a.depth));
      return {
        type: 'call',
        name: t.text,
        nameSpan: { start: t.start, end: t.end },
        args,
        span,
        depth: this.checkDepth(depth, span),
      };
    }
    if (this.isSym('.')) {
      this.next();
      const field = this.tok;
      if (field.k !== 'ident' || KEYWORDS.has(field.text))
        throw this.unexpected('a rule field name after "."');
      this.next();
      if (this.isSym('.'))
        throw new Fail('SYNTAX', 'Rule references have the form pack.field.', this.tok);
      return {
        type: 'rule',
        pack: t.text,
        field: field.text,
        span: { start: t.start, end: field.end },
        depth: 0,
      };
    }
    return { type: 'ref', name: t.text, span: { start: t.start, end: t.end }, depth: 0 };
  }
}

export type ParseResult = { ok: true; ast: Node } | { ok: false; diagnostic: FormulaDiagnostic };

/** Parse formula source into an AST, or a single positioned diagnostic. Never throws for bad input. */
export function parseFormula(source: string, limits: FormulaLimits = DEFAULT_LIMITS): ParseResult {
  if (typeof source !== 'string') {
    return {
      ok: false,
      diagnostic: diagnostic('', 'SYNTAX', 'Formula must be text.', { start: 0, end: 0 }),
    };
  }
  if (source.length > limits.maxLength) {
    return {
      ok: false,
      diagnostic: diagnostic(
        source,
        'TOO_LONG',
        `Formula is longer than ${limits.maxLength} characters.`,
        {
          start: limits.maxLength,
          end: source.length,
        },
        { max: limits.maxLength },
      ),
    };
  }
  try {
    return { ok: true, ast: new Parser(lex(source), limits).parse() };
  } catch (error) {
    if (error instanceof Fail) {
      return {
        ok: false,
        diagnostic: diagnostic(source, error.code, error.message, error.span, error.params),
      };
    }
    if (error instanceof RulesError) {
      return {
        ok: false,
        diagnostic: diagnostic(source, 'INVALID_NUMBER', error.message, {
          start: 0,
          end: source.length,
        }),
      };
    }
    throw error;
  }
}
