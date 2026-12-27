import { numberIn, objectIn, parseJsonObject, textIn } from "../../engine/json";

const PROBE_TIMEOUT_MS = 2_000;
const ASK_EVERY_MS = 30_000;

/** What llama-server runs. */
interface LocalProps {
  /** The context window the model was started with. */
  nCtx: number | null;
  modelDisplayName: string | null;
}

const NOTHING_KNOWN: LocalProps = { nCtx: null, modelDisplayName: null };

let last: { endpoint: string; askedAt: number; props: LocalProps } | null = null;

/** Asks llama-server now and then, however often it's called. When it doesn't answer, what it said last still
 * counts: without a window OpenCode would go by its own, which is too large. */
export async function readLocalProps(endpoint: string): Promise<LocalProps> {
  if (endpoint === "") return NOTHING_KNOWN;
  if (last?.endpoint === endpoint && Date.now() - last.askedAt < ASK_EVERY_MS) return last.props;
  const props = (await askLocalServer(endpoint)) ?? peekLocalProps(endpoint);
  last = { endpoint, askedAt: Date.now(), props };
  return props;
}

/** What it said last, without asking. */
export function peekLocalProps(endpoint: string): LocalProps {
  return last?.endpoint === endpoint ? last.props : NOTHING_KNOWN;
}

async function askLocalServer(endpoint: string): Promise<LocalProps | null> {
  try {
    const response = await fetch(`${endpoint}/props`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!response.ok) return null;
    const props = parseJsonObject(await response.text());
    if (props === null) return null;
    const settings = objectIn(props, "default_generation_settings");
    const nCtx = numberIn(settings, "n_ctx") ?? numberIn(settings, "n_ctx_train") ?? numberIn(props, "n_ctx") ?? 0;
    const alias = textIn(props, "model_alias");
    return { nCtx: nCtx > 0 ? nCtx : null, modelDisplayName: alias && readableModelName(alias) };
  } catch {
    return null;
  }
}

/** Without an alias llama-server names the model's file. `models/Qwen3-8B-Q5_K_M-00001-of-00002.gguf` becomes
 * `Qwen3-8B`. */
function readableModelName(alias: string): string {
  return (alias.split(/[\\/]/).pop() ?? alias)
    .replace(/\.gguf$/i, "")
    .replace(/-\d{5}-of-\d{5}$/, "")
    .replace(/-(UD-)?(Q|IQ|F)\d+(_[A-Z0-9]+)*$/i, "");
}
