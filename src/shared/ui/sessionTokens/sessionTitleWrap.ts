/**
 * Wraps a session title for a tooltip. Constraint: a tooltip wraps on
 * its own only at its full width, so a long title would stretch it
 * very wide. Up to two lines here, then an ellipsis.
 */

const MAX_TITLE_LINE_LEN = 38;

/** The title on up to two lines, broken at a space inside the first
 * line's budget, or hard when that stretch has none. */
export function wrapAndTruncateTitle(sessionTitle: string | undefined): string {
  if (!sessionTitle) return "";
  if (sessionTitle.length <= MAX_TITLE_LINE_LEN) return sessionTitle;
  const lastSpace = sessionTitle.lastIndexOf(" ", MAX_TITLE_LINE_LEN);
  const breakAt = lastSpace > 0 ? lastSpace : MAX_TITLE_LINE_LEN;
  const firstLine = sessionTitle.slice(0, breakAt).trimEnd();
  const remainder = sessionTitle.slice(breakAt).trimStart();
  if (remainder.length <= MAX_TITLE_LINE_LEN) {
    return `${firstLine}\n${remainder}`;
  }
  return `${firstLine}\n${remainder.slice(0, MAX_TITLE_LINE_LEN - 3)}...`;
}
