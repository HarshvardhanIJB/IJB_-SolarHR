/**
 * The database the `real-site` browser project may drop and create: only one whose name ends in
 * `_real` (Playwright derives `<database>_real`), so a mistyped REAL_DATABASE_URL never empties
 * another database. Returns the name or throws.
 */
export function realTestDatabaseName(url: string): string {
  const name = new URL(url).pathname.slice(1);
  if (!/^[a-z0-9_]+_real$/.test(name)) {
    throw new Error(
      `Refusing to reset "${name}": the real-site test database name must end in _real`,
    );
  }
  return name;
}
