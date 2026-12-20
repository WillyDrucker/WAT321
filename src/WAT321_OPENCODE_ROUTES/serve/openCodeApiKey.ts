import * as vscode from "vscode";

/**
 * The user's optional OpenCode API key, held in VS Code SecretStorage.
 * The serve manager hands it to the managed server through its
 * environment, where OpenCode's own provider picks it up, so the key
 * never reaches a file. Without one OpenCode runs on whatever the
 * user's own OpenCode sign-in or free allowance gives it.
 */

/** SecretStorage key. It keeps the spelling earlier installs stored
 * the key under, so an existing key is still found. */
export const OPENCODE_API_KEY_SECRET = "wat321.modelBridge.zen.apiKey";

/** The stored key, or an empty string. Never throws: a SecretStorage
 * failure reads as no key. */
export async function readOpenCodeApiKey(context: vscode.ExtensionContext): Promise<string> {
  try {
    return (await context.secrets.get(OPENCODE_API_KEY_SECRET)) ?? "";
  } catch {
    return "";
  }
}

/** Prompt for the key and store it. The confirmation never echoes the
 * value. */
export async function promptAndStoreOpenCodeApiKey(
  context: vscode.ExtensionContext
): Promise<void> {
  const existing = (await readOpenCodeApiKey(context)).length > 0;
  const value = await vscode.window.showInputBox({
    title: existing ? "Update OpenCode API Key" : "Set OpenCode API Key",
    prompt:
      "An API key from your OpenCode account at https://opencode.ai. Stored in VS Code's SecretStorage, encrypted by the OS keychain.",
    placeHolder: existing
      ? "Enter to keep the current key, or paste a new one"
      : "Paste your OpenCode API key",
    password: true,
    ignoreFocusOut: true,
    validateInput: (input) =>
      input.length > 0 && input.length < 16 ? "That looks too short for a key." : undefined,
  });

  if (value === undefined) return;
  if (value.length === 0) {
    if (existing) void vscode.window.showInformationMessage("OpenCode API key unchanged.");
    return;
  }
  await context.secrets.store(OPENCODE_API_KEY_SECRET, value);
  void vscode.window.showInformationMessage("OpenCode API key stored.");
}

/** Remove the key after a confirmation. */
export async function clearOpenCodeApiKey(context: vscode.ExtensionContext): Promise<void> {
  const confirm = await vscode.window.showWarningMessage(
    "Clear the OpenCode API key? Cloud routes go back to your OpenCode sign-in or free allowance.",
    "Clear",
    "Cancel"
  );
  if (confirm !== "Clear") return;
  await forgetOpenCodeApiKey(context);
  void vscode.window.showInformationMessage("OpenCode API key cleared.");
}

/** Remove the key with no prompt, for Reset WAT321. */
export async function forgetOpenCodeApiKey(context: vscode.ExtensionContext): Promise<void> {
  try {
    await context.secrets.delete(OPENCODE_API_KEY_SECRET);
  } catch {
    // best-effort
  }
}
