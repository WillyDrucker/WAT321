/** A provider's text for a tooltip: a plan, a balance, a message of its server. It shows as it is, and can't
 * draw an icon or a link. */

/** For text inside HTML. The dollar sign goes too, since `$(name)` is an icon. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\$/g, "&#36;");
}

/** For text in Markdown, which can hold HTML as well. */
export function escapeMarkdown(text: string): string {
  return escapeHtml(text.replace(/[\\`*_{}[\]()#+\-.!|~]/g, "\\$&"));
}
