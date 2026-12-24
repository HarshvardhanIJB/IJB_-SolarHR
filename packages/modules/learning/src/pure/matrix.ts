export interface MatrixRequirement {
  positionId: string;
  skillId: string | null;
  certificationTypeId: string | null;
  minLevel: number | null;
}

export interface MatrixPerson {
  personId: string;
  positionId: string;
  /** Confirmed levels by skill. */
  levels: ReadonlyMap<string, number>;
  /** Certificate types held and still valid. */
  certificates: ReadonlySet<string>;
}

export interface MatrixCell {
  columnId: string;
  level: number | null;
  required: number | null;
  /** The seat asks for more than the person has. */
  gap: boolean;
}

/** One cell per column: what the person has and what their seat asks. */
export function matrixRow(
  person: MatrixPerson,
  columns: readonly { id: string; kind: 'skill' | 'certification' }[],
  requirements: readonly MatrixRequirement[],
): MatrixCell[] {
  const mine = requirements.filter((r) => r.positionId === person.positionId);
  return columns.map((column) => {
    if (column.kind === 'skill') {
      const level = person.levels.get(column.id) ?? null;
      const wanted = mine
        .filter((r) => r.skillId === column.id)
        .reduce<number | null>((most, r) => Math.max(most ?? 0, r.minLevel ?? 0), null);
      return {
        columnId: column.id,
        level,
        required: wanted,
        gap: wanted !== null && (level ?? 0) < wanted,
      };
    }
    const held = person.certificates.has(column.id);
    const required = mine.some((r) => r.certificationTypeId === column.id) ? 1 : null;
    return { columnId: column.id, level: held ? 1 : null, required, gap: !!required && !held };
  });
}
