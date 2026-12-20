// WAT321 audit measurement. Prints the static facts one audit pass needs
// so the pass spends its budget on judgment: size census, directory
// census, exports no other file imports, files nobody imports, stale
// file references in comments, the banned-pattern matrix, the settings
// registry parity check, and byte-identical duplicates. Reports
// candidates, decides nothing. Run: npm run audit:scan
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { commentBlocks, isCommentLine, moduleHeader } from "./audit-scan-comments.mjs";
import { exportUse, unusedExports } from "./audit-scan-exports.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const SIZE_TARGET = 300;
const SIZE_CEILING = 350;
const DIR_LOOK_TRIGGER = 25;
const HEADER_LOOK = 20;
const BLOCK_LOOK = 15;
/** Files whose version markers are the sanctioned legacy sweep, not
 * release stamps. */
const VERSION_MARKER_SANCTIONED = new Set([
  "src/WAT321_EPIC_HANDSHAKE/repair/legacyMigration.ts",
]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|mjs)$/.test(name)) out.push(p);
  }
  return out;
}
const files = walk(SRC).sort();
const rel = (p) => relative(ROOT, p).replace(/\\/g, "/");
const text = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
const lines = (f) => text.get(f).split(/\r?\n/).length;

// ---- size census
console.log("## Size census");
const sized = files.map((f) => [lines(f), rel(f)]).sort((a, b) => b[0] - a[0]);
const buckets = { overCeiling: 0, overTarget: 0, b201to300: 0, upto200: 0 };
for (const [n] of sized) {
  if (n > SIZE_CEILING) buckets.overCeiling++;
  else if (n > SIZE_TARGET) buckets.overTarget++;
  else if (n > 200) buckets.b201to300++;
  else buckets.upto200++;
}
console.log(
  `files=${files.length} total_lines=${sized.reduce((a, [n]) => a + n, 0)} target=${SIZE_TARGET} ceiling=${SIZE_CEILING} buckets=${JSON.stringify(buckets)}`
);
console.log(`over ${SIZE_TARGET}:`);
for (const [n, p] of sized.filter(([n]) => n > SIZE_TARGET)) console.log(`  ${String(n).padStart(4)} ${p}`);

// ---- directory census
console.log(`\n## Directory census (files per folder, ${DIR_LOOK_TRIGGER} is the trigger to look)`);
const dirCount = new Map();
for (const f of files) {
  const d = rel(dirname(f));
  dirCount.set(d, (dirCount.get(d) ?? 0) + 1);
}
for (const [d, n] of [...dirCount].sort((a, b) => b[1] - a[1])) {
  if (n > 8) console.log(`  ${String(n).padStart(3)} ${d}${n > DIR_LOOK_TRIGGER ? "  <- look" : ""}`);
}

// ---- re-exports: barrels and name-only forwards
console.log("\n## Re-exports (barrels and name-only forwards)");
const barrelRe = /^export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+/gm;
const forwardRe = /^export\s+(?:type\s+)?\{([^}]+)\};?\s*$/gm;
const importRe = /^import\s+(?:type\s+)?\{([^}]+)\}\s+from/gm;
const bareName = (part) => part.replace(/^\s*type\s+/, "").split(/\s+as\s+/)[0].trim();
let reexports = 0;
for (const f of files) {
  const src = text.get(f);
  const imported = new Set();
  for (const m of src.matchAll(importRe)) {
    for (const part of m[1].split(",")) {
      const name = part.replace(/^\s*type\s+/, "").split(/\s+as\s+/).pop().trim();
      if (name) imported.add(name);
    }
  }
  const report = (line) => {
    reexports++;
    console.log(`  ${rel(f)}: ${line.trim()}`);
  };
  for (const m of src.matchAll(barrelRe)) report(m[0]);
  for (const m of src.matchAll(forwardRe)) {
    const names = m[1].split(",").map(bareName).filter(Boolean);
    if (names.some((n) => imported.has(n))) report(m[0]);
  }
}
console.log(`  (${reexports} candidates)`);

