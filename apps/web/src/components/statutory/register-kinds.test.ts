import { REGISTER_KINDS } from '@solarhr/module-statutory/client';
import { describe, expect, it } from 'vitest';
import statutory from '../../../messages/en/statutory.json';

/*
 * The registers screen and the settings screen name each register kind: a kind added without its
 * words shows the key instead.
 */

describe('every register kind has its words', () => {
  const maps = [
    statutory.registers.kinds,
    statutory.registers.kindText,
    statutory.settings.templates.kinds,
  ] as Record<string, string>[];

  it.each(REGISTER_KINDS)('%s', (kind) => {
    for (const words of maps) expect(words[kind]).toBeTruthy();
  });
});
