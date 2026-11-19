/**
 * ESLint plugin: keeps feature code on the design system.
 *
 * `solarhr-design/no-raw-design-values` flags, outside packages/ui:
 *  - raw colour values in strings, templates and JSX text (#hex, rgb(), hsl(), oklch(), …)
 *  - Tailwind arbitrary colours (bg-[#…], text-[rgb(…)]) and default-palette colours (bg-red-500)
 *  - Tailwind timing utilities (duration-*, delay-*, ease-[…], animate-[…])
 *  - hand-written Motion/CSS timing: numeric `duration`, `delay`, `stiffness`, `damping`, `mass`,
 *    `bounce`, `repeatDelay` literals, and `transition` / `animation*` in style objects
 * Use tokens (bg-surface, text-text-2 …) and presets (usePreset('smooth'), springs, timings).
 */

const COLOR_FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
const HEX = /(^|[^\w&])#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![\w-])/i;
const TW_ARBITRARY_COLOR =
  /\b(?:bg|text|border(?:-[trblxy])?|ring|ring-offset|fill|stroke|from|via|to|outline|shadow|decoration|divide|accent|caret|placeholder)-\[(?:#|rgb|hsl|oklch|color)/i;
const TW_PALETTE =
  /\b(?:bg|text|border|ring|fill|stroke|from|via|to|outline|decoration|divide)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\d{2,3})?\b/;
const TW_TIMING = /(?:^|[\s:"'`])(?:duration|delay)-(?:\d+|\[)|(?:^|[\s:"'`])(?:ease|animate)-\[/;
const TIMING_KEYS = new Set([
  'duration',
  'delay',
  'stiffness',
  'damping',
  'mass',
  'bounce',
  'repeatDelay',
  'velocity',
  'restDelta',
]);
const STYLE_TIMING_KEYS = new Set([
  'transition',
  'transitionDuration',
  'transitionDelay',
  'transitionTimingFunction',
  'animation',
  'animationDuration',
  'animationDelay',
  'animationTimingFunction',
]);

function checkText(context, node, text) {
  if (typeof text !== 'string' || text.length === 0) return;
  if (HEX.test(text) || COLOR_FN.test(text)) {
    context.report({ node, messageId: 'rawColor' });
    return;
  }
  if (TW_ARBITRARY_COLOR.test(text) || TW_PALETTE.test(text)) {
    context.report({ node, messageId: 'twColor' });
    return;
  }
  if (TW_TIMING.test(text)) context.report({ node, messageId: 'twTiming' });
}

function keyName(prop) {
  if (!prop || prop.type !== 'Property') return null;
  if (prop.key.type === 'Identifier') return prop.key.name;
  if (prop.key.type === 'Literal') return String(prop.key.value);
  return null;
}

function isNumberLiteral(node) {
  return (
    (node.type === 'Literal' && typeof node.value === 'number') ||
    (node.type === 'UnaryExpression' &&
      node.argument.type === 'Literal' &&
      typeof node.argument.value === 'number')
  );
}

/** True when the object literal sits in a JSX `style={{…}}` attribute. */
function inStyleAttribute(obj) {
  const parent = obj.parent;
  return (
    parent?.type === 'JSXExpressionContainer' &&
    parent.parent?.type === 'JSXAttribute' &&
    parent.parent.name?.name === 'style'
  );
}

/** @type {import('eslint').Rule.RuleModule} */
const noRawDesignValues = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow raw colours and ad-hoc animation timing outside @solarhr/ui' },
    messages: {
      rawColor:
        'Raw colour value. Use a design token class (bg-surface, text-text-2, border-border, …).',
      twColor:
        'Tailwind palette or arbitrary colour. Use a semantic token (accent, positive, warning, negative, tint-1…8).',
      twTiming: 'Ad-hoc animation timing class. Use a motion primitive or preset from @solarhr/ui.',
      jsTiming:
        'Hand-written animation timing ({{key}}). Use usePreset(…) / springs / timings from @solarhr/ui.',
      styleTiming: 'Inline {{key}} in style. Use a motion primitive or preset from @solarhr/ui.',
    },
    schema: [],
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value === 'string') checkText(context, node, node.value);
      },
      TemplateElement(node) {
        checkText(context, node, node.value.cooked ?? node.value.raw);
      },
      JSXText(node) {
        checkText(context, node, node.value);
      },
      Property(node) {
        const key = keyName(node);
        if (!key) return;
        if (TIMING_KEYS.has(key) && isNumberLiteral(node.value)) {
          context.report({ node, messageId: 'jsTiming', data: { key } });
        }
        if (
          STYLE_TIMING_KEYS.has(key) &&
          node.parent?.type === 'ObjectExpression' &&
          inStyleAttribute(node.parent)
        ) {
          context.report({ node, messageId: 'styleTiming', data: { key } });
        }
      },
    };
  },
};

const plugin = {
  meta: { name: 'solarhr-design', version: '1.0.0' },
  rules: { 'no-raw-design-values': noRawDesignValues },
};

export default plugin;
