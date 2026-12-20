/**
 * Prefixes a `wat321_ask` reply with the prompt it answers, so the user
 * reads question and answer together when the host collapses the tool
 * call's input. The echo is capped so a long prompt adds little to
 * Claude's context.
 */

const PROMPT_ECHO_MAX = 500;

/** The result with its prompt quoted on top, one `>` per line. An
 * error, or a call with no prompt, passes through unchanged. */
export function decorateAskResult(result, args, target) {
  if (result?.isError) return result;
  const prompt = typeof args?.prompt === "string" ? args.prompt : "";
  if (prompt.trim().length === 0) return result;
  if (
    !Array.isArray(result?.content) ||
    result.content.length === 0 ||
    result.content[0]?.type !== "text"
  ) {
    return result;
  }
  const aliasLabel = friendlyAskAlias(args, target);
  const truncated =
    prompt.length > PROMPT_ECHO_MAX
      ? `${prompt.slice(0, PROMPT_ECHO_MAX).trimEnd()}...`
      : prompt;
  const lines = truncated.split(/\r?\n/);
  const head = lines[0] ?? "";
  const tail = lines.slice(1);
  const quoted =
    tail.length === 0
      ? `> **${aliasLabel}:** ${head}`
      : [`> **${aliasLabel}:** ${head}`, ...tail.map((l) => `> ${l}`)].join(
          "\n"
        );
  const decorated = `${quoted}\n\n${result.content[0].text}`;
  return {
    ...result,
    content: [
      { type: "text", text: decorated },
      ...result.content.slice(1),
    ],
  };
}

/** The label on the quote: the alias the call named, else the target's
 * own name. */
function friendlyAskAlias(args, target) {
  const raw = typeof args?.alias === "string" ? args.alias.trim() : "";
  if (raw.length > 0) return raw;
  if (target === "codex") return "Codex";
  if (target === "local") return "Local LLM";
  return "OpenCode";
}
