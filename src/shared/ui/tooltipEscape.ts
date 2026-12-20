/**
 * Provider text made literal for a usage tooltip: a plan name, a
 * balance, a server message, or a status page line. Each surface takes
 * the escape for how it renders, HTML or Markdown, and with either one
 * the text cannot draw a theme icon.
 */

/** For text placed inside HTML. `$` goes in as an entity, so a
 * `$(name)` in the text never renders as an icon. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\$/g, "&#36;");
}

/** For text placed in Markdown: its punctuation is backslash-escaped,
 * then the HTML a tooltip that allows HTML would render is escaped. */
export function escapeMarkdown(text: string): string {
  return escapeHtml(text.replace(/[\\`*_{}[\]()#+\-.!|~]/g, "\\$&"));
}
