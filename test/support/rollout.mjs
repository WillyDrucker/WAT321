// Lines of a Codex session file, a "rollout", in the shape Codex writes them. Every value is made up.
let clock = Date.UTC(2026, 0, 1);
/** When the last line was written. */
export const lastLineAt = () => clock;
export const line = (type, payload) => `${JSON.stringify({ timestamp: new Date((clock += 1_000)).toISOString(), type, payload })}\n`;
export const event = (type, more = {}) => line("event_msg", { type, ...more });

export const sessionMeta = (more = {}) => line("session_meta", { cwd: "x", ...more });
export const turnStarted = (turnId) => event("task_started", { turn_id: turnId });
export const turnCompleted = (turnId, answer) => event("task_complete", { turn_id: turnId, last_agent_message: answer });
/** A message in the ways Codex has written it. Today's comes as two lines. */
const oldMessage = (message, phase) => event("agent_message", { message, phase });
const message = (text, phase) =>
  line("response_item", { type: "message", role: "assistant", phase, content: [{ type: "output_text", text }] }) +
  item("AgentMessage", { phase, content: [{ type: "Text", text }] });
export const item = (type, more = {}) => event("item_completed", { item: { type, ...more } });
export const finalAnswer = (text) => oldMessage(text, "final_answer");
export const commentary = (text) => message(text, "commentary");
/** Everything a turn can be made of, as an older Codex wrote it and as today's does. */
export const FORMATS = {
  "an older Codex": {
    prompt: (text) => event("user_message", { message: text }),
    says: (text) => oldMessage(text, "commentary"),
    answers: (text) => oldMessage(text, "final_answer"),
    calls: (name, id) => line("response_item", { type: "function_call", name, call_id: id, arguments: "{}" }),
    returns: (id) => line("response_item", { type: "function_call_output", call_id: id, output: "x" }),
    command: "shell_command",
    compacts: () => line("compacted", { message: "" }) + event("context_compacted"),
  },
  "today's Codex": {
    prompt: (text) => item("UserMessage", { content: [{ type: "text", text }] }),
    says: (text) => message(text, "commentary"),
    answers: (text) => message(text, "final_answer"),
    calls: (name, id) => line("response_item", { type: "custom_tool_call", name, call_id: id, input: "", status: "completed" }),
    returns: (id) => line("response_item", { type: "custom_tool_call_output", call_id: id, output: "x" }),
    command: "exec",
    compacts: () => line("compacted", { message: "", replacement_history: ["x".repeat(300_000)] }) + item("ContextCompaction"),
  },
};
export const toolCall = (name, callId, args = "{}") => line("response_item", { type: "function_call", name, call_id: callId, arguments: args });
export const toolOutput = (callId, output) => line("response_item", { type: "function_call_output", call_id: callId, output });

export const tokenCount = (used, window = 258_400) =>
  event("token_count", { info: { last_token_usage: { total_tokens: used, input_tokens: used, output_tokens: 7, reasoning_output_tokens: 3 }, model_context_window: window } });

/** A whole turn that used one tool. */
export const wholeTurn = (turnId, answer) =>
  turnStarted(turnId) + toolCall("shell_command", `call-${turnId}`) + finalAnswer(answer) + turnCompleted(turnId, answer);
