import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import {
  adaptiveFlagPath,
  cancelFlagPath,
  fireAndForgetFlagPath,
  inboxClaudeDir,
  inboxCodexDir,
  INBOX_CLAUDE_ROOT,
  INBOX_CODEX_ROOT,
  inFlightFlagPath,
  LEGACY_FLAG_PATHS,
  pausedFlagPath,
  processingFlagPath,
  returningFlagPath,
  sentClaudeDir,
  sentCodexDir,
  suppressCodexToastFlagPath,
  waitModeFlashFlagPath,
} from "../epicHandshakePaths";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";
import { parseEnvelope } from "../codexTurn/envelope";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { workspaceHash } from "../../engine/workspaceHash";

/**
 * Activate-time housekeeping, run before the dispatcher starts so it
 * never picks up another workspace's envelope or shows a flag a crash
 * left behind. `migrateLegacyEnvelopes` moves envelopes from the old
 * layout with no workspace folders into their workspace's folder.
 * `clearStaleRuntimeFiles` removes this workspace's short-lived flags
 * and retires the old root-level ones. Pending replies, the paused
 * flag, and the adaptive flag survive.
 */

/** Move root-level envelopes into their workspace's folder, routed by
 * the envelope's own `workspace_path`. One that names no workspace or
 * cannot be parsed is archived under `sent/<kind>/legacy/`. */
export function migrateLegacyEnvelopes(logger: EpicHandshakeLogger): void {
  migrateLegacyDir(INBOX_CODEX_ROOT, "codex", logger);
  migrateLegacyDir(INBOX_CLAUDE_ROOT, "claude", logger);
}

function migrateLegacyDir(
  rootDir: string,
  kind: "codex" | "claude",
  logger: EpicHandshakeLogger
): void {
  if (!existsSync(rootDir)) return;
  let entries: string[];
  try {
    entries = readdirSync(rootDir);
  } catch {
    return;
  }
  let migrated = 0;
  let orphaned = 0;
  for (const f of entries) {
    // Skip subdirectories (the new partitioned layout) and non-md.
    const src = join(rootDir, f);
    if (!f.endsWith(".md")) continue;
    try {
      if (!statSync(src).isFile()) continue;
    } catch {
      continue;
    }

    // Parse to recover workspace identity.
    let envWsHash: string | null = null;
    try {
      const env = parseEnvelope(readFileSync(src, "utf8"));
      if (env?.workspacePath) envWsHash = workspaceHash(env.workspacePath);
    } catch {
      // unparseable - falls through to orphan path
    }

    const dest =
      envWsHash !== null
        ? kind === "codex"
          ? join(inboxCodexDir(envWsHash), f)
          : join(inboxClaudeDir(envWsHash), f)
        : kind === "codex"
          ? join(sentCodexDir("legacy"), f)
          : join(sentClaudeDir("legacy"), f);

    try {
      const destDir = dirname(dest);
      if (!existsSync(destDir)) mkdirSync(destDir, { recursive: true });
      // The source is the only copy until the write lands.
      if (!writeFileAtomic(dest, readFileSync(src))) continue;
      unlinkSync(src);
      if (envWsHash !== null) migrated++;
      else orphaned++;
    } catch {
      // best-effort per file
    }
  }
  if (migrated > 0 || orphaned > 0) {
    logger.info(
      `legacy ${kind} envelope migration: ${migrated} routed to workspace subfolders, ${orphaned} archived as orphans`
    );
  }
}

/** Copy an old account-wide flag into this window's per-workspace path,
 * unless the workspace already has its own. The sweep below removes the
 * original, so only the first window to activate inherits it. */
function migrateLegacyFlag(globalPath: string, perWorkspacePath: string): void {
  try {
    if (!existsSync(globalPath)) return;
    if (existsSync(perWorkspacePath)) return;
    let body: string;
    try {
      body = readFileSync(globalPath, "utf8");
    } catch {
      return;
    }
    writeFileAtomic(perWorkspacePath, body);
  } catch {
    // best-effort
  }
}

/** Remove the short-lived flags a crash or abrupt exit could leave
 * misleading, once on activate. Pending late replies are kept: one that
 * landed just before a restart must still be delivered, and the
 * mailbox's own age sweep handles the stale ones. history: #64. */
export function clearStaleRuntimeFiles(): void {
  const ws0 = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const hash = ws0 ? workspaceHash(ws0) : null;
  try {
    if (hash) {
      const removeIfExists = (path: string): void => {
        if (existsSync(path)) unlinkSync(path);
      };
      removeIfExists(inFlightFlagPath(hash));
      removeIfExists(processingFlagPath(hash));
      removeIfExists(returningFlagPath(hash));
      removeIfExists(cancelFlagPath(hash));
      removeIfExists(waitModeFlashFlagPath(hash));
      // A leftover suppress flag would swallow this session's first
      // Codex toast.
      removeIfExists(suppressCodexToastFlagPath(hash));
    }
    // The old account-wide paused and adaptive flags were persistent,
    // so this window inherits them before the sweep removes them.
    if (hash) {
      migrateLegacyFlag(
        join(EPIC_HANDSHAKE_DIR, "paused.flag"),
        pausedFlagPath(hash)
      );
      migrateLegacyFlag(
        join(EPIC_HANDSHAKE_DIR, "adaptive.flag"),
        adaptiveFlagPath(hash)
      );
    }
    for (const legacyPath of LEGACY_FLAG_PATHS) {
      if (existsSync(legacyPath)) unlinkSync(legacyPath);
    }
    // Fire-and-forget lasts one session, so a fresh window starts in
    // the default mode. The adaptive and paused flags are kept.
    if (hash) {
      const ffPath = fireAndForgetFlagPath(hash);
      if (existsSync(ffPath)) unlinkSync(ffPath);
    }
  } catch {
    // best-effort
  }
}
