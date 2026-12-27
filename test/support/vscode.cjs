// A stand-in for VS Code's API. What a test sets or looks at is under `standIn`.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const manifest = JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8"));
const declared = Object.assign({}, ...manifest.contributes.configuration.map((section) => section.properties));

const standIn = {
  /** Each scope's settings by full key. A folder's scope is its path. */
  settings: { user: {}, workspace: {} },
  /** True for a write a scope refuses, as a read-only settings file does. */
  refusesWrite: (_scope, _key) => false,
  statusBarItems: [],
  /** Every message shown, oldest first. */
  messages: [],
  /** What the user picks in the next dialogs, in their order. */
  answers: [],
  commands: new Map(),
  /** The ids passed to `executeCommand`, oldest first. */
  executed: [],
  outputChannels: [],
  secrets: new Map(),
  /** The folder of every extension that's installed beside this one, by its id. */
  extensions: {},
  reset() {
    this.settings = { user: {}, workspace: {} };
    this.refusesWrite = () => false;
    for (const list of [this.statusBarItems, this.messages, this.answers, this.executed, this.outputChannels]) list.length = 0;
    this.commands.clear();
    this.secrets.clear();
    vscode.workspace.workspaceFolders = undefined;
    vscode.workspace.workspaceFile = undefined;
  },
  /** Opens a workspace of these folders. */
  openFolders(...paths) {
    vscode.workspace.workspaceFolders = paths.map((path, index) => ({
      uri: vscode.Uri.file(path),
      name: path.split(/[\\/]/).pop(),
      index,
    }));
  },
};

/** An event source shaped like VS Code's. */
function event() {
  const listeners = new Set();
  const on = (listener) => {
    listeners.add(listener);
    return { dispose: () => void listeners.delete(listener) };
  };
  return [on, (value) => [...listeners].forEach((listener) => listener(value))];
}
const [onDidChangeConfiguration, configurationChanged] = event();
const [onDidChangeWorkspaceFolders] = event();
const [onDidChangeWindowState] = event();
const [onDidChangeSecret, secretChanged] = event();

function configuration(section, resource) {
  const { settings } = standIn;
  const folder = resource?.fsPath;
  const inspect = (key) => {
    const full = `${section}.${key}`;
    return {
      defaultValue: declared[full]?.default,
      globalValue: settings.user[full],
      workspaceValue: settings.workspace[full],
      workspaceFolderValue: folder === undefined ? undefined : settings[folder]?.[full],
    };
  };
  return {
    get(key, fallback) {
      const held = inspect(key);
      return held.workspaceFolderValue ?? held.workspaceValue ?? held.globalValue ?? held.defaultValue ?? fallback;
    },
    has: (key) => `${section}.${key}` in declared,
    inspect,
    async update(key, value, target) {
      const full = `${section}.${key}`;
      const scope = { [Target.Global]: "user", [Target.Workspace]: "workspace", [Target.WorkspaceFolder]: folder }[target];
      if (standIn.refusesWrite(scope, full)) throw new Error(`the ${scope} settings refused ${full}`);
      settings[scope] ??= {};
      if (value === undefined) delete settings[scope][full];
      else settings[scope][full] = value;
      configurationChanged({ affectsConfiguration: (query) => full === query || full.startsWith(`${query}.`) });
    },
  };
}

function statusBarItem(id, alignment, priority) {
  const item = { id, alignment, priority, name: undefined, text: "", tooltip: undefined, color: undefined, command: undefined, visible: false };
  item.show = () => void (item.visible = true);
  item.hide = () => void (item.visible = false);
  item.dispose = item.hide;
  standIn.statusBarItems.push(item);
  return item;
}

function outputChannel(name) {
  const channel = { name, lines: [] };
  for (const write of ["append", "appendLine", "trace", "debug", "info", "warn", "error"]) {
    channel[write] = (text) => void channel.lines.push(String(text));
  }
  channel.replace = (text) => void (channel.lines = [text]);
  for (const quiet of ["show", "hide", "clear", "dispose"]) channel[quiet] = () => {};
  standIn.outputChannels.push(channel);
  return channel;
}

const showMessage = async (text) => {
  standIn.messages.push(text);
  return standIn.answers.shift();
};
const watcher = () => {
  const never = () => ({ dispose() {} });
  return { onDidChange: never, onDidCreate: never, onDidDelete: never, dispose() {} };
};

class MarkdownString {
  constructor(value = "") {
    this.value = value;
  }
  appendMarkdown(text) {
    this.value += text;
    return this;
  }
  appendText(text) {
    return this.appendMarkdown(text);
  }
}

const Target = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };

const vscode = {
  ConfigurationTarget: Target,
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  QuickPickItemKind: { Separator: -1, Default: 0 },
  MarkdownString,
  ThemeIcon: class {
    constructor(id) {
      this.id = id;
    }
  },
  RelativePattern: class {
    constructor(base, pattern) {
      Object.assign(this, { base, pattern });
    }
  },
  Uri: { file: (path) => ({ scheme: "file", fsPath: path }) },
  env: { appName: "Visual Studio Code", uriScheme: "vscode", clipboard: { writeText: async () => {} } },
  workspace: {
    workspaceFolders: undefined,
    workspaceFile: undefined,
    getConfiguration: configuration,
    onDidChangeConfiguration,
    onDidChangeWorkspaceFolders,
    createFileSystemWatcher: watcher,
  },
  window: {
    state: { focused: true },
    onDidChangeWindowState,
    createStatusBarItem: statusBarItem,
    createOutputChannel: outputChannel,
    showInformationMessage: showMessage,
    showWarningMessage: showMessage,
    showErrorMessage: showMessage,
    showQuickPick: async () => standIn.answers.shift(),
    showInputBox: async () => standIn.answers.shift(),
    withProgress: async (_options, task) => task({ report() {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }),
  },
  commands: {
    registerCommand(id, run) {
      if (standIn.commands.has(id)) throw new Error(`command '${id}' already exists`);
      standIn.commands.set(id, run);
      return { dispose: () => void standIn.commands.delete(id) };
    },
    async executeCommand(id, ...args) {
      standIn.executed.push(id);
      return standIn.commands.get(id)?.(...args);
    },
  },
  extensions: {
    getExtension(id) {
      if (id === "WillyDrucker.wat321") return { packageJSON: manifest };
      const folder = standIn.extensions[id];
      return folder && { extensionUri: vscode.Uri.file(folder) };
    },
  },
};

/** What VS Code hands to `activate`. */
function extensionContext() {
  return {
    subscriptions: [],
    extensionPath: join(__dirname, "..", ".."),
    secrets: {
      get: async (key) => standIn.secrets.get(key),
      store: async (key, value) => {
        standIn.secrets.set(key, value);
        secretChanged({ key });
      },
      delete: async (key) => {
        standIn.secrets.delete(key);
        secretChanged({ key });
      },
      onDidChange: onDidChangeSecret,
    },
  };
}

module.exports = Object.assign(vscode, { standIn, extensionContext });
