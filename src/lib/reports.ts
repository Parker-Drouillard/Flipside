/**
 * Shared definitions for "Report a problem" on albums/songs. Client-safe (no
 * server-only imports) so both the report modal and the server validator can
 * use the same canonical category/item-type lists.
 *
 * Reports are stored as `feedback` rows tagged with item context (see
 * src/lib/server/feedback.ts) so they surface in the existing admin feedback view.
 */

export const REPORT_CATEGORIES = [
  { value: 'incorrect_label', label: 'Incorrect song label' },
  { value: 'incorrect_album', label: 'Incorrect album' },
  { value: 'incorrect_art', label: 'Incorrect album art' },
  { value: 'wrong_song', label: 'Wrong song' },
  { value: 'quality', label: 'Song quality' },
  { value: 'trailing_silence', label: 'Long trailing silence' },
  { value: 'other', label: 'Other' }
] as const;

export type ReportCategory = (typeof REPORT_CATEGORIES)[number]['value'];

export const REPORT_CATEGORY_VALUES: string[] = REPORT_CATEGORIES.map((c) => c.value);

export const REPORT_ITEM_TYPES = ['album', 'song'] as const;
export type ReportItemType = (typeof REPORT_ITEM_TYPES)[number];

/** Human label for a stored category value (falls back to the raw value). */
export function reportCategoryLabel(value: string | null | undefined): string {
  if (!value) return '';
  return REPORT_CATEGORIES.find((c) => c.value === value)?.label ?? value;
}
