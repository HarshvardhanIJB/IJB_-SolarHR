import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, it } from 'vitest';
import plugin from './design-rules.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

const rule = plugin.rules!['no-raw-design-values']!;

tester.run('no-raw-design-values', rule, {
  valid: [
    { code: `const a = <div className="bg-surface text-text-2 border-border" />;` },
    { code: `const a = <motion.div transition={usePreset('smooth')} />;` },
    { code: `const s = { delay: i * 0.03, ...spring };` },
    { code: `const t = 'Bill #A-20931';` },
    { code: `const a = <p className="text-positive-ink bg-tint-3/14">ok</p>;` },
    { code: `const id = 'sp-data-table';` },
  ],
  invalid: [
    {
      code: `const a = <div style={{ color: '#ff0000' }} />;`,
      errors: [{ messageId: 'rawColor' }],
    },
    { code: `const c = 'rgba(0,0,0,.5)';`, errors: [{ messageId: 'rawColor' }] },
    { code: `const a = <div className="bg-[#123456]" />;`, errors: [{ messageId: 'rawColor' }] },
    { code: `const a = <div className="text-red-500" />;`, errors: [{ messageId: 'twColor' }] },
    { code: `const a = <div className="bg-white" />;`, errors: [{ messageId: 'twColor' }] },
    {
      code: `const a = <div className="transition duration-300" />;`,
      errors: [{ messageId: 'twTiming' }],
    },
    {
      code: 'const a = <div className={`delay-[40ms] ${x}`} />;',
      errors: [{ messageId: 'twTiming' }],
    },
    {
      code: `const a = <motion.div transition={{ duration: 0.4 }} />;`,
      errors: [{ messageId: 'jsTiming' }],
    },
    {
      code: `const s = { type: 'spring', stiffness: 400, damping: 20 };`,
      errors: [{ messageId: 'jsTiming' }, { messageId: 'jsTiming' }],
    },
    {
      code: `const a = <div style={{ transition: 'opacity .2s' }} />;`,
      errors: [{ messageId: 'styleTiming' }],
    },
  ],
});
