/**
 * Does a file pass an `<input accept>` list? The picker filters by it; drag and drop does not.
 * Entries are extensions (".pdf"), MIME types ("application/pdf") or families ("image/*").
 */
export function matchesAccept(file: { name: string; type: string }, accept?: string): boolean {
  const wanted = (accept ?? '')
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);
  if (wanted.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return wanted.some((w) => {
    if (w.startsWith('.')) return name.endsWith(w);
    if (w.endsWith('/*')) return type.startsWith(w.slice(0, -1));
    return type === w;
  });
}
