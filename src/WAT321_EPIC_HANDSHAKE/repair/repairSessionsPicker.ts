import * as vscode from "vscode";
import {
  listKnownCodexSlugs,
  preferredRepairSlug,
} from "../../shared/providers/codex/models";
import { ensureCodexCatalog } from "../codexSettings/codexCatalogRefresh";
import { epicHandshakeLogger } from "../epicHandshakeLogger";
import { runForceRepairFlow } from "./forceRepairFlow";
import { showRepairOutcome } from "./repairOutcomeToast";
import {
  applyRepairs,
  findRepairableSessions,
  type RepairCandidate,
} from "./repairSessionsScan";
import { refusedMidTurn } from "../bridgeWindowState";
import { listRecoverableSessions } from "../codexThread/sessionRecovery";
import { loadBridgeThreadRecord } from "../codexThread/threadRecord";

/**
 * The Repair Sessions flow, for sessions whose stored model the
 * installed Codex no longer runs after an upgrade or a retirement. Each
 * one repairs onto the successor Codex names for its old slug, else
 * onto Codex's default. When Codex calls every slug valid and prompts
 * still fail, `forceRepairFlow.ts` takes over. The caller refuses this
 * flow mid-turn, and it asks once more before it writes.
 */
export async function showRepairSessionsPicker(
  workspacePath: string | null
): Promise<void> {
  // Only the running app-server can say whether a stored slug is still
  // valid. Without this read the catalog may be empty, and no session
  // could be checked.
  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Window,
      title: "WAT321: reading Codex models",
    },
    () => ensureCodexCatalog(epicHandshakeLogger())
  );

  const sessions =
    workspacePath !== null ? listRecoverableSessions(workspacePath) : [];
  const repairable = findRepairableSessions(workspacePath, sessions);
  if (repairable.length === 0) {
    // An empty list has three causes, and each gets its own answer:
    // Codex unreachable, no sessions at all, or every slug valid.
    const knownSlugs = listKnownCodexSlugs();
    const hasBridgeRecord =
      workspacePath !== null &&
      loadBridgeThreadRecord(workspacePath).threadId !== null;
    const anyScanCandidates = sessions.length > 0 || hasBridgeRecord;

    if (knownSlugs.length === 0) {
      void vscode.window.showWarningMessage(
        "Epic Handshake: Codex could not be reached, so session models cannot be checked right now. Repair will work once Codex is available."
      );
      return;
    }
    if (!anyScanCandidates) {
      void vscode.window.showInformationMessage(
        "Epic Handshake: no bridge sessions exist for this workspace yet. Send a Claude to Codex prompt to create one."
      );
      return;
    }
    await runForceRepairFlow(workspacePath, sessions, knownSlugs);
    return;
  }

  // The default is the last resort for every entry, so a null target
  // anywhere means no app-server answered at all.
  const plan = repairable.map((r) => ({
    ...r,
    target: preferredRepairSlug(r.badSlug),
  }));
  const planned = plan.filter(
    (p): p is RepairCandidate & { target: string } => p.target !== null
  );
  if (planned.length !== plan.length) {
    void vscode.window.showErrorMessage(
      "Epic Handshake: Codex could not be reached, so a repair target cannot be suggested right now."
    );
    return;
  }
  const targets = [...new Set(planned.map((p) => p.target))].join(", ");
  const summary = planned
    .map((r) => `S${r.session.sessionCounter}: ${r.badSlug} -> ${r.target}`)
    .join("; ");

  const confirm = await vscode.window.showWarningMessage(
    `Repair ${planned.length} Codex session${
      planned.length === 1 ? "" : "s"
    }? Each session's stored model slug will be rewritten to the model Codex recommends in its place. Targets: ${summary}.`,
    "Repair all",
    "Cancel"
  );
  if (confirm !== "Repair all") return;
  // The repair rewrites rollout headers, and a turn can start while
  // the confirmation is open.
  if (refusedMidTurn()) return;

  const outcome = applyRepairs(
    planned.map((p) => ({
      session: p.session,
      fromSlug: p.badSlug,
      target: p.target,
    })),
    workspacePath
  );
  showRepairOutcome(outcome, "repaired", targets);
}
