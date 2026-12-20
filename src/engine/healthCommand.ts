import * as vscode from "vscode";
import type { ProviderKey } from "./contracts";
import type { EngineContext } from "./engineContext";
import {
  formatEpoch,
  renderNotifications,
  renderProvider,
  renderRuntimeProbes,
} from "./healthReportSections";
import { getAppUserModelID } from "./notifications/windowsToastProcess";

/**
 * [WAT-DEBUG] The `WAT321: Show Provider Health` command. It prints a
 * read-only report of every provider, recent lifecycle transitions,
 * recent notification decisions, the Windows toast identity, and the
 * runtime versions. A search for `[WAT-DEBUG]` lists every diagnostic
 * surface.
 */

const COMMAND_ID = "wat321.showProviderHealth";
const TRANSITION_RING_SIZE = 20;

/** Health sections owned by tools, such as Epic Handshake. A tool
 * registers one at activate, so the engine imports no tool. */
type HealthSectionFn = (lines: string[]) => void;
const healthSections: HealthSectionFn[] = [];

export function registerHealthSection(fn: HealthSectionFn): vscode.Disposable {
  healthSections.push(fn);
  return {
    dispose: () => {
      const i = healthSections.indexOf(fn);
      if (i >= 0) healthSections.splice(i, 1);
    },
  };
}

interface Transition {
  at: number;
  event: string;
  provider?: ProviderKey;
}

const transitions: Transition[] = [];
let panel: vscode.OutputChannel | null = null;

function recordTransition(entry: Transition): void {
  transitions.push(entry);
  if (transitions.length > TRANSITION_RING_SIZE) {
    transitions.splice(0, transitions.length - TRANSITION_RING_SIZE);
  }
}

function renderTransitions(lines: string[]): void {
  lines.push("Recent lifecycle transitions");
  lines.push("-".repeat(30));
  if (transitions.length === 0) {
    lines.push("(none yet this session)");
    return;
  }
  for (const t of transitions) {
    const who = t.provider ? ` ${t.provider}` : "";
    lines.push(`  ${formatEpoch(t.at)}  ${t.event}${who}`);
  }
}

function renderHealthReport(ctx: EngineContext): string[] {
  const lines: string[] = [
    "WAT321 Provider Health",
    "=".repeat(30),
    "",
    `Activated provider groups: ${ctx.providers.activeCount()}`,
  ];

  if (process.platform === "win32") {
    // A toast id that does not match the host is the usual reason a
    // toast is dropped on a VS Code fork, so it sits near the top. It is
    // resolved by the first toast and reads pending until then.
    const aumid = getAppUserModelID() || "(pending - no toast fired yet)";
    lines.push(`Host appName:    ${vscode.env.appName}`);
    lines.push(`Host uriScheme:  ${vscode.env.uriScheme}`);
    lines.push(`Toast AUMID:     ${aumid}`);
  }

  lines.push("");
  renderRuntimeProbes(lines);
  lines.push("");
  for (const key of ctx.providers.keys()) {
    renderProvider(ctx, key, lines);
    lines.push("");
  }
  renderTransitions(lines);
  lines.push("");
  renderNotifications(lines);
  lines.push("");
  for (const fn of healthSections) {
    try {
      fn(lines);
    } catch {
      lines.push("  (health section errored)");
    }
  }
  lines.push("");
  lines.push(`Timestamp: ${new Date().toLocaleString()}`);
  return lines;
}

export function registerHealthCommand(
  context: vscode.ExtensionContext,
  getCtx: () => EngineContext | null
): void {
  const ctxOnInit = getCtx();
  if (ctxOnInit) {
    const { events } = ctxOnInit;
    context.subscriptions.push(
      events.on("provider.activated", (p) => recordTransition({ at: Date.now(), event: "activated", provider: p.provider })),
      events.on("provider.deactivated", (p) => recordTransition({ at: Date.now(), event: "deactivated", provider: p.provider })),
      events.on("provider.connected", (p) => recordTransition({ at: Date.now(), event: "connected", provider: p.provider })),
      events.on("provider.disconnected", (p) => recordTransition({ at: Date.now(), event: "disconnected", provider: p.provider })),
      events.on("engine.reset", () => recordTransition({ at: Date.now(), event: "engine.reset" })),
    );
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(COMMAND_ID, () => {
      const ctx = getCtx();
      if (!ctx) {
        void vscode.window.showWarningMessage("WAT321 engine not initialized.");
        return;
      }
      // One channel for the session. A new one per run would stack
      // duplicate entries in the Output dropdown.
      panel ??= vscode.window.createOutputChannel("WAT321 Health");
      panel.replace(renderHealthReport(ctx).join("\n"));
      panel.show();
    }),
    {
      dispose: () => {
        panel?.dispose();
        panel = null;
      },
    }
  );
}
