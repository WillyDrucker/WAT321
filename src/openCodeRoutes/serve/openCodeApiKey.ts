import * as vscode from "vscode";

/**
 * The user's API key for OpenCode, if there is one. VS Code keeps it encrypted, and the managed server gets it
 * through its environment, so it's never in a file. Without one OpenCode goes by the user's own sign-in.
 */

/** Users have their key stored under this name, so it stays. */
export const OPENCODE_API_KEY_SECRET = "wat321.modelBridge.zen.apiKey";

/** The key, or an empty text when there's none or VS Code can't give it. */
export async function readOpenCodeApiKey({ secrets }: vscode.ExtensionContext): Promise<string> {
  try {
    return (await secrets.get(OPENCODE_API_KEY_SECRET)) ?? "";
  } catch {
    return "";
  }
}

export async function promptAndStoreOpenCodeApiKey(context: vscode.ExtensionContext): Promise<void> {
  const hasKey = (await readOpenCodeApiKey(context)) !== "";
  const value = await vscode.window.showInputBox({
    title: hasKey ? "Update OpenCode API Key" : "Set OpenCode API Key",
    prompt:
      "An API key from your OpenCode account at https://opencode.ai. Stored in VS Code's SecretStorage, encrypted by the OS keychain.",
    placeHolder: hasKey ? "Enter to keep the current key, or paste a new one" : "Paste your OpenCode API key",
    password: true,
    ignoreFocusOut: true,
    validateInput: ({ length }) => (length > 0 && length < 16 ? "That looks too short for a key." : undefined),
  });
  if (value === undefined) return;
  if (value === "") {
    if (hasKey) void vscode.window.showInformationMessage("OpenCode API key unchanged.");
    return;
  }
  await context.secrets.store(OPENCODE_API_KEY_SECRET, value);
  void vscode.window.showInformationMessage("OpenCode API key stored.");
}

export async function clearOpenCodeApiKey(context: vscode.ExtensionContext): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    "Clear the OpenCode API key? Cloud routes go back to your OpenCode sign-in or free allowance.",
    "Clear",
    "Cancel"
  );
  if (choice !== "Clear") return;
  await forgetOpenCodeApiKey(context);
  void vscode.window.showInformationMessage("OpenCode API key cleared.");
}

/** Without asking, for Reset WAT321. */
export async function forgetOpenCodeApiKey({ secrets }: vscode.ExtensionContext): Promise<void> {
  try {
    await secrets.delete(OPENCODE_API_KEY_SECRET);
  } catch {
    // There may have been none.
  }
}
