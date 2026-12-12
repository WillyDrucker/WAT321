import { existsSync, readFileSync } from "node:fs";
import { CLAUDE_SETTINGS_PATH } from "./claudeHome";

/**
 * Read-only accessor for `~/.claude/settings.json`, used by the Claude
 * session token widget to show where auto-compaction fires. Never
 * writes: every key here is the user's.
 *
 * Claude Code compacts a fixed reserve short of its AUTO-COMPACT
 * WINDOW, which is not the context window. That window comes from, in
 * order: `env.CLAUDE_CODE_AUTO_COMPACT_WINDOW`, the model's own
 * `modelSettings.<id>.autoCompactWindow` (what `/autocompact` saves),
 * the top-level `autoCompactWindow`, then a default tuned per model.
 * It is capped at the context window, which
 * `env.CLAUDE_CODE_MAX_CONTEXT_TOKENS` can override.
 * `env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` moves the trigger to a
 * percentage of the window, never past the default threshold.
 */

/** Claude Code compacts this far short of the auto-compact window:
 * `window - min(systemReserve, 20_000) - 13_000`. Anthropic documents
 * both ends, a 400K window firing near 367K and a 1M one near 967K. */
const SYSTEM_RESERVE_CAP = 20_000;
const COMPACT_MARGIN = 13_000;

/** Empirical gap between a percentage override's nominal target and
 * where compaction really fires: 73 percent of a 1M window fires near
 * 715K, about 15K short (anthropics/claude-code#31806, #43989,
 * #50204). Update it if Claude Code's behavior shifts. */
const OVERRIDE_EFFECTIVE_RESERVE = 15_000;

/** The smallest window Claude Code accepts. It reads a smaller value as
 * this one. */
const MIN_AUTO_COMPACT_WINDOW = 100_000;

/** The default window on a model with a native 1M context, which
 * Anthropic tuned down from the full window to keep long sessions
 * cheaper. `TUNED_WINDOW_SINCE` is the first Claude Code release that
 * has it. Older ones compact such a model at its full window. */
const TUNED_AUTO_COMPACT_WINDOW = 400_000;
const TUNED_WINDOW_SINCE: readonly number[] = [2, 1, 334];

type Settings = Record<string, unknown>;

/** The parsed settings file, or null when it is absent or unreadable.
 * Lossy on purpose: every caller is a display path. */
