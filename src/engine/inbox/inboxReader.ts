import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BridgeTarget } from "../bridgeTypes";
import { parseEnvelope, type Envelope } from "./envelope";
import { allInboundDirs, sentDir } from "./inboxPaths";

/**
 * Reads the replies waiting in every backend's inbox. A late reply is
 * one whose `wat321_ask` already returned: a fire-and-forget dispatch,
 * a timeout, or an abort. The user collects it through `wat321_bridge()`
 * or the status bar's late-reply picker.
 */

/** A reply younger than this is not counted. A wait that is still
 * polling takes its own reply within a poll tick, and counting it first
 * would flash the mail icon for a reply about to be delivered. */
const LATE_REPLY_THRESHOLD_MS = 1_000;

export interface DrainedReply {
  target: BridgeTarget;
  filename: string;
  fullPath: string;
  envelope: Envelope;
  /** Where the reply goes once delivered. */
  sentDestPath: string;
  sizeKb: number;
  /** Same as `envelope.body`. */
  body: string;
  /** Same as `envelope.createdAt`. */
  createdAt: string;
  /** When the file landed. */
  mtimeMs: number;
  /** The envelope's intent. One without it reads as `reply` for Codex,
   * else `ff-reply`, or `ff-error` when the dispatch failed. */
  intent: string;
}

/** Every `.md` file in the workspace's inboxes whose modified time
 * passes `predicate`. */
function walkInboundFiles(
  workspacePath: string | null,
  predicate: (mtimeMs: number) => boolean
): { target: BridgeTarget; dir: string; filename: string; fullPath: string; mtimeMs: number; size: number }[] {
  const out: {
    target: BridgeTarget;
    dir: string;
    filename: string;
    fullPath: string;
    mtimeMs: number;
    size: number;
  }[] = [];
  for (const { target, dir } of allInboundDirs(workspacePath)) {
    try {
      if (!existsSync(dir)) continue;
      for (const filename of readdirSync(dir)) {
        if (!filename.endsWith(".md")) continue;
        const fullPath = join(dir, filename);
        try {
          const st = statSync(fullPath);
          if (!predicate(st.mtimeMs)) continue;
          out.push({
            target,
            dir,
            filename,
            fullPath,
            mtimeMs: st.mtimeMs,
            size: st.size,
          });
        } catch {
          // skip unreadable entries
        }
      }
    } catch {
      // skip unreadable dirs
    }
  }
  return out;
}

/** How many replies are pending across the workspace's inboxes, and the
 * time since the newest landed, null with none. Both come from one
 * walk, so they describe the same moment. */
export function summarizeLateReplies(workspacePath: string | null): {
  pendingCount: number;
  newestAgeMs: number | null;
} {
  if (!workspacePath) return { pendingCount: 0, newestAgeMs: null };
  const now = Date.now();
  const cutoff = now - LATE_REPLY_THRESHOLD_MS;
  const pending = walkInboundFiles(workspacePath, (m) => m < cutoff);
  let newest = 0;
  for (const f of pending) {
    if (f.mtimeMs > newest) newest = f.mtimeMs;
  }
  return { pendingCount: pending.length, newestAgeMs: newest === 0 ? null : now - newest };
}

/** The pending replies, parsed, for the picker. A file that does not
 * parse is skipped so one corrupt reply cannot break the list. */
export function listLateReplies(workspacePath: string | null): DrainedReply[] {
  if (!workspacePath) return [];
  const cutoff = Date.now() - LATE_REPLY_THRESHOLD_MS;
  const out: DrainedReply[] = [];
  for (const f of walkInboundFiles(workspacePath, (m) => m < cutoff)) {
    try {
      const raw = readFileSync(f.fullPath, "utf8");
      const env = parseEnvelope(raw);
      if (env === null) continue;
      out.push({
        target: f.target,
        filename: f.filename,
        fullPath: f.fullPath,
        envelope: env,
        sentDestPath: join(sentDir(f.target, workspacePath), f.filename),
        sizeKb: Math.ceil(f.size / 1024),
        body: env.body,
        createdAt: env.createdAt,
        mtimeMs: f.mtimeMs,
        intent:
          env.intent ||
          (env.error
            ? "ff-error"
            : env.target === "codex"
              ? "reply"
              : "ff-reply"),
      });
    } catch {
      // skip malformed / unreadable
    }
  }
  return out;
}
