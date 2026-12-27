import * as vscode from "vscode";

/**
 * The rows that all menus of WAT321 have in common, so they look and work alike. Their colors are emoji,
 * since VS Code can't color a row's icon.
 */

/** What they say in the menu they're in. */
export interface MenuRowText {
  pause: string;
  resume: string;
  cancel: string;
}

type MenuRow<TAction extends string> = vscode.QuickPickItem & { action: TAction };

/** A pause only stops new prompts. One that runs goes on. */
export function makePauseResumeItem(
  paused: boolean,
  text: MenuRowText
): MenuRow<"pause" | "resume"> {
  return paused
    ? {
        label: "🟢 RESUME",
        description: text.resume,
        iconPath: new vscode.ThemeIcon("wat321-square-play"),
        action: "resume",
      }
    : {
        label: "🟡 PAUSE",
        description: text.pause,
        iconPath: new vscode.ThemeIcon("wat321-square-pause"),
        action: "pause",
      };
}

/** It's always there. Whether something runs is looked up at the click. */
export function makeCancelItem(text: MenuRowText): MenuRow<"cancel"> {
  return {
    label: "🔴 CANCEL",
    description: text.cancel,
    iconPath: new vscode.ThemeIcon("wat321-square-error"),
    action: "cancel",
  };
}

/** Blue leads somewhere and changes nothing. */
export function makeBackItem(): MenuRow<"back"> {
  return {
    label: "🔵 BACK",
    iconPath: new vscode.ThemeIcon("wat321-square-arrow-left"),
    action: "back",
  };
}

export function makeSeparator(label = ""): vscode.QuickPickItem {
  return { label, kind: vscode.QuickPickItemKind.Separator };
}
