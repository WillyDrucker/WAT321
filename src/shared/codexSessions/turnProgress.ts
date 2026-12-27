import { BRIDGE_STAGE_ORDER, type BridgeStage } from "../../engine/bridgeTypes";
import { type JsonObject, isJsonObject, numberIn, objectIn, objectsIn, parseJsonObject, textIn } from "../../engine/json";
import { eventsIn, messageIn, type RolloutEvent } from "./rolloutEvent";

/** What the newest turn in a Codex session file is doing. */
export interface TurnProgress {
  stage: BridgeStage;
  /** Codex makes one for a longer task. Empty without it. */
  plan: PlanStep[];
  /** The tool that runs, by Codex's name for it. */
  activeTool: string | null;
  toolCalls: number;
  /** The tokens of its last step. */
  reasoningTokens: number;
  outputTokens: number;
  elapsedMs: number;
}

export interface PlanStep {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

/** After its last tool Codex thinks once more and then writes. So many thoughts in a row say it's there. */
const THOUGHTS_BEFORE_WRITING = 2;

export function readTurnProgress(text: string): TurnProgress {
  let turn = new TurnReader("dispatched", null);
  for (const event of eventsIn(text)) {
    // A file has many turns, and only the newest counts.
    if (event.kind === "event_msg/task_started") turn = new TurnReader("received", event.at);
    else turn.take(event);
  }
  return turn.progress();
}

class TurnReader {
  private plan: PlanStep[] = [];
  /** The tools that run by the id of their call, the newest last. */
  private readonly running = new Map<string, string>();
  private toolCalls = 0;
  private hasResults = false;
  private thoughts = 0;
  private reasoningTokens = 0;
  private outputTokens = 0;

  constructor(
    private stage: BridgeStage,
    private readonly startedAt: number | null
  ) {}

  progress(): TurnProgress {
    const { stage, plan, toolCalls, reasoningTokens, outputTokens, startedAt } = this;
    const activeTool = [...this.running.values()].at(-1) ?? null;
    const elapsedMs = startedAt === null ? 0 : Math.max(0, Date.now() - startedAt);
    return { stage, plan, activeTool, toolCalls, reasoningTokens, outputTokens, elapsedMs };
  }

  take(event: RolloutEvent): void {
    const { kind, payload } = event;
    if (kind === "event_msg/task_complete") return this.reach("complete");
    if (messageIn(event)?.isAnswer === true) return this.reach("writing");
    if (kind === "event_msg/token_count") return this.countTokens(objectIn(objectIn(payload, "info"), "last_token_usage"));
    if (kind === "response_item/reasoning") {
      // Before any tool they belong to the start of the turn.
      if (this.hasResults && ++this.thoughts >= THOUGHTS_BEFORE_WRITING) this.reach("writing");
      return;
    }
    const [, tool, output] = /^response_item\/(\w+)_call(_output)?$/.exec(kind) ?? [];
    if (tool === undefined) return;
    const id = textIn(payload, "call_id") ?? textIn(payload, "id") ?? `call ${this.toolCalls}`;
    // A web search has no output of its own. It's written once it's done, and says so.
    if (output !== undefined || (tool === "web_search" && payload.status === "completed")) {
      if (output === undefined && !this.running.has(id)) this.startTool(id, tool);
      this.running.delete(id);
      this.hasResults = true;
      return;
    }
    const name = textIn(payload, "name") ?? tool;
    if (name === "update_plan") this.plan = planIn(payload.arguments) ?? this.plan;
    this.startTool(id, name);
  }

  private startTool(id: string, name: string): void {
    this.running.set(id, name);
    this.toolCalls++;
    this.thoughts = 0;
    this.reach("working");
  }

  private countTokens(used: JsonObject | null): void {
    this.reasoningTokens = numberIn(used, "reasoning_output_tokens") ?? this.reasoningTokens;
    this.outputTokens = numberIn(used, "output_tokens") ?? this.outputTokens;
  }

  /** A stage never goes back, so a tool that's still named after the end changes nothing. */
  private reach(stage: BridgeStage): void {
    if (BRIDGE_STAGE_ORDER.indexOf(stage) > BRIDGE_STAGE_ORDER.indexOf(this.stage)) this.stage = stage;
  }
}

/** The plan in the arguments of its tool, which Codex writes as JSON in a text. Null when there's none. */
function planIn(args: unknown): PlanStep[] | null {
  const parsed = typeof args === "string" ? parseJsonObject(args) : isJsonObject(args) ? args : null;
  const steps = objectsIn(parsed, "plan").flatMap(({ step, status }) =>
    status === "pending" || status === "in_progress" || status === "completed"
      ? [{ text: typeof step === "string" ? step : "", status } as const]
      : []
  );
  return steps.length === 0 ? null : steps;
}
