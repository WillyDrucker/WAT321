/** What Claude is told about a prompt nobody waits for. Without it, Claude takes the quick return for a
 * timeout and asks again. */
export function detachedReceipt(name: string, promptId: string, alsoComesWith = ""): string {
  return [
    `Fire-and-forget dispatch complete. The prompt is with ${name}, and this tool returned at once as intended: no wait, no timeout, and nothing left for you to do. Dispatch id: ${promptId}.`,
    "",
    "What to do next:",
    '1. Return control to the user right now. Do not say "still working", do not offer to poll, and do not send this prompt again.',
    `2. When the user asks for the reply, collect it with \`wat321_bridge()\`.${alsoComesWith} If VS Code closes before it is there, a reply says so.`,
    "3. Never read inbox files yourself. A reply you only read stays there, and then you get it twice.",
  ].join("\n");
}
