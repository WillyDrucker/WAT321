// Lets the compiled modules run in plain Node, with a throwaway home and `vscode.cjs` as VS Code.
// Import it before any of them: they read the home folder while they load.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const home = mkdtempSync(join(tmpdir(), "wat321-test-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.once("exit", () => rmSync(home, { recursive: true, force: true }));

/** The folder that's open as the workspace. */
export const workspace = join(home, "workspace");
mkdirSync(workspace);
export const vscode = createRequire(import.meta.url)("./vscode.cjs");
export const { standIn } = vscode;
standIn.openFolders(workspace);

const standInUrl = new URL("./vscode.cjs", import.meta.url).href;
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "vscode" ? { url: standInUrl, format: "commonjs", shortCircuit: true } : next(specifier, context),
});
