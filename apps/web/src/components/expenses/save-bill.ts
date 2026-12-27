/*
 * Saving a typed bill and then its file. These are two steps and the second can fail on its own.
 * Once the line is saved it exists, so from then on the form edits it: saving again must never add
 * a second line for the same bill.
 */

export async function saveBillAndFile<T extends { id: string }>(input: {
  /** The line the form is editing; null for a new one. */
  editingId: string | null;
  add: () => Promise<T>;
  update: (billId: string) => Promise<T>;
  /** Null when there is no file to attach. */
  attach: ((billId: string) => Promise<void>) | null;
}): Promise<{ saved: T; attachError: { error: unknown } | null }> {
  // A line that could not be saved is thrown: the form stays as it is.
  const saved = input.editingId ? await input.update(input.editingId) : await input.add();
  if (!input.attach) return { saved, attachError: null };
  try {
    await input.attach(saved.id);
  } catch (error) {
    return { saved, attachError: { error } };
  }
  return { saved, attachError: null };
}
