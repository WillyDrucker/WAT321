import { peekResolvedClaudeCli } from "../shared/providers/claude/cliResolver";
import type { ResolvedCli } from "../shared/providers/cliResolver";
import { peekResolvedCodexCli } from "../shared/providers/codex/cliResolver";
import { peekResolvedOpenCodeCli } from "../shared/providers/opencode/cliResolver";
import { listBridgeThreadRecords, type BridgeThreadRecord } from "./codexThread/threadRecord";
import { isEpicHandshakeEnabled } from "./epicHandshakeSetting";

/** The bridge's part of the health report. It only tells what's known already, and starts nothing. */
export function appendEpicHandshakeHealth(lines: string[]): void {
  const isEnabled = isEpicHandshakeEnabled();
  lines.push(
    "",
    "Epic Handshake",
    "-".repeat(30),
    `  enabled: ${isEnabled}`,
    `  claude CLI  : ${cliText(peekResolvedClaudeCli())}`,
    `  codex CLI   : ${cliText(peekResolvedCodexCli())}`,
    `  opencode CLI: ${cliText(peekResolvedOpenCodeCli())}`
  );
  if (!isEnabled) return;
  const records = listBridgeThreadRecords();
  if (records.length === 0) lines.push("  sessions: none yet");
  for (const record of records) lines.push(...sessionLines(record));
}

/** There can be several, so it says which one runs. */
function cliText(cli: ResolvedCli | null | undefined): string {
  if (cli === undefined) return "not looked for yet";
  if (cli === null) return "not found (install its extension or the CLI)";
  // Each words its version in its own way.
  const number = /\d+\.\d+\.\d+[\w.+-]*/.exec(cli.version)?.[0];
  return `${cli.source} ${number === undefined ? cli.version.slice(0, 30) : `v${number}`} (${cli.command})`;
}

function sessionLines(record: BridgeThreadRecord): string[] {
  const { workspacePath, sessionCounter, threadId, lastSuccessAt, lastResetAt, consecutiveFailures } = record;
  const when = (at: string): string => new Date(at).toLocaleString();
  return [
    `  workspace:     ${workspacePath}`,
    `    session:     S${sessionCounter} (${threadId === null ? "a new one with the next prompt" : `${threadId.slice(0, 8)}...`})`,
    ...(lastSuccessAt === null ? [] : [`    lastSuccess: ${when(lastSuccessAt)}`]),
    ...(consecutiveFailures === 0
      ? []
      : [`    failures:    ${consecutiveFailures} in a row`, `    lastError:   ${record.lastError ?? "(unknown)"}`]),
    ...(lastResetAt === null ? [] : [`    lastReset:   ${when(lastResetAt)}`]),
  ];
}
