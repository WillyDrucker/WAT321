import * as vscode from "vscode";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isPaused, setPaused } from "../bridgeWindowState";
import { EPIC_HANDSHAKE_MENU_TEXT } from "../statusBar/menuActions";

/** A row without a value, such as a heading, can't be picked. */
export type ValueRow<TValue> = vscode.QuickPickItem & { value?: TValue };

/** What a list of values ends with. The menu it was opened from cancels the turn. */
export type PickResult<TValue> = { kind: "picked"; value: TValue } | { kind: "closed" } | { kind: "cancel-turn" };

/** Shows a list of values between the rows that every menu of the bridge has. */
export async function pickValue<TValue>(
  rows: ValueRow<TValue>[],
  options: { title: string; placeHolder: string }
): Promise<PickResult<TValue>> {
  const back = makeBackItem();
  const pause = makePauseResumeItem(isPaused(), EPIC_HANDSHAKE_MENU_TEXT);
  const cancel = makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT);
  const pick = await vscode.window.showQuickPick<ValueRow<TValue>>([back, ...rows, pause, cancel], options);
  if (pick === pause) setPaused(pause.action === "pause");
  if (pick === cancel) return { kind: "cancel-turn" };
  return pick?.value === undefined ? { kind: "closed" } : { kind: "picked", value: pick.value };
}
