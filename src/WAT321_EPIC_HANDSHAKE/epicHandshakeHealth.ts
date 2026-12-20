import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { SETTING } from "../engine/settingsKeys";
import { peekResolvedClaudeCli } from "../shared/providers/claude/cliResolver";
import { peekResolvedCodexCli } from "../shared/providers/codex/cliResolver";
import { peekResolvedOpenCodeCli } from "../shared/providers/opencode/cliResolver";
import type { ResolvedCli } from "../shared/providers/cliResolver";
import { EPIC_HANDSHAKE_DIR } from "../engine/wat321Paths";
import type { BridgeThreadRecord } from "./codexThread/threadRecord";

/**
 * Health command surface for the Epic Handshake tier. Renders enabled
 * state, resolved CLI binaries with semver tags, and per-workspace
 * bridge-thread records into the diagnostic output channel. Spawns
 * nothing: each version is the line its resolver already read.
 */

/** The semver-ish part of a `--version` line. CLIs vary: "1.14.39",
 * "claude-code 2.1.128", "codex-cli 0.124.0", "opencode v2.6.4". */
function versionTagOf(versionLine: string): string {
  const match = versionLine.match(/(\d+\.\d+\.\d+[\w.+-]*)/);
  if (match) return ` v${match[1]}`;
  return versionLine.length > 0 ? ` ${versionLine.slice(0, 30)}` : "";
}

export function appendEpicHandshakeHealth(lines: string[]): void {
  const enabled = vscode.workspace
    .getConfiguration("wat321")
    .get<boolean>(SETTING.epicHandshakeEnabled, false);
  lines.push("");
  lines.push("Epic Handshake");
  lines.push("-".repeat(30));
  lines.push(`  enabled: ${enabled}`);
  lines.push("  architecture: sync MCP bridge (Claude -> Codex forward direction)");

  // Where each CLI resolves from, for "which claude or codex is this?".
  // A binary the provider's extension bundles stands in when PATH has
  // none. The report probes nothing itself, so a CLI nothing in this
  // window has needed yet reads "not yet probed".
  const claude = peekResolvedClaudeCli();
  const codex = peekResolvedCodexCli();
  const opencode = peekResolvedOpenCodeCli();
  const renderResolved = (label: string, r: ResolvedCli | null | undefined): string => {
    if (r === undefined) return `  ${label}: not yet probed`;
    if (r === null) return `  ${label}: not found (install Marketplace extension or standalone CLI)`;
    return `  ${label}: ${r.source}${versionTagOf(r.version)} (${r.command})`;
  };
  lines.push(renderResolved("claude CLI  ", claude));
  lines.push(renderResolved("codex CLI   ", codex));
  lines.push(renderResolved("opencode CLI", opencode));

  if (!enabled) return;

  // Scan bridge-thread records for all workspaces on this machine.
  if (!existsSync(EPIC_HANDSHAKE_DIR)) {
    lines.push("  state: no on-disk state yet (nothing dispatched)");
    return;
  }

  let files: string[];
  try {
    files = readdirSync(EPIC_HANDSHAKE_DIR).filter(
      (f) => f.startsWith("bridge-thread.") && f.endsWith(".json")
    );
  } catch {
    lines.push("  state: unreadable");
    return;
  }

  if (files.length === 0) {
    lines.push("  state: no bridge threads yet");
    return;
  }

  for (const f of files) {
    try {
      const raw = readFileSync(join(EPIC_HANDSHAKE_DIR, f), "utf8");
      const rec = JSON.parse(raw) as BridgeThreadRecord;
      lines.push(`  workspace:     ${rec.workspacePath}`);
      lines.push(`    session:     S${rec.sessionCounter}${rec.threadId !== null ? ` (${rec.threadId.slice(0, 8)}...)` : " (null - fresh on next prompt)"}`);
      if (rec.lastSuccessAt) {
        lines.push(`    lastSuccess: ${new Date(rec.lastSuccessAt).toLocaleString()}`);
      }
      if ((rec.consecutiveFailures ?? 0) > 0) {
        lines.push(`    failures:    ${rec.consecutiveFailures} consecutive`);
        lines.push(`    lastError:   ${rec.lastError ?? "(unknown)"}`);
      }
      if (rec.lastResetAt) {
        lines.push(`    lastReset:   ${new Date(rec.lastResetAt).toLocaleString()}`);
      }
    } catch {
      lines.push(`  workspace: ${f} unreadable`);
    }
  }
}
