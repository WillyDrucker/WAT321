// Export use for the audit scan: which exports another file imports,
// resolved by module, so a name that a second module also exports never
// hides a dead one. Reads only the file list and each file's code, never
// the disk, so a fixture can run it in memory.
import { dirname, join, normalize } from "node:path";

const NAME = String.raw`[A-Za-z_$][\w$]*`;
/** `import ... from` and `export ... from`. The clause allows only the
 * characters an import clause holds, so a declaration never matches. */
const fromRe = /(?:^|[\n;])\s*(import|export)\s+([\w$\s,{}*]*?)\s*from\s*["']([^"']+)["']/g;
const sideEffectRe = /(?:^|[\n;])\s*import\s*["']([^"']+)["']/g;
const dynamicRe = /\{([^}]*)\}\s*=\s*await\s+import\(\s*["']([^"']+)["']\s*\)/g;
const declRe = new RegExp(
  String.raw`^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|const|let|class|interface|type|enum)\s+(${NAME})`,
  "gm"
);
const listRe = /^export\s+(?:type\s+)?\{([^}]+)\}/gm;
/** Marks a file whose every export counts as used (`export *`). */
const ALL = "*";

/** The source file a relative specifier names, or null for a package,
 * a built-in, or a path outside the list. */
function resolveSpecifier(fromFile, spec, known) {
  if (!spec.startsWith(".")) return null;
  const base = normalize(join(dirname(fromFile), spec));
  for (const candidate of [base, `${base}.ts`, `${base}.mjs`, join(base, "index.ts")]) {
    if (known.has(candidate)) return candidate;
  }
  return null;
}

/** The names a brace list imports, by their exported name. */
function bracedNames(list) {
  return list
    .split(",")
    .map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim())
    .filter(Boolean);
}

/** Per resolved file, the export names some other file uses, plus every
 * file another file imports at all. */
export function exportUse(files, codeOf) {
  const known = new Set(files);
  const used = new Map();
  const imported = new Set();
  const mark = (file, name) => {
    imported.add(file);
    if (name === null || used.get(file) === ALL) return;
    if (name === ALL) used.set(file, ALL);
    else used.set(file, (used.get(file) ?? new Set()).add(name));
  };
  for (const file of files) {
    const code = codeOf(file);
    for (const [, kind, clause, spec] of code.matchAll(fromRe)) {
      const target = resolveSpecifier(file, spec, known);
      if (target === null) continue;
      mark(target, null);
      const braces = clause.match(/\{([^}]*)\}/);
      for (const name of braces ? bracedNames(braces[1]) : []) mark(target, name);
      const ns = clause.match(new RegExp(String.raw`\*\s+as\s+(${NAME})`))?.[1];
      if (kind === "export" && clause.includes("*")) {
        // `export * from` and `export * as ns from` pass every export on.
        mark(target, ALL);
      } else if (ns !== undefined) {
        // A namespace import uses the members its file reads off it.
        const member = new RegExp(String.raw`\b${ns.replace(/\$/g, "\\$")}\.(${NAME})`, "g");
        for (const [, name] of code.matchAll(member)) mark(target, name);
      }
    }
    for (const [, spec] of code.matchAll(sideEffectRe)) {
      const target = resolveSpecifier(file, spec, known);
      if (target !== null) mark(target, null);
    }
    for (const [, list, spec] of code.matchAll(dynamicRe)) {
      const target = resolveSpecifier(file, spec, known);
      if (target === null) continue;
      mark(target, null);
      for (const name of bracedNames(list.replace(/:\s*[\w$]+/g, ""))) mark(target, name);
    }
  }
  return { used, imported };
}

/** Every name a file exports, by the name it is exported under. */
export function exportedNames(code) {
  const names = new Set();
  for (const m of code.matchAll(declRe)) names.add(m[1]);
  for (const m of code.matchAll(listRe)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return names;
}

/** `[file, name]` for each export no other file imports. `used` comes
 * from `exportUse`, and `isEntry` names the exports a host calls. */
export function unusedExports(files, codeOf, used, isEntry) {
  const out = [];
  for (const file of files) {
    const use = used.get(file);
    for (const name of exportedNames(codeOf(file))) {
      if (isEntry(file, name) || use === ALL || use?.has(name)) continue;
      out.push([file, name]);
    }
  }
  return out;
}
