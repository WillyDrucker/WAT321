// Bundles what ships into `dist`: the extension, the bridge's server, the two scripts Claude runs, and the
// licenses of the packages in them. The names under `dist/bridge` are those the server has on disk.
import { build } from "esbuild";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

rmSync("dist", { recursive: true, force: true });

const options = {
  bundle: true,
  platform: "node",
  // FRICTION: esbuild takes a package's `main` for Node, and jsonc-parser's hides its own imports from a
  // bundler. The build is clean and the extension can't load. Its `module` form is the one to take.
  mainFields: ["module", "main"],
  // Left readable on purpose. An error somebody reports names real functions, and the size hardly matters.
  minify: false,
  legalComments: "eof",
  metafile: true,
  logLevel: "warning",
};
const bundles = await Promise.all([
  build({
    ...options,
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.js",
    format: "cjs",
    target: "node20",
    external: ["vscode"],
  }),
  // Claude Code runs these with the Node that's on the machine, which can be older than VS Code's.
  build({
    ...options,
    entryPoints: {
      "bridge/channel": "src/bridgeServer/channel.ts",
      "bridge/codex/compactSession": "src/bridgeServer/codex/compactSession.ts",
      "stage-clipboard": "src/epicHandshake/clipboard/stageClipboardScript.ts",
    },
    outdir: "dist",
    outExtension: { ".js": ".mjs" },
    loader: { ".md": "text" },
    format: "esm",
    target: "node18",
  }),
]);

/** The folder of a package in a path such as `node_modules/@a/b/lib/x.js`, nested ones too. */
const packageOf = (path) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0];
const packages = new Set(bundles.flatMap(({ metafile }) => Object.keys(metafile.inputs).map(packageOf)).filter(Boolean));
const notices = [...packages].sort().map((folder) => {
  const { name, version, license } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const file = readdirSync(folder).find((entry) => /^licen[cs]e/i.test(entry));
  if (file === undefined) throw new Error(`${name} has no license file, so its terms can't be brought along`);
  return `${name} ${version} (${license})\n\n${readFileSync(join(folder, file), "utf8").trim()}\n`;
});
const line = `\n${"-".repeat(80)}\n\n`;
writeFileSync("dist/THIRD_PARTY_NOTICES.txt", `WAT321 contains these packages.\n${line}${notices.join(line)}`);
console.log(`dist is built, with ${packages.size} packages in it`);
