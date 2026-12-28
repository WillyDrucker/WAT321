import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BridgeTarget } from "../bridgeTypes";
import { writeFileAtomic } from "../fs/atomicWrite";
import { alone } from "../fs/exclusive";
import { setFlag } from "../fs/flagFile";
import { removeFile } from "../fs/remove";
import { parseEnvelope, serializeEnvelope, type Envelope } from "./envelope";
import { BRIDGE_TARGETS, mailFolders } from "./mailFolders";
import { awaitedReplies } from "./replyWait";

/**
 * Replies nobody waits for any more: their caller didn't wait, gave up, or was cancelled. They lie in the
 * inbox until Claude or the user collects them.
 */

export interface LateReply {
  path: string;
  deliveredPath: string;
  envelope: Envelope;
  arrivedAt: number;
  sizeKb: number;
}

/** The oldest first. One that a running wait is about to take isn't among them. */
export function listLateReplies(workspaceId: string, targets: readonly BridgeTarget[] = BRIDGE_TARGETS): LateReply[] {
  const isAwaited = awaitedReplies(workspaceId);
  return targets
    .flatMap((target) => repliesOf(target, workspaceId))
    .filter(({ envelope, arrivedAt }) => !isAwaited(envelope.replyToId, arrivedAt))
    .sort((a, b) => a.arrivedAt - b.arrivedAt);
}

/** The reply to one prompt, whoever waits for it. */
export function findReply(target: BridgeTarget, workspaceId: string, promptId: string): LateReply | null {
  return repliesOf(target, workspaceId).find(({ envelope }) => envelope.replyToId === promptId) ?? null;
}

function repliesOf(target: BridgeTarget, workspaceId: string): LateReply[] {
  const { replies, delivered } = mailFolders(target, workspaceId);
  let names: string[];
  try {
    names = readdirSync(replies).filter((name) => name.endsWith(".md"));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(replies, name);
    if (wasHandedOver(path)) return [];
    try {
      const envelope = parseEnvelope(readFileSync(path, "utf8"));
      const { mtimeMs, size } = statSync(path);
      return envelope === null
        ? []
        : [{ path, deliveredPath: join(delivered, name), envelope, arrivedAt: mtimeMs, sizeKb: Math.ceil(size / 1024) }];
    } catch {
      // collected just now
      return [];
    }
  });
}

/** Beside a reply that was handed over and is still there, as on Windows while another program has it open. */
const handedOverMarkerOf = (path: string): string => `${path}.done`;

/** One that couldn't be deleted then is tried again here. */
function wasHandedOver(path: string): boolean {
  const marker = handedOverMarkerOf(path);
  if (!existsSync(marker)) return false;
  if (removeFile(path)) removeFile(marker);
  return true;
}

/**
 * Takes a reply out of the inbox for this reader alone. False when somebody else has it. One that can't be
 * moved is deleted, and one that can't even be deleted is handed over all the same, once.
 */
export function takeReply({ path, deliveredPath }: LateReply): boolean {
  const taken = alone(path, () => {
    if (!existsSync(path) || wasHandedOver(path)) return false;
    try {
      mkdirSync(dirname(deliveredPath), { recursive: true });
      renameSync(path, deliveredPath);
      return true;
    } catch {
      // another program may hold it open
    }
    if (!removeFile(path)) setFlag(handedOverMarkerOf(path));
    return true;
  });
  return taken ?? false;
}

/** Puts back a reply that was taken and never handed over. */
export function putBackReply({ path, deliveredPath, envelope }: LateReply): void {
  removeFile(handedOverMarkerOf(path));
  if (existsSync(path)) return;
  try {
    renameSync(deliveredPath, path);
  } catch {
    writeFileAtomic(path, serializeEnvelope(envelope));
  }
}
