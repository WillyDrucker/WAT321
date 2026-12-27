// A `codex app-server` that runs nothing. It keeps what it's asked, answers what the test says, and sends
// the events it's told to.
export const CODEX = { command: "codex", needsShell: false, source: "path", version: "codex-cli 1" };
export const quiet = { info() {}, warn() {}, error() {}, show() {} };

/** A model the way `model/list` names it. */
export const model = (id, more = {}) => ({
  id,
  displayName: id.toUpperCase(),
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
  serviceTiers: [],
  ...more,
});

/** `models` is the list, a promise or a function of one, or null for a server that won't say. `answers` gives a method
 * its result, an Error to refuse with, or a function that makes either. */
export function appServer({ cli = CODEX, models = null, answers = {} } = {}) {
  const handlers = new Map();
  return {
    cli,
    isAlive: true,
    requests: [],
    asked(method) {
      return this.requests.filter((r) => r.method === method).map((r) => r.params);
    },
    async sendRequest(method, params) {
      this.requests.push({ method, params });
      if (method === "model/list") {
        const list = await (typeof models === "function" ? models() : models);
        if (list === null) throw new Error("model/list timed out");
        return { data: list, nextCursor: null };
      }
      const answer = typeof answers[method] === "function" ? await answers[method](params) : answers[method];
      if (answer instanceof Error) throw answer;
      return answer ?? (method === "thread/start" ? { thread: { id: "new-thread" } } : {});
    },
    onNotification(method, handler) {
      if (!handlers.has(method)) handlers.set(method, new Set());
      handlers.get(method).add(handler);
      return { dispose: () => handlers.get(method).delete(handler) };
    },
    emit(method, params) {
      for (const handler of handlers.get(method) ?? []) handler(params);
    },
    listeners: () => [...handlers.values()].reduce((sum, set) => sum + set.size, 0),
    forceKill() {
      this.isAlive = false;
    },
    async shutdown() {
      this.isAlive = false;
    },
  };
}
