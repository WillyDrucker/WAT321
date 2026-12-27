import { join } from "node:path";
import { appendBoundedLog } from "../engine/fs/boundedLog";
import { createOutputChannelLogger, type OutputChannelLogger } from "../engine/outputChannelLogger";
import { bridgeStateDir } from "../engine/openWorkspace";

/**
 * The bridge's log. It names each step of a turn and never what's in it: no prompt, no answer and nothing
 * about the sign-in. Errors also go to a file, which outlives the window.
 */
export type EpicHandshakeLogger = Omit<OutputChannelLogger, "dispose">;

const CHANNEL_NAME = "WAT321: Epic Handshake";

const ERROR_LOG_MAX_BYTES = 1_000_000;
function appendErrorToDisk(line: string): void {
  appendBoundedLog(join(bridgeStateDir(), "errors.log"), line, ERROR_LOG_MAX_BYTES);
}

/** For before the start and after the end. */
const SILENT: EpicHandshakeLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  show: () => undefined,
};

let active: EpicHandshakeLogger | null = null;

export function createEpicHandshakeLogger(): { logger: EpicHandshakeLogger; dispose: () => void } {
  const channel = createOutputChannelLogger(CHANNEL_NAME);
  const logger: EpicHandshakeLogger = {
    ...channel,
    error(message) {
      channel.error(message);
      appendErrorToDisk(`[${new Date().toISOString()}] ${message}\n`);
    },
  };
  active = logger;
  return {
    logger,
    dispose: () => {
      active = null;
      channel.dispose();
    },
  };
}

/** The log for a menu, where handing it down through every menu above would be too much. */
export function epicHandshakeLogger(): EpicHandshakeLogger {
  return active ?? SILENT;
}