// ---- exports no other file imports
// Resolved by module, so a name a second module also exports cannot
// stand in for an import of this one. Comment lines are dropped first,
// so an import quoted in prose does not count.
console.log("\n## Exports no other file imports (resolved by module)");
const code = new Map(
  [...text].map(([f, t]) => [f, t.split(/\r?\n/).filter((l) => !isCommentLine(l)).join("\n")])
);
const codeOf = (f) => code.get(f);
const use = exportUse(files, codeOf);
const HOST_CALLED = new Set(["activate", "deactivate"]);
const dead = unusedExports(files, codeOf, use.used, (f, name) => HOST_CALLED.has(name) && rel(f) === "src/extension.ts");
for (const [f, name] of dead) console.log(`  ${rel(f)}: ${name}`);
console.log(`  (${dead.length} candidates)`);

// ---- files nobody imports
console.log("\n## Files no other file imports");
const ENTRY_FILES = new Set([
  "src/extension.ts",
  "src/WAT321_MCP_SERVER/bin/channel.mjs",
  "src/WAT321_MCP_SERVER/bin/codex/compactSession.mjs",
  "src/WAT321_EPIC_HANDSHAKE/bin/stage-clipboard.mjs",
]);
for (const f of files) {
  if (!ENTRY_FILES.has(rel(f)) && !use.imported.has(f)) console.log(`  ${rel(f)}`);
}

// ---- stale file references inside comments
console.log("\n## Backticked source or doc file names in comments that do not exist");
const known = new Set(files.map((f) => basename(f)));
const repoFiles = new Set();
(function walkAll(dir) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git" || name === "out") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkAll(p);
    else repoFiles.add(name);
  }
})(ROOT);
/** A bare file name only has to exist somewhere in the repo. A ref
 * with a directory must resolve from the referencing file's folder,
 * one of its parents, `src/`, or the repo root. */
function refExists(fromFile, ref) {
  if (!ref.includes("/")) return known.has(basename(ref)) || repoFiles.has(basename(ref));
  const bases = [SRC, ROOT];
  for (let d = dirname(fromFile); d.startsWith(ROOT); d = dirname(d)) {
    bases.push(d);
    if (d === ROOT) break;
  }
  return bases.some((b) => existsSync(join(b, ref)));
}
const seenStale = new Set();
for (const f of files) {
  for (const line of text.get(f).split(/\r?\n/)) {
    // A line that says "upstream" points into another repository.
    if (/\bupstream\b/i.test(line)) continue;
    for (const m of line.matchAll(/`([A-Za-z0-9_./-]+\.(?:ts|mjs|md))`/g)) {
      if (refExists(f, m[1])) continue;
      const key = `${rel(f)} -> ${m[1]}`;
      if (seenStale.has(key)) continue;
      seenStale.add(key);
      console.log(`  ${key}`);
    }
  }
}

