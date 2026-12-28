// A model for the real Codex program, so its turns can be tried without an account. Codex takes it for a provider
// of the user's own. It answers at once, takes its time when it's asked to answer slowly, and sends off a
// sub-agent when it's asked for one. That one asks here too.
import { createServer } from "node:http";

const SUB_JOB = "You are the helper. Say who you are.";
const SLOW_MS = 20_000;
export const ANSWERS = { plain: "A plain answer", slow: "A slow answer", helper: "I am the sub-agent", withHelper: "The main agent is done" };

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let ids = 0;
const says = (text, phase = "final_answer") => ({ type: "message", id: `msg_${++ids}`, role: "assistant", phase, content: [{ type: "output_text", text, annotations: [] }] });
const calls = (name, args) => ({ type: "function_call", id: `fc_${++ids}`, call_id: `call_${++ids}`, namespace: "collaboration", name, arguments: JSON.stringify(args) });
const isQuestion = ({ type, role }) => type === "message" && role === "user";

/** What the model does next. Codex sends all of the session along each time, so that depends on the last question
 * and on how many of its tools have answered since. */
function next(items, questions) {
  if (JSON.stringify(items).includes(SUB_JOB) && !items.some(({ name }) => name === "spawn_agent")) return [says(ANSWERS.helper)];
  const at = items.findLastIndex(isQuestion);
  const question = items[at].content.map(({ text }) => text).join("");
  const answered = items.slice(at).filter(({ type }) => /_output$/.test(type)).length;
  if (answered === 0) questions.push(question);
  if (/slowly/.test(question)) return [says(ANSWERS.slow)];
  if (!/sub-agent/.test(question)) return [says(ANSWERS.plain)];
  if (answered === 0) return [says("I'm sending off a sub-agent.", "commentary"), calls("spawn_agent", { task_name: "helper", message: SUB_JOB, fork_turns: "none" })];
  return answered === 1 ? [calls("wait_agent", { timeout_ms: 20_000 })] : [says(ANSWERS.withHelper)];
}

export async function startLocalModel() {
  const questions = [];
  const server = createServer(async (request, response) => {
    const { input } = JSON.parse(Buffer.concat(await request.toArray()).toString() || "{}");
    if (!input) return response.writeHead(404).end("{}");
    const items = next(input, questions);
    const text = items[0].content?.[0].text;
    // The main agent goes on by itself for a while after its helper is done.
    if (text === ANSWERS.withHelper) await sleep(3_000);
    if (text === ANSWERS.slow) await sleep(SLOW_MS);
    const send = (type, more) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    const id = `resp_${++ids}`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    send("response.created", { response: { id } });
    for (const [output_index, item] of items.entries()) {
      send("response.output_item.added", { output_index, item: item.content ? { ...item, content: [] } : item });
      if (item.content) send("response.output_text.delta", { item_id: item.id, output_index, content_index: 0, delta: item.content[0].text });
      send("response.output_item.done", { output_index, item });
    }
    send("response.completed", { response: { id, usage: { input_tokens: 1_000, output_tokens: 20, total_tokens: 1_020 } } });
    response.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    /** For Codex's `config.toml`. */
    config: [
      'model_provider = "local"',
      "[model_providers.local]",
      'name = "local"',
      `base_url = "http://127.0.0.1:${server.address().port}/v1"`,
      'wire_api = "responses"',
      "requires_openai_auth = false",
      "",
    ].join("\n"),
    /** How often Codex came with this question. */
    timesAsked: (question) => questions.filter((each) => each.includes(question)).length,
    stop: () => (server.closeAllConnections(), server.close()),
  };
}
