// The real Codex program behind a packed .vsix in a real VS Code, with a model of our own in place of OpenAI's. No
// account is used and nothing leaves the PC. It shows what Claude gets back from a plain turn, from one with a
// sub-agent, from one that's cancelled, and from one that VS Code crashes on. It needs the Codex CLI, and a minute.
// Usage: node test/window/codexTurns.mjs <file.vsix>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startServer } from "../support/bridgeServer.mjs";
import { check, report } from "./checks.mjs";
import { HiddenWindow, until } from "./hiddenWindow.mjs";
import { ANSWERS, startLocalModel } from "./localModel.mjs";

const [, , vsix] = process.argv;
const model = await startLocalModel();
const window = new HiddenWindow({ "wat321.epicHandshake.enabled": true });
mkdirSync(join(window.home, ".codex"), { recursive: true });
writeFileSync(join(window.home, ".codex", "config.toml"), model.config);
let server = null;

/** What Claude gets, without its own question above the answer. */
async function ask(prompt, more = {}) {
  const { text, isError } = await server.call("wat321_ask", { alias: "Codex", timeout_sec: 90, prompt, ...more }).result;
  return { text: text.replace(/^(> .*\n)+/, "").trim(), isError: isError === true };
}
const isAnswer = (seen, text) => seen.text === text && !seen.isError;
const collect = async () => (await server.call("wat321_bridge").result).text;

try {
  window.install(vsix);
  await window.open();
  const entry = join(window.workspace, ".mcp.json");
  check("the bridge tells Claude where its server is", await until(() => existsSync(entry), 60));
  const { env, args } = JSON.parse(readFileSync(entry, "utf8")).mcpServers.wat321;
  server = await startServer({ ...window.env, ...env }, args[0]);

  const plain = await ask("Say hello");
  check("a question gets its answer", isAnswer(plain, ANSWERS.plain), plain);
  const own = await ask("Use a sub-agent");
  check("the answer is Codex's own and not its sub-agent's", isAnswer(own, ANSWERS.withHelper), own);

  await ask("Say it later", { fire_and_forget: true });
  const isThere = await until(async () => (await collect()).includes(ANSWERS.plain), 20);
  const after = await collect();
  check("a reply nobody waited for is there once", isThere && !after.includes(ANSWERS.plain), after);

  const flag = join(window.home, ".wat321", "epic-handshake", `cancel.${env.WAT321_WORKSPACE_ID}.flag`);
  const cancelled = ask("Answer slowly, and I'll cancel");
  await until(() => model.timesAsked("I'll cancel") === 1, 20);
  writeFileSync(flag, new Date().toISOString());
  const stopped = await cancelled;
  check("a cancel stops its turn", stopped.isError && /^Cancelled by user/.test(stopped.text), stopped);
  const next = await ask("Say hello after a cancel");
  check("and not the next one", isAnswer(next, ANSWERS.plain), next);

  const crashed = ask("Answer slowly, and VS Code crashes");
  await until(() => model.timesAsked("VS Code crashes") === 1, 20);
  await window.kill();
  await window.open();
  const cutOff = await crashed;
  check("after a crash Claude hears that the turn was cut off", cutOff.isError && /VS Code closed or reloaded/.test(cutOff.text), cutOff);
  const again = await ask("Say hello after a crash");
  check("the next question gets its answer", isAnswer(again, ANSWERS.plain), again);
  check("and the one from before the crash never ran again", model.timesAsked("VS Code crashes") === 1, model.timesAsked("VS Code crashes"));

  const errors = window.log().filter((line) => /\[error\]/i.test(line));
  check("no error in the window's log", errors.length === 0, errors);
} catch (error) {
  check("the script ran to its end", false, error.stack);
}
await server?.stop();
check("nothing of the window is left", await window.remove());
model.stop();
report(`Codex turns in ${basename(vsix)}`);
