import * as vscode from "vscode";
import {
  findRoutesInstance,
  readOpenCodeRoutesConfigSnapshot,
} from "../../shared/bridge/openCodeRoutesConfigSnapshot";
import { activeSessionOf, readAliases } from "../../shared/bridge/sessionAliases";
import { makeBackItem, makeSeparator } from "../../shared/ui/menuRows";
import { forgetOpenCodeLastUsed } from "../dispatch/openCodeDispatchHeartbeat";
import { writePickedInstanceId } from "../preferences";

/**
 * Active-instance picker for OpenCode Routes, behind the internal
 * `wat321.modelBridge.pickActiveInstance` command. The Epic Handshake
 * session menu runs it from its MODEL row with `remote`, which keeps
 * the local route out of the list: that one has its own menu.
 */

interface InstanceRow extends vscode.QuickPickItem {
  /** Absent on the BACK and separator rows. */
  instanceId?: string;
}

export async function pickActiveInstance(kindFilter?: "remote" | "local"): Promise<void> {
  const config = readOpenCodeRoutesConfigSnapshot();
  const instances = (config?.instances ?? []).filter(
    (i) => kindFilter === undefined || i.kind === kindFilter
  );

  const items: InstanceRow[] = [
    makeBackItem(),
    makeSeparator(),
    ...instances.map((inst): InstanceRow => ({
      label: `${inst.id === config?.activeInstanceId ? "✔️ " : ""}${inst.alias}`,
      description: `${inst.kind} - ${inst.dataRetention === "retained" ? "retained" : "local"}`,
      detail: inst.kind === "local" ? inst.endpoint : `model=${inst.model}`,
      instanceId: inst.id,
    })),
  ];

  const pick = await vscode.window.showQuickPick(items, {
    title: "Active OpenCode instance",
    placeHolder: "Pick the route new sessions start on",
  });
  const picked = instances.find((i) => i.id === pick?.instanceId);
  if (!picked) return;

  if (!writePickedInstanceId(picked.id)) {
    void vscode.window.showWarningMessage("OpenCode: the active instance could not be saved.");
    return;
  }
  // The route a prompt last ran on leads the default until the user
  // picks. A pick is the newer intent, so it takes the lead back.
  forgetOpenCodeLastUsed();

  // A session keeps the route it was created on, so the pick reaches
  // the active session only when a new one starts.
  const target = picked.kind === "local" ? "local" : "opencode";
  const aliases = readAliases();
  const session = activeSessionOf(aliases, target);
  const bound = session ? findRoutesInstance(config, session.instanceId, picked.kind) : null;
  const stays =
    bound !== null && bound.id !== picked.id
      ? ` Session ${aliases.activeAliases[target]} stays on ${bound.alias}. Start a new session to use ${picked.alias}.`
      : "";
  void vscode.window.showInformationMessage(
    `OpenCode: active instance set to ${picked.alias}.${stays}`
  );
}
