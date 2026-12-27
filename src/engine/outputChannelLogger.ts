import * as vscode from "vscode";

/**
 * A log of its own in the list of outputs, for each part of WAT321. VS Code adds the times and keeps to the
 * user's log level.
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
