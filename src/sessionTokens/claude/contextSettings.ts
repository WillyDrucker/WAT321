import { isJsonObject, type JsonObject, objectIn, readJsonObject, textIn } from "../../engine/json";
import { CLAUDE_SETTINGS_PATH } from "../../shared/providers/claude/claudeHome";

/**
 * What the user's `~/.claude/settings.json` says about how full a session may get. Claude Code compacts a bit
 * before the end of a window of its own, which can be smaller than the context. So that point is worked out
 * here from the same settings, in the same order.
 */

/** Claude Code keeps this much free for its answer and for the compaction itself. Anthropic names 367K for a
 * window of 400K, and 967K for one of 1M. */
const RESERVE = 20_000 + 13_000;

/** FRICTION: this one is measured and written down nowhere. With a percentage of the user's it compacts about
 * 15K early, such as near 715K for 73% of 1M (anthropics/claude-code#31806, #43989, #50204). */
const PERCENT_RESERVE = 15_000;

/** A smaller window counts as this one. */
const SMALLEST_WINDOW = 100_000;

/** What a model with 1M gets when the user picked nothing, since long sessions cost more. An older Claude Code
 * than this one uses all of its 1M. */
const TUNED_WINDOW = 400_000;
const TUNED_SINCE = [2, 1, 334];

const readSettings = (): JsonObject | null => readJsonObject(CLAUDE_SETTINGS_PATH);

/** People write numbers and yes or no in there too. */
function envValue(settings: JsonObject | null, key: string): string | null {
  const value = objectIn(settings, "env")?.[key];
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return typeof value === "string" && value !== "" ? value : null;
}

/** A number of tokens as it can stand there: `500000`, `500k` or `1M`. Null for anything else, such as `auto`. */
function parseTokens(value: unknown): number | null {
  const text = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
  const [, digits, unit] = /^(\d+(?:\.\d+)?)\s*([km]?)/i.exec(text) ?? [];
  if (digits === undefined) return null;
  const tokens = Math.round(Number(digits) * ({ k: 1_000, m: 1_000_000 }[unit.toLowerCase()] ?? 1));
  return tokens > 0 && Number.isFinite(tokens) ? tokens : null;
}

/** True when the user picked a model's variant with 1M. A session's file leaves the `[1m]` out. */
export function modelSettingSelectsMillionVariant(): boolean {
  return (textIn(readSettings(), "model") ?? "").trim().toLowerCase().endsWith("[1m]");
}

/** True when the user turned 1M off, for every model. */
export function millionContextDisabled(): boolean {
  const value = envValue(readSettings(), "CLAUDE_CODE_DISABLE_1M_CONTEXT");
  return value !== null && value !== "0" && value.toLowerCase() !== "false";
}

/** The window the user saved with `/autocompact`, for this model or for all. A model's own entry counts even
 * when it says `auto`. */
function savedWindow(settings: JsonObject | null, modelId: string): number | null {
  const models = objectIn(settings, "modelSettings");
  // They're saved without the date and the `[1m]`.
  const plainId = modelId.replace(/\[1m\]$/i, "").replace(/-\d{8}$/, "");
  const entry = models?.[modelId] ?? models?.[plainId];
  const isOwn = isJsonObject(entry) && "autoCompactWindow" in entry;
  return parseTokens(isOwn ? entry.autoCompactWindow : settings?.autoCompactWindow);
}

/** A version that isn't known counts as new, since Claude Code updates itself. */
function isOlder(version: string | null, than: readonly number[]): boolean {
  if (version === null) return false;
  const parts = version.split(".").map((part) => parseInt(part, 10) || 0);
  const at = than.findIndex((number, i) => (parts[i] ?? 0) !== number);
  return at !== -1 && (parts[at] ?? 0) < than[at];
}

interface MeasuredSession {
  modelId: string;
  contextWindow: number;
  contextUsed: number;
  /** The model has 1M without a variant to pick. */
  isNativeMillion: boolean;
  /** The version of the Claude Code that wrote its file. */
  cliVersion: string | null;
}

/** How many tokens a session holds when Claude Code compacts it. */
export function autoCompactAt(session: MeasuredSession): number {
  const settings = readSettings();
  const contextWindow = parseTokens(envValue(settings, "CLAUDE_CODE_MAX_CONTEXT_TOKENS")) ?? session.contextWindow;
  const percent = parseInt(envValue(settings, "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE") ?? "", 10);
  const hasPercent = percent >= 1 && percent <= 100;

  const picked =
    parseTokens(envValue(settings, "CLAUDE_CODE_AUTO_COMPACT_WINDOW")) ?? savedWindow(settings, session.modelId);
  // A session that's past the tuned window already keeps all of its own until it's compacted.
  const isTuned =
    session.isNativeMillion &&
    !hasPercent &&
    !isOlder(session.cliVersion, TUNED_SINCE) &&
    session.contextUsed <= TUNED_WINDOW;
  const wanted = picked !== null ? Math.max(picked, SMALLEST_WINDOW) : isTuned ? TUNED_WINDOW : contextWindow;
  const window = Math.min(wanted, contextWindow);

  const usual = window - RESERVE;
  const byPercent = hasPercent ? Math.round((percent / 100) * window) - PERCENT_RESERVE : usual;
  return Math.max(1, Math.min(usual, byPercent));
}