// ---- banned patterns
console.log("\n## Banned-pattern matrix");
const patterns = [
  ["console.log", (l) => /console\.log\(/.test(l)],
  ["em dash / unicode arrow", (l) => /[—→←↑↓↔↕]/.test(l)],
  ["`any` escape in code", (l) => !isCommentLine(l) && /:\s*any\b|as any\b|<any>/.test(l)],
  [
    "row discriminator named `kind:` on a QuickPick row",
    (l, t) => t.includes("QuickPickItem") && /^\s+kind:\s*"(?!separator)/.test(l),
  ],
  ["TODO / FIXME / TEMPORARY", (l) => /\b(TODO|FIXME|TEMPORARY)\b/.test(l)],
  [
    "chronology in comments",
    (l) =>
      isCommentLine(l) &&
      (/\b(formerly|was previously|were previously|has been moved|renamed from|migrated from|was replaced|no longer (needs|needed|uses|used|imports|requires|aborts|lives|ships))\b/i.test(l) ||
        // "X used to <verb>" is chronology, "is used to <verb>" is purpose.
        /(?<!\b(?:is|are|be|been|being|was|were|get|gets|got) )\bused to\b/.test(l)),
  ],
  [
    "version stamp in comment",
    // Quoted versions are input shapes a parser documents, not stamps.
    (l, _t, f) =>
      !VERSION_MARKER_SANCTIONED.has(rel(f)) && isCommentLine(l) && /(?<!["'])\bv?1\.[0-9]+\.[0-9]+\b(?!["'])/.test(l),
  ],
  ["raw writeFileSync", (l) => /\bwriteFileSync\(/.test(l)],
  ["semicolon inside a comment sentence", (l) => isCommentLine(l) && /\s[^`]*[a-z];\s+[a-z]/.test(l)],
];
for (const [label, test] of patterns) {
  const hits = [];
  for (const f of files) {
    const t = text.get(f);
    t.split(/\r?\n/).forEach((l, i) => {
      if (test(l, t, f)) hits.push(`${rel(f)}:${i + 1}`);
    });
  }
  console.log(`  ${label}: ${hits.length}`);
  for (const h of hits.slice(0, 25)) console.log(`      ${h}`);
  if (hits.length > 25) console.log(`      ... ${hits.length - 25} more`);
}

// ---- comment volume
console.log(`\n## Comment volume (module header over ${HEADER_LOOK} lines, other comment blocks over ${BLOCK_LOOK})`);
const longHeaders = [];
const longBlocks = [];
for (const f of files) {
  const src = text.get(f);
  const blocks = commentBlocks(src);
  const header = moduleHeader(src, blocks);
  if (header !== null && header[1] > HEADER_LOOK) longHeaders.push([header[1], `${rel(f)}:${header[0]}`]);
  for (const b of blocks) {
    if (b !== header && b[1] > BLOCK_LOOK) longBlocks.push([b[1], `${rel(f)}:${b[0]}`]);
  }
}
for (const [label, list] of [["module headers", longHeaders], ["other comment blocks", longBlocks]]) {
  list.sort((a, b) => b[0] - a[0]);
  console.log(`  ${label}: ${list.length}`);
  for (const [n, where] of list.slice(0, 25)) console.log(`      ${String(n).padStart(3)} ${where}`);
  if (list.length > 25) console.log(`      ... ${list.length - 25} more`);
}

// ---- settings registry parity
// Reset walks the registry and the workspace heal reads scopes from the
// manifest, so the one thing that can drift is a setting declared in
// one of the two and missing from the other.
console.log("\n## Settings registry parity (package.json against engine/settingsKeys.ts)");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
// `contributes.configuration` is an array of titled sections, each
// with its own `properties`. Reading it as one object checks nothing.
const sections = [].concat(pkg.contributes?.configuration ?? []);
const declared = new Set(
  sections.flatMap((s) => Object.keys(s.properties ?? {})).map((k) => k.replace(/^wat321\./, ""))
);
const registered = new Set(
  [...readFileSync(join(SRC, "engine/settingsKeys.ts"), "utf8").matchAll(/^\s*[A-Za-z_$][\w$]*:\s*"([^"]+)"/gm)].map(
    (m) => m[1]
  )
);
for (const k of declared) {
  if (!registered.has(k)) console.log(`  wat321.${k}: declared in package.json, no SETTING constant`);
}
for (const k of registered) {
  if (!declared.has(k)) console.log(`  wat321.${k}: SETTING constant, not declared in package.json`);
}
console.log(`  (${declared.size} declared, ${registered.size} registered)`);

// ---- byte-identical duplicates
// Grouped on the text itself: the whole tree is held in memory anyway.
console.log("\n## Byte-identical files");
const sameText = new Map();
for (const f of files) sameText.set(text.get(f), [...(sameText.get(text.get(f)) ?? []), rel(f)]);
for (const group of sameText.values()) if (group.length > 1) console.log(`  ${group.join(" == ")}`);
console.log("\n(done)");
