/**
 * The on-disk text of a bridge envelope: YAML frontmatter, a `---`
 * line, then a markdown body. Both mailboxes use this form and differ
 * only in their keys, which each writer documents. The extension host
 * parses the same text in `src/engine/inbox/envelope.ts`.
 */

/** Quote a frontmatter value the parser below would not hand back as
 * written: one with YAML punctuation or a line break, one with outer
 * spaces, a literal `null`, or one that opens with a quote. Mirrored by
 * `esc` in both TypeScript envelope writers. */
export function escapeYaml(value) {
  if (
    /[:#\n\r]/.test(value) ||
    value !== value.trim() ||
    value === "null" ||
    value.startsWith('"')
  ) {
    return JSON.stringify(value);
  }
  return value;
}

/** `{ fields, body }` of an envelope's text, or null when it carries no
 * frontmatter. A field is a string, or null for a literal `null`. */
export function parseEnvelope(raw) {
  if (!raw.startsWith("---")) return null;
  const sep = raw.indexOf("\n---", 3);
  if (sep === -1) return null;
  const frontmatter = raw.slice(3, sep).trim();
  const body = raw.slice(sep + 4).replace(/^\s*\n/, "").trimEnd();
  const fields = {};
  for (const line of frontmatter.split("\n")) {
    const m = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    let val = m[2].trim();
    if (val === "null") val = null;
    else if (val.startsWith('"')) {
      try {
        val = JSON.parse(val);
      } catch {
        // keep raw
      }
    }
    fields[key] = val;
  }
  return { fields, body };
}
