/**
 * The tabs of an opening's record that the reader may open. Its content, preview and tracking links
 * need only the right to read openings, which reaching the record already takes. The applications
 * under it need the right to read applications, which a director does not hold.
 */
export function openingTabs(can: (permission: string) => boolean) {
  const own = ['content', 'preview', 'links'] as const;
  return can('recruitment.application.read') ? ([...own, 'applications'] as const) : own;
}
