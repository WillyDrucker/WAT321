import * as vscode from "vscode";

/**
 * The QuickPick rows every WAT321 menu shares, so the menus speak one
 * visual language: 🔵 BACK on top of a submenu, 🟡 PAUSE or 🟢 RESUME
 * and 🔴 CANCEL at the bottom. Constraint: the color is an emoji in the
 * label, because VS Code cannot tint a QuickPick row's icon. Each menu
 * passes its own `MenuRowText` for the descriptions.
 */

/** The descriptions a menu shows on the shared rows. */
export interface MenuRowText {
  pause: string;
  resume: string;
  cancel: string;
}

type MenuRow<TAction extends string> = vscode.QuickPickItem & { action: TAction };

/** The Pause row, or Resume while paused. Always shown: a pause blocks
 * only new prompts and tool calls, and the one in flight runs on. */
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

/** The Cancel row. Always shown: its handler decides at the click
 * whether anything is in flight, so an idle click says so and leaves no
 * cancel flag behind for the next dispatch. */
export function makeCancelItem(text: MenuRowText): MenuRow<"cancel"> {
  return {
    label: "🔴 CANCEL",
    description: text.cancel,
    iconPath: new vscode.ThemeIcon("wat321-square-error"),
    action: "cancel",
  };
}

/** The row that returns to the parent menu. Blue marks navigation and
 * never an action. */
export function makeBackItem(): MenuRow<"back"> {
  return {
    label: "🔵 BACK",
    iconPath: new vscode.ThemeIcon("wat321-square-arrow-left"),
    action: "back",
  };
}

/** A separator, labeled or blank. QuickPick reserves `kind` for
 * separators, which is why row discriminators elsewhere are named
 * `rowKind`. */
export function makeSeparator(label = ""): vscode.QuickPickItem {
  return { label, kind: vscode.QuickPickItemKind.Separator };
}
