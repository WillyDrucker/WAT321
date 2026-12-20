import { fetchWithTimeout } from "./fetchWithTimeout";

/**
 * What llama-server is actually running, from its `/props`: the context
 * window the loaded model was started with and a display name for it.
 * The managed OpenCode config declares that window and the Routes
 * config carries both to every reader.
 */

const PROBE_TIMEOUT_MS = 2_000;
/** How long one `/props` answer is reused, a failed probe included. */
const PROPS_TTL_MS = 30_000;

interface LocalProps {
  /** Runtime context window from llama-server. */
  nCtx: number | null;
  /** The loaded model's name, cleaned for display. Null when
   * llama-server reports none. */
  modelDisplayName: string | null;
}

const EMPTY_LOCAL_PROPS: LocalProps = { nCtx: null, modelDisplayName: null };

/** A llama-server `model_alias` as a readable name. With no alias set
 * the server reports the model's file path, so this keeps the file
 * name and drops the extension, a split-file counter, and the
 * quantization tag: `models/Qwen3-8B-Q5_K_M-00001-of-00002.gguf` reads
 * `Qwen3-8B`. */
function cleanLocalModelName(raw: string): string {
  return (raw.split(/[\\/]/).pop() ?? raw)
    .replace(/\.gguf$/i, "")
    .replace(/-\d{5}-of-\d{5}$/, "")
    .replace(/-(UD-)?(Q|IQ|F)\d+(_[A-Z0-9]+)*$/i, "");
}

async function probeLocalProps(endpoint: string): Promise<LocalProps> {
  const res = await fetchWithTimeout(
    `${endpoint.replace(/\/+$/, "")}/props`,
    PROBE_TIMEOUT_MS
  );
  if (!res?.ok) return EMPTY_LOCAL_PROPS;
  try {
    const j = (await res.json()) as {
      default_generation_settings?: { n_ctx?: number; n_ctx_train?: number };
      n_ctx?: number;
      model_alias?: string;
    };
    const n =
      j?.default_generation_settings?.n_ctx ??
      j?.default_generation_settings?.n_ctx_train ??
      j?.n_ctx ??
      null;
    const alias =
      typeof j?.model_alias === "string" && j.model_alias.length > 0
        ? cleanLocalModelName(j.model_alias)
        : null;
    return {
      nCtx: typeof n === "number" && n > 0 ? n : null,
      modelDisplayName: alias,
    };
  } catch {
    return EMPTY_LOCAL_PROPS;
  }
}

let cached: { endpoint: string; at: number; props: LocalProps } | null = null;

/** llama-server's props for `endpoint`, probed at most once per cache
 * window. An empty endpoint or a server that does not answer reads as
 * empty props. */
export async function readLocalProps(endpoint: string): Promise<LocalProps> {
  if (endpoint.length === 0) return EMPTY_LOCAL_PROPS;
  if (cached && cached.endpoint === endpoint && Date.now() - cached.at < PROPS_TTL_MS) {
    return cached.props;
  }
  const props = await probeLocalProps(endpoint);
  cached = { endpoint, at: Date.now(), props };
  return props;
}

/** The last props read for `endpoint`, with no probe. Empty before the
 * first read. */
export function peekLocalProps(endpoint: string): LocalProps {
  return cached && cached.endpoint === endpoint ? cached.props : EMPTY_LOCAL_PROPS;
}
