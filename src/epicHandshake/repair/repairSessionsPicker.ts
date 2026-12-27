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
 * Repairs sessions on a model that this Codex doesn't run any more. Each one goes to the model Codex names in
 * its place, or else to the recommended one.
 */
export async function showRepairSessionsPicker(
  workspacePath: string | null
): Promise<void> {
  // Without the list nothing could be checked.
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
    // Codex didn't answer, there's no session, or all of them look right.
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

  // A null means that Codex didn't answer.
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
  // A turn can have started meanwhile.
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
