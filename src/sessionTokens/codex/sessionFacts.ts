import { statSync } from "node:fs";
import { readHead } from "../../engine/fs/fileReaders";
import { jsonLines, jsonLinesNewestFirst } from "../../engine/json";
import { eventsIn, promptIn } from "../../shared/codexSessions/rolloutEvent";
import { readSessionHeader, type TurnSettings, turnSettingsIn } from "../../shared/codexSessions/sessionHeader";
import { sessionName } from "../../shared/codexSessions/sessionIndex";
import { CODEX_SESSION_INDEX_PATH } from "../../shared/providers/codex/codexHome";

/** The header alone can take 20 KB, and what Codex tells the model before the first prompt some more. */
const HEAD_BYTES = 262_144;
const HEAD_LINES = 80;

/** What stands at the top of a session's file or apart from it, and is kept as long as the session is
 * followed. */
export class SessionFacts {
  private path = "";
  private settings: TurnSettings | null = null;
  private title = "";
  private indexVersion = 0;

  forget(): void {
    this.follow("");
  }

  /** The name the session has in Codex, or else its first prompt. */
  titleOf(path: string, sessionId: string): string {
    this.follow(path);
    const version = modifiedAt(CODEX_SESSION_INDEX_PATH);
    if (this.title === "" || version !== this.indexVersion) {
      this.title = sessionName(sessionId) || firstPrompt(path) || this.title;
      this.indexVersion = version;
    }
    return this.title;
  }

  /** What the newest turn runs on. A long one has pushed that out of the tail, and then the last one seen
   * counts, or the session's first. */
  settingsOf(path: string, tail: string): TurnSettings | null {
    this.follow(path);
    for (const line of jsonLinesNewestFirst(tail)) {
      const settings = turnSettingsIn(line);
      if (settings !== null) return (this.settings = settings);
    }
    return (this.settings ??= firstSettings(path));
  }

  private follow(path: string): void {
    if (path === this.path) return;
    this.path = path;
    this.settings = null;
    this.title = "";
  }
}

function firstPrompt(path: string): string {
  for (const event of eventsIn(readHead(path, HEAD_BYTES) ?? "", HEAD_LINES)) {
    const prompt = promptIn(event)?.trim();
    if (prompt) return prompt;
  }
  return "";
}

/** A session with no turn yet only has its header, which names no effort. */
function firstSettings(path: string): TurnSettings | null {
  for (const line of jsonLines(readHead(path, HEAD_BYTES) ?? "", HEAD_LINES)) {
    const settings = turnSettingsIn(line);
    if (settings !== null) return settings;
  }
  const model = readSessionHeader(path)?.model ?? null;
  return model === null ? null : { model, effort: null };
}

function modifiedAt(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}
