import * as vscode from "vscode";
import { isKnownCodexModel, recommendedCodexModel } from "../../shared/providers/codex/models";
import { rememberUnlistedPin } from "../../shared/providers/codex/unlistedModelPins";
import { refusedMidTurn } from "../bridgeWindowState";
import { whyNoSlug } from "../codexSettings/codexModelPicker";
import type { RecoverableSession } from "../codexThread/sessionRecovery";
import { showRepairOutcome } from "./repairOutcomeToast";
import { applyRepairs, scanBridgeSessions } from "./repairSessionsScan";

const MOST_MODELS_NAMED = 12;
/** A message shows no more than about this. */
const LONGEST_DETAIL = 1_500;

/**
 * For sessions that fail although Codex lists their model. It can list one that OpenAI doesn't run, so the
 * user types in the one that all of them should be on.
 */
export async function runForceRepairFlow(
  workspacePath: string | null,
  sessions: RecoverableSession[],
  knownSlugs: string[]
): Promise<void> {
  const scan = scanBridgeSessions(workspacePath, sessions).map(({ session, storedSlug }) => ({
    session,
    fromSlug: storedSlug,
    slugText: storedSlug ?? "(unreadable)",
  }));
  const plural = scan.length === 1 ? "" : "s";
  const choice = await vscode.window.showInformationMessage(
    `Epic Handshake: all ${scan.length} bridge session${plural} look valid, but your prompts may still be failing.`,
    "Force Repair",
    "View details",
    "Cancel"
  );
  if (choice === "View details") {
    const more = knownSlugs.length - MOST_MODELS_NAMED;
    const detail = [
      `${scan.length} bridge session${plural} scanned. Every stored slug is one the installed Codex says it can run.`,
      `Scanned sessions:\n${scan.map(({ session, slugText }) => `  S${session.sessionCounter} (${session.threadId.slice(0, 8)}...) -> ${slugText}`).join("\n")}`,
      `Codex reports ${knownSlugs.length} model${knownSlugs.length === 1 ? "" : "s"}: ${knownSlugs.slice(0, MOST_MODELS_NAMED).join(", ")}${more > 0 ? `, +${more} more` : ""}`,
      'If sessions are still failing with "model does not exist" errors, Codex is advertising a model the API does not actually serve. Use Force Repair to rewrite every scanned session to a slug you type in manually, skipping validation.',
    ].join("\n\n");
    void vscode.window.showInformationMessage(
      detail.length > LONGEST_DETAIL ? `${detail.slice(0, LONGEST_DETAIL)}...` : detail
    );
    return;
  }
  if (choice !== "Force Repair") return;

  const typed = await vscode.window.showInputBox({
    title: "Force Repair: target model slug",
    prompt: "Every scanned bridge session will be rewritten to this slug. Skips validation against the installed Codex.",
    value: recommendedCodexModel()?.slug ?? knownSlugs[0] ?? "",
    validateInput: whyNoSlug,
  });
  if (typed === undefined) return;
  const target = typed.trim();
  const targets = scan.map(({ session, slugText }) => `S${session.sessionCounter}: ${slugText} -> ${target}`).join("; ");
  const confirmed = await vscode.window.showWarningMessage(
    `Force-repair ${scan.length} Codex session${plural} to "${target}"? Skips validation against the installed Codex. Targets: ${targets}`,
    "Force Repair",
    "Cancel"
  );
  // A turn can have started meanwhile.
  if (confirmed !== "Force Repair" || refusedMidTurn()) return;

  const outcome = applyRepairs(
    scan.map(({ session, fromSlug }) => ({ session, fromSlug, target })),
    workspacePath
  );
  // Or the next prompt would be refused for a model that isn't on the list.
  if (!isKnownCodexModel(target)) rememberUnlistedPin(target);
  showRepairOutcome(outcome, "force-repaired", `"${target}"`);
}
