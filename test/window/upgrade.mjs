// The way up from an installed version to a packed one, in a real VS Code with the bridge on. Claude's old
// server runs on all the while, the new one starts from the same entry, and what the old version left goes
// once nothing holds it. Each old version has a window of its own, side by side. About three minutes.
// Usage: node test/window/upgrade.mjs <new.vsix> <old.vsix>...
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { startServer } from "../support/bridgeServer.mjs";
import { check, report } from "./checks.mjs";
import { HiddenWindow, sleep, until } from "./hiddenWindow.mjs";

const [, , newest, ...olds] = process.argv;
/** The clean-up starts a minute after the install. */
const CLEANUP_S = 80;
const SHIPPED = ["channel.mjs", "codex"];

/** Keeps a file open the way a virus scanner can, so nobody deletes it, until it's let go. */
function hold(file) {
  const script = `$f = [IO.File]::Open('${file}', 'Open', 'Read', 'None'); [Console]::Out.WriteLine('held'); [Console]::In.ReadLine() | Out-Null; $f.Close()`;
  const holder = spawn("powershell.exe", ["-NoProfile", "-Command", script], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  return new Promise((done) => {
    holder.stdout.once("data", () => done(() => new Promise((gone) => (holder.once("exit", gone), holder.stdin.end("\n")))));
  });
}

/** True when a server lists its tools and answers every page it has. */
async function answers(server) {
  const { tools } = await server.request("tools/list");
  const { resources } = await server.request("resources/list");
  const pages = await Promise.all(resources.map(({ uri }) => server.request("resources/read", { uri })));
  return tools.length > 0 && pages.length > 0 && pages.every(({ contents }) => contents?.[0]?.text.length > 0);
}

async function upgrade(old) {
  const from = basename(old, ".vsix");
  const say = (what, ok, seen) => check(`${from}: ${what}`, ok, seen);
  const window = new HiddenWindow({ "wat321.epicHandshake.enabled": true });
  const installed = join(window.home, ".wat321", "bridge", "bin");
  const entryPath = join(window.workspace, ".mcp.json");
  const settings = () => JSON.parse(readFileSync(window.settingsPath, "utf8"));
  const servers = [];
  /** The ids in the status bar, once none has come for three seconds. */
  const items = async () => {
    let ids = [];
    for (let quiet = 0; quiet < 6; await sleep(500)) {
      const now = (await window.items()).map(({ id }) => id).sort();
      quiet = now.length > 0 && now.join() === ids.join() ? quiet + 1 : 0;
      ids = now;
    }
    return ids;
  };
  const start = async () => {
    const { env, args } = JSON.parse(readFileSync(entryPath, "utf8")).mcpServers.wat321;
    servers.push(await startServer({ ...window.env, ...env }, args[0]));
    return servers.at(-1);
  };
  try {
    window.install(old);
    await window.open();
    say("it installs its bridge", await until(() => existsSync(entryPath), 60));
    const entry = readFileSync(entryPath, "utf8");
    const oldServer = await start();
    say("its server answers", await answers(oldServer));
    const before = { items: await items(), settings: settings() };
    const held = join(installed, "node_modules", "zod", "package.json");
    // A version that came as single files has no packages, and leaves nothing.
    const hasPackages = existsSync(held);
    const letGo = hasPackages ? await hold(held) : async () => {};
    await window.close();

    window.install(newest);
    await window.open();
    const folder = readdirSync(join(window.root, "ext")).filter((name) => /wat321/.test(name)).sort().at(-1);
    const shipped = readFileSync(join(window.root, "ext", folder, "dist", "bridge", "channel.mjs"));
    say(`${folder} puts its server in place`, await until(() => readFileSync(join(installed, "channel.mjs")).equals(shipped), 30));
    say("the old one still answers", await answers(oldServer));
    const newServer = await start();
    say("the new one starts from the same entry", readFileSync(entryPath, "utf8") === entry && (await answers(newServer)));

    const left = () => readdirSync(installed).filter((name) => !SHIPPED.includes(name));
    if (hasPackages) await until(() => left().length <= 1 && !existsSync(join(installed, "node_modules", "ajv")), CLEANUP_S);
    else await sleep(CLEANUP_S * 1000);
    await sleep(2000);
    if (hasPackages) say("only the file something holds is left", left().join() === "node_modules" && existsSync(held), left());
    else say("nothing old is left", left().length === 0, left());
    say("both servers still answer", (await answers(oldServer)) && (await answers(newServer)));
    await letGo();
    await window.close();
    await window.open();
    say("the next start takes that one too", await until(() => left().length === 0, CLEANUP_S), left());
    say("and the servers still answer", (await answers(oldServer)) && (await answers(await start())));

    const after = { items: await items(), settings: settings() };
    say("the status bar and the settings are as they were", isDeepStrictEqual(after, before), { before, after });
    const errors = window.log().filter((line) => /\[error\]/i.test(line));
    say("no error in the window's log", errors.length === 0, errors);
  } catch (error) {
    say("the script ran to its end", false, error.stack);
  }
  for (const server of servers) await server.stop();
  say("nothing of the window is left", await window.remove());
}

await Promise.all(olds.map(upgrade));
report(`up to ${basename(newest)}`);
