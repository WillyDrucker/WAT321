import * as vscode from "vscode";

/**
 * The output-channel logger every tier logs through. One VS Code log
 * channel per tier, named "WAT321: <tier>" so the Output dropdown groups
 * them. VS Code stamps each line and applies the user's log level. The
 * channel stays hidden until the user picks it or a diagnostic path
 * calls `show()`.
 */

export interface OutputChannelLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  show(): void;
  dispose(): void;
}

export function createOutputChannelLogger(channelName: string): OutputChannelLogger {
  const channel = vscode.window.createOutputChannel(channelName, { log: true });
  return {
    info: (message) => channel.info(message),
    warn: (message) => channel.warn(message),
    error: (message) => channel.error(message),
    show: () => channel.show(true),
    dispose: () => channel.dispose(),
  };
}
