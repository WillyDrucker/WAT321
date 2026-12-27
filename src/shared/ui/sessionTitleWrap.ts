const LINE_CHARS = 38;

/** A session's title for a tooltip, on two lines at the most, since a long one would stretch it. A title is
 * what somebody typed, so its signs show as they are and never as Markdown. */
export function titleLines(title: string): string[] {
  return wrap(title).map((line) => `"${line.replace(/[\\`*_[\]<>!~|&]/g, "\\$&")}"`);
}

function wrap(title: string): string[] {
  if (title === "") return [];
  if (title.length <= LINE_CHARS) return [title];
  const space = title.lastIndexOf(" ", LINE_CHARS);
  const breakAt = space > 0 ? space : LINE_CHARS;
  const rest = title.slice(breakAt).trimStart();
  return [title.slice(0, breakAt).trimEnd(), rest.length <= LINE_CHARS ? rest : `${rest.slice(0, LINE_CHARS - 3)}...`];
}
