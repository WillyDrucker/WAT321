import type { CodexEffortOverride } from "../../engine/bridgeTypes";

/**
 * Typed params for the `codex app-server` JSON-RPC requests the bridge
 * sends (upstream reference: `codex-rs/app-server-protocol` in
 * openai/codex). Only what the bridge sends is bound, and each type
 * admits only the values it sends. Results stay `unknown` and are
 * shape-checked where they are read, so a field Codex adds changes
 * nothing and one that goes missing fails where it matters.
 */

/** `thread/start` params. The thread is created at the widest sandbox
 * with approvals off, because every turn then names its own policy.
 * `sessionStartSource` lands in the rollout's metadata and marks the
 * session as one the bridge started. */
export interface ThreadStartParams {
  /** The session's working directory, which files its rollout with the
   * workspace's other sessions. */
  cwd: string;
  /** Left out when no model is known, so Codex picks its own. */
  model?: string;
  approvalPolicy: "never";
  sandbox: "danger-full-access";
  sessionStartSource: "startup";
  /** Always sent: left out, Codex takes `config.toml`'s tier. An id no
   * model offers is dropped without an error, so callers send only
   * `default` or an id the catalog lists. */
  serviceTier: string;
}

/** The sandbox for one turn. `turn/start` takes camelCase here where
 * `thread/start` takes a kebab string. Both are native to the server,
 * which rejects either spelling at the other layer. */
type TurnSandboxPolicy = { type: "readOnly" } | { type: "dangerFullAccess" };

/** `turn/start` params, rebuilt for every turn so a settings change
 * applies to the next prompt with no thread reset. `model` and `effort`
 * take null, which Codex reads as "inherit from `config.toml`". */
export interface TurnStartParams {
  threadId: string;
  input: TurnInputItem[];
  /** The bridge has no way to relay an approval prompt mid-turn. */
  approvalPolicy: "never";
  sandboxPolicy: TurnSandboxPolicy;
  model: string | null;
  /** Any level the target model advertises. The live catalog gates the
   * choice, so the wire type does not gate it again. */
  effort: CodexEffortOverride;
  /** `default` is standard. Sent on every turn so the session's choice
   * decides, not the thread's birth value or `config.toml`. */
  serviceTier: string;
}

/** The bridge sends the prompt as one text item. */
type TurnInputItem = { type: "text"; text: string };

/** `turn/interrupt` params. Stops one in-flight turn. Codex requires
 * the turn's id and rejects a thread-level interrupt as an invalid
 * request, so the id `turn/start` returns has to be in hand first. */
export interface TurnInterruptParams {
  threadId: string;
  turnId: string;
}

/** The part of the `turn/start` result the bridge reads. */
export interface TurnStartResult {
  turn?: { id?: string };
}

// -----------------------------------------------------------------
// model/list
// -----------------------------------------------------------------

/**
 * `model/list`: the models the app-server on this pipe can run, decided
 * per account and per binary, so an answer can change with no upgrade.
 * Retirement pointers are optional, since older releases never send them.
 * Constraint: the RPC renames the cache file's fields (`slug` is `id`,
 * `visibility` is `hidden`, `supported_reasoning_levels[].effort` is
 * `supportedReasoningEfforts[].reasoningEffort`, `default_reasoning_level`
 * is `defaultReasoningEffort`, ISO `upgrade.retirement_at` is epoch-second
 * `upgradeInfo.retirementAt`). `isDefault` exists only here and
 * `context_window` only in the file, so the default model comes from the
 * RPC and the compact limits from the file. `serviceTiers` drives the
 * Speed row, and its deprecated twin `additionalSpeedTiers` is ignored.
 */
export interface ModelListParams {
  /** Omit for the first page. Feed back `nextCursor` for the rest. */
  cursor?: string;
  /** Also return the models Codex keeps out of its own picker, flagged
   * `hidden: true`. The app-server runs them all the same, so WAT321
   * always asks. */
  includeHidden?: boolean;
}

interface ModelListReasoningEffort {
  reasoningEffort: string;
  description?: string;
}

/** A speed tier beyond standard. Observed: every model offers Fast, id
 * `priority`, its description varying by model. Plans that include
 * Ultrafast add a second tier, so a model can list several. */
interface ModelListServiceTier {
  id: string;
  name?: string;
  description?: string;
}

/** Retirement pointer for a model OpenAI is winding down. `model` is
 * the successor slug, `retirementAt` epoch SECONDS, `migrationMarkdown`
 * the notice Codex shows its own users. */
interface ModelListUpgradeInfo {
  model?: string;
  migrationMarkdown?: string | null;
  retirementAt?: number | null;
}

export interface ModelListEntry {
  id: string;
  model?: string;
  displayName?: string;
  description?: string;
  hidden?: boolean;
  /** Codex's own answer to "which model when config.toml names none".
   * Tracks the binary and the account, so a newer codex can flag a
   * newer model. Never hardcode it. */
  isDefault?: boolean;
  defaultReasoningEffort?: string | null;
  supportedReasoningEfforts?: ModelListReasoningEffort[];
  /** Successor slug when the model is being retired, null otherwise.
   * `upgradeInfo` repeats it with the date. */
  upgrade?: string | null;
  upgradeInfo?: ModelListUpgradeInfo | null;
  serviceTiers?: ModelListServiceTier[];
}

/** Cursor-paginated. `nextCursor` is null on the final page. Every
 * version observed returns the full set on page one, but the cursor is
 * part of the contract so we honor it. */
export interface ModelListResult {
  data: ModelListEntry[];
  nextCursor?: string | null;
}
