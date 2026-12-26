// Finding a CLI, with a fake one on PATH and a fake bundled one: callers at the
// same moment share one probe, the answer is kept until it's forgotten, the newer
// of two wins, and a broken install is passed over. At the end it looks for the
// three real CLIs, and it's fine when there are none.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const root = path.resolve(process.argv[2] ?? path.join(__dirname, ".."));
const out = path.join(root, "out");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-cli-"));
const isWin = process.platform === "win32";

let failed = 0;
function check(label, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : `\n      ${detail}`}`);
}

// ---- a fake CLI on PATH that counts its own launches
const countFile = path.join(tmp, "count.txt");
function writeFakeCli(name, versionLine, exitCode = 0) {
  if (isWin) {
    fs.writeFileSync(
      path.join(tmp, `${name}.cmd`),
      `@echo off\r\necho x>> "%~dp0count.txt"\r\n${
        exitCode === 0 ? `echo ${versionLine}` : `echo Error: ${versionLine} 1>&2`
      }\r\nexit /b ${exitCode}\r\n`
    );
  } else {
    const file = path.join(tmp, name);
    fs.writeFileSync(
      file,
      `#!/bin/sh\necho x >> "$(dirname "$0")/count.txt"\n${
        exitCode === 0 ? `echo "${versionLine}"` : `echo "Error: ${versionLine}" 1>&2`
      }\nexit ${exitCode}\n`
    );
    fs.chmodSync(file, 0o755);
  }
}
const launches = () =>
  fs.existsSync(countFile) ? fs.readFileSync(countFile, "utf8").split(/\r?\n/).filter(Boolean).length : 0;
process.env.PATH = `${tmp}${path.delimiter}${process.env.PATH ?? ""}`;

// ---- VS Code stub: one extension whose "bundled binary" is this Node
const nodeDir = path.dirname(process.execPath);
const nodeName = path.basename(process.execPath);
const vscodeStub = {
  extensions: {
    getExtension: (id) => (id === "fake.bundled" ? { extensionUri: { fsPath: nodeDir } } : undefined),
  },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "vscode") return vscodeStub;
  return origLoad.call(this, request, ...rest);
};
const load = (rel) => require(path.join(out, rel));

async function main() {
  const { createCliResolver, resetCliResolverCache } = load("shared/providers/cliResolver.js");

  // ---- one probe per burst, the kept answer, forget
  writeFakeCli("wat321fakecli", "fakecli 1.2.3");
  const plain = createCliResolver({
    pathCommand: "wat321fakecli",
    extensionId: null,
    bundledRelPath: () => null,
  });
  check("peek is undefined before any probe", plain.peek() === undefined);
  const a = plain.resolve();
  const b = plain.resolve();
  check("two callers during one probe share its promise", a === b);
  const [ra, rb] = await Promise.all([a, b]);
  check("the burst launched the CLI once", launches() === 1, `launches=${launches()}`);
  check("resolved from PATH with its version line", ra?.source === "path" && ra.version === "fakecli 1.2.3", JSON.stringify(ra));
  check("both callers got the same answer", ra === rb);
  check(
    isWin ? "a .cmd on PATH is launched through a shell by its full path" : "a PATH command is launched by name",
    isWin
      ? ra.needsShell === true && path.isAbsolute(ra.command) && ra.command.toLowerCase().endsWith(".cmd")
      : ra.needsShell === false && ra.command === "wat321fakecli",
    JSON.stringify(ra)
  );
  check("peek returns the kept answer", plain.peek() === ra);
  const again = await plain.resolve();
  check("a later resolve reuses the answer without a launch", again === ra && launches() === 1, `launches=${launches()}`);

  plain.forget();
  check("forget clears the kept answer", plain.peek() === undefined);
  const fresh = await plain.resolve();
  check("a resolve after forget probes again", launches() === 2 && fresh?.version === "fakecli 1.2.3", `launches=${launches()}`);

  // ---- a probe that a forget overtook
  plain.forget();
  const overtaken = plain.resolve();
  plain.forget();
  const next = plain.resolve();
  check("a resolve after a mid-probe forget starts its own probe", next !== overtaken);
  writeFakeCli("wat321fakecli", "fakecli 2.0.0");
  const overtakenResult = await overtaken;
  const nextResult = await next;
  check("the overtaken probe still answers its own caller", overtakenResult !== null);
  check("the kept answer is the newer probe's", plain.peek() === nextResult, JSON.stringify(plain.peek()));

  // ---- a command that is not there
  const before = launches();
  const absent = createCliResolver({
    pathCommand: "wat321-no-such-cli",
    extensionId: null,
    bundledRelPath: () => null,
  });
  check("a missing command resolves to null", (await absent.resolve()) === null);
  check("null is kept, so a missing command is not probed twice", absent.peek() === null && (await absent.resolve()) === null);
  check("a missing command launches nothing", launches() === before);

  // ---- a command that is there and fails
  writeFakeCli("wat321brokencli", "Cannot find module", 3);
  const broken = createCliResolver({
    pathCommand: "wat321brokencli",
    extensionId: null,
    bundledRelPath: () => null,
  });
  check("a command that exits non-zero resolves to null", (await broken.resolve()) === null);

  // ---- bundled wins by default, newest wins with a comparator
  const nodeVersion = process.version;
  const bundledFirst = createCliResolver({
    pathCommand: "wat321fakecli",
    extensionId: "fake.bundled",
    bundledRelPath: () => nodeName,
  });
  const beforeBundled = launches();
  const bf = await bundledFirst.resolve();
  check(
    "without a comparator the bundled binary wins",
    bf?.source === "extension-bundled" && bf.version === nodeVersion && bf.needsShell === false,
    JSON.stringify(bf)
  );
  check("and PATH is not probed at all", launches() === beforeBundled, `launches ${beforeBundled} -> ${launches()}`);

  const pick = (winner) =>
    createCliResolver({
      pathCommand: "wat321fakecli",
      extensionId: "fake.bundled",
      bundledRelPath: () => nodeName,
      compareVersions: (x, y) => {
        if (winner === "tie") return 0;
        const pathIsX = x.startsWith("fakecli");
        return (winner === "path") === pathIsX ? 1 : -1;
      },
    });
  check("a comparator that ranks PATH newer picks PATH", (await pick("path").resolve())?.source === "path");
  check("a comparator that ranks bundled newer picks bundled", (await pick("bundled").resolve())?.source === "extension-bundled");
  check("a tie goes to the bundled binary", (await pick("tie").resolve())?.source === "extension-bundled");

  // A broken PATH install next to a working bundled binary is named.
  const brokenBeside = createCliResolver({
    pathCommand: "wat321brokencli",
    extensionId: "fake.bundled",
    bundledRelPath: () => nodeName,
    compareVersions: () => 1,
  });
  const bb = await brokenBeside.resolve();
  check(
    "a broken PATH install is passed over and named",
    bb?.source === "extension-bundled" && /wat321brokencli on PATH failed to run \(Error: Cannot find module\)/.test(bb.passedOver ?? ""),
    JSON.stringify(bb)
  );
  const missingBundled = createCliResolver({
    pathCommand: "wat321fakecli",
    extensionId: "fake.absent",
    bundledRelPath: () => nodeName,
    compareVersions: () => 1,
  });
  const mb = await missingBundled.resolve();
  check("an absent extension leaves PATH with no passed-over note", mb?.source === "path" && mb.passedOver === undefined, JSON.stringify(mb));

  // ---- reset drops every resolver's answer
  resetCliResolverCache();
  check(
    "resetCliResolverCache forgets every resolver",
    [plain, absent, broken, bundledFirst, brokenBeside, missingBundled].every((r) => r.peek() === undefined)
  );

  // ---- the three provider bindings, against what this machine has
  const claude = load("shared/providers/claude/cliResolver.js");
  const codex = load("shared/providers/codex/cliResolver.js");
  const opencode = load("shared/providers/opencode/cliResolver.js");
  const names = [
    [claude, ["resolveClaudeCli", "peekResolvedClaudeCli"]],
    [codex, ["resolveCodexCli", "peekResolvedCodexCli", "forgetResolvedCodexCli", "codexCliIdentity"]],
    [opencode, ["resolveOpenCodeCli", "peekResolvedOpenCodeCli", "forgetResolvedOpenCodeCli"]],
  ];
  for (const [mod, list] of names) {
    for (const name of list) check(`export ${name} is a function`, typeof mod[name] === "function");
  }
  check("codex peek is undefined before a resolve", codex.peekResolvedCodexCli() === undefined);
  const realCodex = await codex.resolveCodexCli();
  console.log(`      codex on this machine: ${realCodex === null ? "none" : `${realCodex.source} ${realCodex.version} shell=${realCodex.needsShell}`}`);
  check("codex peek matches the resolve", codex.peekResolvedCodexCli() === realCodex);
  if (realCodex !== null) {
    check("codexCliIdentity is command@version", codex.codexCliIdentity(realCodex) === `${realCodex.command}@${realCodex.version}`);
  }
  codex.forgetResolvedCodexCli();
  check("forgetResolvedCodexCli clears it", codex.peekResolvedCodexCli() === undefined);
  const realClaude = await claude.resolveClaudeCli();
  console.log(`      claude on this machine: ${realClaude === null ? "none" : `${realClaude.source} ${realClaude.version} shell=${realClaude.needsShell}`}`);
  const realOpenCode = await opencode.resolveOpenCodeCli();
  console.log(`      opencode on this machine: ${realOpenCode === null ? "none" : `${realOpenCode.source} ${realOpenCode.version} shell=${realOpenCode.needsShell}`}`);
  check("opencode peek matches the resolve", opencode.peekResolvedOpenCodeCli() === realOpenCode);
}

main()
  .catch((error) => {
    failed++;
    console.log(`FAIL  uncaught: ${error?.stack ?? error}`);
  })
  .finally(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
    process.exit(failed === 0 ? 0 : 1);
  });
