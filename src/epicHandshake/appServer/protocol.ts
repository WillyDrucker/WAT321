import type { CodexEffortOverride } from "../../engine/bridgeTypes";

/**
 * What the bridge asks `codex app-server`, in Codex's own words. Only what the bridge sends or reads is in
 * here. An answer comes as `unknown` and is checked where it's read, so Codex can add to it as it likes.
 */

export interface ThreadStartParams {
  /** Files the session with the others of the workspace. */
  cwd: string;
  /** Without one Codex picks its own. */
  model?: string;
  /** The most there is, since each turn names its own sandbox. */
  approvalPolicy: "never";
  sandbox: "danger-full-access";
  sessionStartSource: "startup";
  /** FRICTION: without it Codex goes by `config.toml`, and an id that no model has is dropped without a word. */
  serviceTier: string;
}

/** All of it is sent with every turn, so a change in the menu holds from the next prompt on. A null leaves
 * the choice to Codex's `config.toml`. */
export interface TurnStartParams {
  threadId: string;
  input: { type: "text"; text: string }[];
  /** Nobody could answer Codex's question in the middle of a turn. */
  approvalPolicy: "never";
  /** Spelled another way than at `thread/start`, and each takes only its own. */
  sandboxPolicy: { type: "readOnly" } | { type: "dangerFullAccess" };
  model: string | null;
  effort: CodexEffortOverride;
  serviceTier: string;
}

export interface TurnStartResult {
  turn?: { id?: string };
}

/** Codex only stops a turn it's given by its id. */
export interface TurnInterruptParams {
  threadId: string;
  turnId: string;
}

export interface ModelListParams {
  cursor?: string;
  /** Also those that Codex's own menu leaves out. It runs them all the same. */
  includeHidden?: boolean;
}
