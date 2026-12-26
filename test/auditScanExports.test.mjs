// The audit scan's search for unused exports, on a small tree in memory: one
// name exported by two modules and used from one, imports by alias, type,
// namespace, list and `await import`, `export *`, an import that only a comment
// quotes, and an entry point no file imports.
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const load = (rel) => import(pathToFileURL(join(root, rel)).href);
const { exportUse, exportedNames, unusedExports } = await load("scripts/audit-scan-exports.mjs");
const { isCommentLine } = await load("scripts/audit-scan-comments.mjs");

const base = resolve("/wat321-fixture");
const tree = {
  "a.ts": "export function shared() {}\nexport function onlyA() {}\n",
  "b.ts": "export function shared() {}\nexport type Shape = { n: number };\n",
  "c.ts": [
    'import { shared as s } from "./a";',
    'import type { Shape } from "./b";',
    "// onlyA is named here in prose only",
    '// import { onlyA } from "./a";',
    "export const used: Shape = { n: s() as unknown as number };",
  ].join("\n"),
  "ns.ts": "export const x = 1;\nexport const y = 2;\n",
  "d.ts": 'import * as n from "./ns";\nexport const total = n.x;\n',
  "e.ts": 'import { total } from "./d";\nimport { used } from "./c";\nvoid total;\nvoid used;\n',
  "multi.ts": "export const m1 = 1;\nexport const m2 = 2;\nexport const m3 = 3;\n",
  "f.ts": 'import {\n  m1,\n  type m2,\n} from "./multi";\nvoid m1;\n',
  "star.ts": "export const s1 = 1;\nexport const s2 = 2;\n",
  "fwd.ts": 'export * from "./star";\n',
  "bin/entry.mjs": 'import { helper } from "./lib.mjs";\nhelper();\nconst { lateA, lateC: renamed } = await import(\n  "./late.mjs"\n);\nlateA(renamed);\n',
  "bin/lib.mjs": "export function helper() {}\nexport function unusedHelper() {}\n",
  "bin/late.mjs": "export function lateA() {}\nexport function lateB() {}\nexport const lateC = 1;\n",
};
const files = Object.keys(tree).map((rel) => join(base, rel));
const relOf = (file) => file.slice(base.length + 1).replace(/\\/g, "/");
const code = new Map(files.map((f) => [f, tree[relOf(f)].split("\n").filter((l) => !isCommentLine(l)).join("\n")]));
const codeOf = (f) => code.get(f);

let failed = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : `\n      ${detail}`}`);
};

const use = exportUse(files, codeOf);
const dead = unusedExports(files, codeOf, use.used, () => false)
  .map(([f, name]) => `${relOf(f)}:${name}`)
  .sort();
// e.ts, f.ts and fwd.ts export nothing, and nothing imports d.ts's
// consumer e.ts, which is the shape of a shipped entry point.
const expected = [
  "a.ts:onlyA",
  "b.ts:shared",
  "bin/late.mjs:lateB",
  "bin/lib.mjs:unusedHelper",
  "multi.ts:m3",
  "ns.ts:y",
].sort();
check("it names exactly the exports nobody uses", JSON.stringify(dead) === JSON.stringify(expected), `got ${JSON.stringify(dead)}`);
check("an aliased import marks the module it names", !dead.includes("a.ts:shared"));
check("the same name in a second module stays dead", dead.includes("b.ts:shared"));
check("a type import counts", !dead.includes("b.ts:Shape"));
check("a namespace import counts only the members read", !dead.includes("ns.ts:x") && dead.includes("ns.ts:y"));
check("a multi-line list with an inline type counts", !dead.includes("multi.ts:m1") && !dead.includes("multi.ts:m2"));
check("export * passes every export on", !dead.some((d) => d.startsWith("star.ts")));
check("a destructured dynamic import counts, a renamed member too", !dead.includes("bin/late.mjs:lateA") && !dead.includes("bin/late.mjs:lateC"));
check("an import quoted in a comment does not count", dead.includes("a.ts:onlyA"));
check("exported names include a type alias", exportedNames(code.get(join(base, "b.ts"))).has("Shape"));
const unimported = files.filter((f) => !use.imported.has(f)).map(relOf).sort();
check(
  "files nobody imports are the entry points alone",
  JSON.stringify(unimported) === JSON.stringify(["bin/entry.mjs", "e.ts", "f.ts", "fwd.ts"]),
  JSON.stringify(unimported)
);

console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
