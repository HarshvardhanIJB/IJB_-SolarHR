import type { ScopedSession } from '@solarhr/core';

/*
 * The title printed before a name ("Dr.", "Ms."). The product holds none on a person yet, and none
 * is ever guessed: until a module registers a source here, "name with title" prints the name alone.
 */

export type TitleSource = (
  s: ScopedSession,
  personIds: readonly string[],
) => Promise<ReadonlyMap<string, string>>;

let source: TitleSource | null = null;

export function registerTitleSource(next: TitleSource | null): void {
  source = next;
}

export async function titlesFor(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  return source ? source(s, personIds) : new Map();
}
