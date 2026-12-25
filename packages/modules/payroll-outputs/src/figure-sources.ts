import type { ScopedSession } from '@solarhr/core';

/*
 * Figures a company's register may print that the pay run does not work out: the monthly gratuity
 * provision and the employer's insurance cost per person. A module that holds one registers it here;
 * until then the column is blank and says so.
 */

export type SourcedFigure = 'gratuityProvision' | 'insuranceCost';

export type FigureSource = (
  s: ScopedSession,
  input: { runId: string; personIds: readonly string[]; from: string; to: string },
) => Promise<ReadonlyMap<string, bigint>>;

const sources = new Map<SourcedFigure, FigureSource>();

export function registerFigureSource(figure: SourcedFigure, source: FigureSource): void {
  sources.set(figure, source);
}

export function resetFigureSources(): void {
  sources.clear();
}

export const figureSourced = (figure: SourcedFigure): boolean => sources.has(figure);

export async function sourcedFigures(
  s: ScopedSession,
  input: { runId: string; personIds: readonly string[]; from: string; to: string },
): Promise<Map<string, { gratuityProvision?: bigint; insuranceCost?: bigint }>> {
  const out = new Map<string, { gratuityProvision?: bigint; insuranceCost?: bigint }>();
  for (const [figure, load] of sources)
    for (const [personId, value] of await load(s, input))
      out.set(personId, { ...out.get(personId), [figure]: value });
  return out;
}
