import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listFields, listTriggers } from '@solarhr/module-automation';
import messages from '../../../messages/en/automation.json';

/*
 * Every trigger, settable field, refusal and skip reason the module can produce has words. The keys
 * the screens build from data are the ones a type check cannot follow.
 */

const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/automation/src');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [readFileSync(path, 'utf8')] : [];
  });
}

const key = (name: string) => name.replace(/\./g, '_');

describe('automation messages', () => {
  const text = sources(moduleSrc).join('\n');

  it('names every trigger, in the list and in a rule’s sentence', () => {
    for (const trigger of listTriggers()) {
      expect(messages.triggers, trigger.key).toHaveProperty(key(trigger.key));
      if (trigger.key !== 'schedule') {
        expect(messages.sentences, trigger.key).toHaveProperty(key(trigger.key));
      }
    }
  });

  it('names every field a rule may set', () => {
    for (const field of listFields()) {
      expect(messages.settable, field.key).toHaveProperty(key(field.key));
    }
  });

  it('has words for every refusal', () => {
    const codes = [
      ...[...text.matchAll(/'errors\.(automation\.[A-Za-z_.]+)'/g)].map((m) => m[1]!),
      ...[...text.matchAll(/invalid\('([A-Za-z]+)'\)/g)].map((m) => `automation.${m[1]}`),
    ];
    // Said by the rule screen's own "problems", or never shown to a person.
    const elsewhere = new Set(['automation.ownerLostAccess', 'automation.noVersion']);
    for (const code of new Set(codes)) {
      if (!elsewhere.has(code)) expect(messages.errors, code).toHaveProperty(key(code));
    }
  });

  it('has words for every reason an action is skipped', () => {
    // The two files that decide whether an action is skipped.
    const deciding = ['plan.ts', 'reach.ts']
      .map((file) => readFileSync(join(moduleSrc, file), 'utf8'))
      .join('\n');
    const reasons = [
      ...deciding.matchAll(/'((?:no|recipient|subject|not|field|endpoint|author)_[a-z_]+)'/g),
    ].map((m) => m[1]!);
    expect(reasons.length).toBeGreaterThan(5);
    for (const reason of reasons) expect(messages.reasons, reason).toHaveProperty(reason);
  });
});
