import { join } from "node:path";
import { appendBoundedLog } from "../engine/fs/boundedLog";
import { createOutputChannelLogger } from "../engine/outputChannelLogger";
import { bridgeStateDir } from "../engine/wat321Paths";

/**
 * The Epic Handshake tier's logger: the interface every part of the
 * tier logs through, and the output-channel implementation behind it,
 * which also tees errors to disk. A child process and its event stream
 * are harder to debug than a poll, so this tier logs each lifecycle
 * step. It never logs a message body, a streamed delta, an attachment,
 * or anything about auth.
 */
export interface EpicHandshakeLogger {
  /** Lifecycle / state transition events. */
  info(message: string): void;
  /** Expected recoverable conditions (retry, crash-and-respawn). */
  warn(message: string): void;
  /** Unexpected failures that need attention. */
  error(message: string): void;
  /** Reveal the output channel, for a flow that just logged a
   * breakdown the user asked to see. */
  show(): void;
}

const CHANNEL_NAME = "WAT321: Epic Handshake";

/** Error lines also land in `errors.log` under the bridge state dir,
 * so the cause can still be read after the output channel is gone. */
const ERROR_LOG_MAX_BYTES = 1_000_000;
function appendErrorToDisk(line: string): void {
  appendBoundedLog(join(bridgeStateDir(), "errors.log"), line, ERROR_LOG_MAX_BYTES);
}

/** Swallows everything. Used before activate and after dispose so
 * `epicHandshakeLogger()` never hands back null. */
const SILENT: EpicHandshakeLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  show: () => undefined,
};

let active: EpicHandshakeLogger | null = null;

/** Create the tier logger on a VS Code output channel. Returns the
 * logger and a `dispose` so the caller releases the channel on
 * deactivate without holding the raw channel. */
export function createEpicHandshakeLogger(): {
  logger: EpicHandshakeLogger;
  dispose: () => void;
} {
  const channel = createOutputChannelLogger(CHANNEL_NAME);
  const logger: EpicHandshakeLogger = {
    info: (message) => channel.info(message),
    warn: (message) => channel.warn(message),
    error(message: string): void {
      channel.error(message);
      // ISO timestamp up front so a grep across the file lines up with
      // the inbox file mtimes in the bridge state dir.
      appendErrorToDisk(`[${new Date().toISOString()}] ${message}\n`);
    },
    show: () => channel.show(),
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

/** The live logger, for the few call sites too deep in the menu chain
 * to have one threaded to them (the Codex Defaults picker, which may
 * populate the model catalog when it opens). Not a general escape
 * hatch: prefer an injected logger wherever the wiring already reaches. */
export function epicHandshakeLogger(): EpicHandshakeLogger {
  return active ?? SILENT;
}
