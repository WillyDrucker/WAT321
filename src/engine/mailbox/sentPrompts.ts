import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BridgeTarget } from "../bridgeTypes";
import { writeFileAtomic } from "../fs/atomicWrite";
import { ClaimedPrompt } from "./claimedPrompt";
import { parseEnvelope, serializeEnvelope, type Envelope } from "./envelope";
import { BRIDGE_TARGETS, mailFolders } from "./mailFolders";

/** The prompts in a workspace's mailboxes as their sender sees them. A window takes one, and removes it once
 * it's answered. */

/** False when it couldn't be written, and then nothing was sent. */
export function sendPrompt(workspaceId: string, prompt: Envelope): boolean {
  const { prompts } = mailFolders(prompt.target, workspaceId);
  try {
    mkdirSync(prompts, { recursive: true });
  } catch {
    return false;
  }
  return writeFileAtomic(join(prompts, `${prompt.id}.md`), serializeEnvelope(prompt));
}

/** Whether no window has taken it yet. One that a window crashed on isn't among them, since it was begun. */
export function isPromptWaiting(target: BridgeTarget, workspaceId: string, promptId: string): boolean {
  const path = join(mailFolders(target, workspaceId).prompts, `${promptId}.md`);
  return existsSync(path) && !ClaimedPrompt.wasTaken(path);
}

/** Takes a prompt back, the way a window would take it, so none can start it meanwhile. False when one has. */
export function withdrawPrompt(target: BridgeTarget, workspaceId: string, promptId: string): boolean {
  const prompt = ClaimedPrompt.take(join(mailFolders(target, workspaceId).prompts, `${promptId}.md`));
  prompt?.retire();
  return prompt !== null;
}

interface SentPrompt {
  prompt: Envelope;
  sentAt: number;
  /** A window runs it. */
  isTaken: boolean;
}

/** All that have no answer yet, the oldest first. */
export function listSentPrompts(workspaceId: string): SentPrompt[] {
  return BRIDGE_TARGETS.flatMap((target) => promptsIn(mailFolders(target, workspaceId).prompts)).sort((a, b) => a.sentAt - b.sentAt);
}

function promptsIn(folder: string): SentPrompt[] {
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith(".md"));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(folder, name);
    if (ClaimedPrompt.isAnswered(path)) return [];
    try {
      const prompt = parseEnvelope(readFileSync(path, "utf8"));
      return prompt === null ? [] : [{ prompt, sentAt: statSync(path).mtimeMs, isTaken: ClaimedPrompt.isHeld(path) }];
    } catch {
      // answered just now
      return [];
    }
  });
}