function readSettings(): Settings | null {
  if (!existsSync(CLAUDE_SETTINGS_PATH)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(CLAUDE_SETTINGS_PATH, "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Settings) : null;
  } catch {
    return null;
  }
}

/** A value from the settings `env` block as a string, or null when the
 * key is unset or empty. */
function envValue(settings: Settings | null, key: string): string | null {
  const env = settings?.env;
  if (typeof env !== "object" || env === null) return null;
  const v = (env as Record<string, unknown>)[key];
  if (v === null || v === undefined || v === "") return null;
  return typeof v === "string" ? v : String(v);
}

/** A token count as Claude Code writes them: a plain number, or one
 * with a `k` or `M` suffix such as `500k`. Null for anything else,
 * `auto` included, which callers read as "no size saved here". */
function parseTokenCount(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  if (typeof raw !== "string") return null;
  const m = /^(\d+(?:\.\d+)?)\s*([kKmM]?)/.exec(raw.trim());
  if (m === null) return null;
  const unit = m[2].toLowerCase();
  const scale = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1;
  const n = Math.round(Number(m[1]) * scale);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** True when Claude Code's `model` setting names a `[1m]` variant, an
 * alias or a full model id ending in `[1m]`. `/model` stores the pick
 * there, and the transcript never records the suffix. */
export function modelSettingSelectsMillionVariant(): boolean {
  const model = readSettings()?.model;
  return typeof model === "string" && model.trim().toLowerCase().endsWith("[1m]");
}

/** True when `env.CLAUDE_CODE_DISABLE_1M_CONTEXT` is on, which holds
 * every model to the standard window, the native 1M ones included. */
export function millionContextDisabled(): boolean {
  const raw = envValue(readSettings(), "CLAUDE_CODE_DISABLE_1M_CONTEXT");
  return raw !== null && raw !== "0" && raw.toLowerCase() !== "false";
}

/** The window `/autocompact` saved for this model, or the top-level one
 * behind it. A model entry wins even when it says `auto`, so a model
 * returned to its tuned default is not handed the top-level size. */
function savedAutoCompactWindow(settings: Settings | null, modelId: string): number | null {
  const perModel = settings?.modelSettings;
  if (typeof perModel === "object" && perModel !== null) {
    // Entries sit under the canonical id, so the dated snapshot suffix
    // and the `[1m]` marker come off before the lookup.
    const canonical = modelId.replace(/\[1m\]$/i, "").replace(/-\d{8}$/, "");
    const table = perModel as Record<string, unknown>;
    const entry = table[modelId] ?? table[canonical];
    if (typeof entry === "object" && entry !== null && "autoCompactWindow" in entry) {
      return parseTokenCount((entry as Record<string, unknown>).autoCompactWindow);
    }
  }
  return parseTokenCount(settings?.autoCompactWindow);
}

/** True when the release that wrote the transcript predates `since`.
 * An unknown release reads as current, which is where every install
 * that updates itself ends up. */
function releasePredates(version: string | null, since: readonly number[]): boolean {
  if (version === null) return false;
  const parts = version.split(".").map((p) => parseInt(p, 10));
  for (let i = 0; i < since.length; i++) {
    const have = Number.isFinite(parts[i]) ? parts[i] : 0;
    if (have !== since[i]) return have < since[i];
  }
  return false;
}

/** What the trigger depends on beyond the settings file. */
interface AutoCompactSession {
  modelId: string;
  /** The window the session runs at. */
  contextWindowSize: number;
  contextUsed: number;
  /** The model runs at 1M with no variant to pick. */
  nativeMillion: boolean;
  /** Claude Code release that wrote the transcript, null when unknown. */
  cliVersion: string | null;
}

/** The window Claude Code picks when the user saved none. A native 1M
 * model gets the tuned window, except where Claude Code itself runs to
 * the full one: a percentage override is set, the release predates the
 * tuning, or the session already holds more than the tuned window (a
 * conversation resumed past it keeps the full window until it
 * compacts). Every other model compacts at its context window. */
function defaultAutoCompactWindow(
  session: AutoCompactSession,
  contextWindow: number,
  percentSet: boolean
): number {
  if (!session.nativeMillion || percentSet) return contextWindow;
  if (releasePredates(session.cliVersion, TUNED_WINDOW_SINCE)) return contextWindow;
  if (session.contextUsed > TUNED_AUTO_COMPACT_WINDOW) return contextWindow;
  return TUNED_AUTO_COMPACT_WINDOW;
}

/** Where auto-compaction really fires for this session, in tokens. The
 * widget's bars, percent, "N/M", and "Auto-Compact at ~X" line all
 * measure against this fire point, so they agree with each other. */
export function readAutoCompactEffectiveTriggerTokens(session: AutoCompactSession): number {
  const settings = readSettings();
  const contextWindow =
    parseTokenCount(envValue(settings, "CLAUDE_CODE_MAX_CONTEXT_TOKENS")) ??
    session.contextWindowSize;

  const percentRaw = envValue(settings, "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE");
  const percent = percentRaw === null ? Number.NaN : parseInt(percentRaw, 10);
  const percentSet = percent >= 1 && percent <= 100;

  const chosen =
    parseTokenCount(envValue(settings, "CLAUDE_CODE_AUTO_COMPACT_WINDOW")) ??
    savedAutoCompactWindow(settings, session.modelId);
  const window = Math.min(
    chosen !== null
      ? Math.max(chosen, MIN_AUTO_COMPACT_WINDOW)
      : defaultAutoCompactWindow(session, contextWindow, percentSet),
    contextWindow
  );

  const defaultTrigger = Math.max(1, window - SYSTEM_RESERVE_CAP - COMPACT_MARGIN);
  if (!percentSet) return defaultTrigger;
  const nominal = Math.round((percent / 100) * window) - OVERRIDE_EFFECTIVE_RESERVE;
  return Math.max(1, Math.min(nominal, defaultTrigger));
}
