// A hidden VS Code with a home, settings and extensions of its own, to try a packed .vsix in. Hidden, it takes
// nobody's focus, and what its status bar holds is the same. Windows only.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const APP = join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code");
const QUIET = {
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "extensions.autoUpdate": "off",
  "extensions.autoCheckUpdates": false,
  "workbench.startupEditor": "none",
  "security.workspace.trust.enabled": false,
  "git.enabled": false,
  "chat.disableAIFeatures": true,
  "wat321.notifications.mode": "Off",
};
const STATUS_BAR = `JSON.stringify([...document.querySelectorAll(".statusbar-item")].filter((e) => /wat321/i.test(e.id)).map((e) => ({
  id: e.id,
  text: e.textContent.trim(),
  icons: [...e.querySelectorAll(".codicon")].map((i) => i.className.replace(/codicon-?/g, "").trim()).join(" "),
})))`;

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** False when it isn't true after that many seconds. */
export async function until(isTrue, seconds) {
  for (let i = 0; i < seconds * 4; i++) {
    if (await isTrue()) return true;
    await sleep(250);
  }
  return false;
}
let ports = 9300 + (process.pid % 500);

export class HiddenWindow {
  #port;
  #ask;

  constructor(settings = {}) {
    this.root = mkdtempSync(join(tmpdir(), "wat321-window-"));
    this.home = join(this.root, "home");
    this.workspace = join(this.home, "work", "project");
    for (const folder of [this.workspace, join(this.root, "data", "User")]) mkdirSync(folder, { recursive: true });
    this.settingsPath = join(this.root, "data", "User", "settings.json");
    writeFileSync(this.settingsPath, JSON.stringify({ ...QUIET, ...settings }));
    // One that's started from inside VS Code must not inherit its marks.
    const env = Object.entries(process.env).filter(([key]) => !/^(VSCODE|ELECTRON|CLAUDE)/i.test(key));
    // FRICTION: Codex asks Windows for the user's folder and not the environment, so without its own variable it
    // would work in the real one, with the user's account and history.
    this.env = { ...Object.fromEntries(env), USERPROFILE: this.home, HOME: this.home, CODEX_HOME: join(this.home, ".codex") };
    this.folders = ["--user-data-dir", join(this.root, "data"), "--extensions-dir", join(this.root, "ext")];
  }

  install(vsix) {
    const command = [join(APP, "bin", "code.cmd"), ...this.folders, "--install-extension", resolve(vsix), "--force"];
    const result = spawnSync(command.map((word) => `"${word}"`).join(" "), { env: this.env, shell: true, encoding: "utf8" });
    if (!/successfully installed/i.test(result.stdout)) throw new Error(`not installed: ${result.stdout}${result.stderr}`);
  }

  async open() {
    this.#port = ports++;
    const flags = [`--remote-debugging-port=${this.#port}`, "--remote-allow-origins=*", "--skip-welcome", "--skip-release-notes", "--new-window"];
    spawn(join(APP, "Code.exe"), [...this.folders, ...flags, this.workspace], { env: this.env, stdio: "ignore", windowsHide: true });
    for (let i = 0; i < 80; i++) {
      const pages = (await this.#get("list")) ?? [];
      const page = pages.find(({ type, url }) => type === "page" && /workbench/.test(url));
      if (page) return void (this.#ask = await connect(page.webSocketDebuggerUrl));
      await sleep(500);
    }
    throw new Error("the window never came up");
  }

  /** WAT321's items in the status bar, in their order. */
  async items() {
    const answer = await this.#ask("Runtime.evaluate", { expression: STATUS_BAR });
    return JSON.parse(answer?.result?.value ?? "[]");
  }

  /** The item whose id holds `name`. */
  async item(name) {
    return (await this.items()).find(({ id }) => id.toLowerCase().includes(name)) ?? { text: "(not there)", icons: "" };
  }

  async screenshot(file) {
    const image = await this.#ask("Page.captureScreenshot", { format: "png" });
    if (image?.data) writeFileSync(file, Buffer.from(image.data, "base64"));
  }

  /** Every line of the window's log about WAT321, whichever start it's from. */
  log() {
    const logs = join(this.root, "data", "logs");
    const files = readdirSync(logs, { recursive: true }).filter((file) => /exthost\.log$/.test(file));
    return files.flatMap((file) => readFileSync(join(logs, file), "utf8").split("\n")).filter((line) => /wat321/i.test(line));
  }

  async close() {
    const browser = await this.#get("version");
    if (browser) await (await connect(browser.webSocketDebuggerUrl))("Browser.close");
    await sleep(3000);
    await this.kill();
  }

  /** Ends it on the spot, as a crash does. */
  async kill() {
    // Only processes that carry this window's own folder in their command line.
    const own = `Get-CimInstance Win32_Process -Filter "Name='Code.exe'" | Where-Object { $_.CommandLine -like '*${basename(this.root)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    spawnSync("powershell.exe", ["-NoProfile", "-Command", own]);
    await sleep(1000);
  }

  /** Closes it and deletes all it had. True once nothing is left. */
  async remove() {
    await this.close();
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    return !existsSync(this.root);
  }

  #get(what) {
    return fetch(`http://127.0.0.1:${this.#port}/json/${what}`).then((answer) => answer.json(), () => null);
  }
}

/** Returns what sends a command to a page or the browser. An answer that never comes is null. */
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () => fail(new Error("no connection to the window"));
  });
  const waiting = new Map();
  let ids = 0;
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    waiting.get(id)?.(result ?? error);
    waiting.delete(id);
  };
  return (method, params = {}) => {
    const id = ++ids;
    const answer = new Promise((done) => waiting.set(id, done));
    socket.send(JSON.stringify({ id, method, params }));
    return Promise.race([answer, sleep(8000).then(() => null)]);
  };
}
