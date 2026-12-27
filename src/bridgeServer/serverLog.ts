import { join } from "node:path";
import { appendBoundedLog } from "../engine/fs/boundedLog";
import { workspaceFolders } from "../engine/wat321Paths";
import { WORKSPACE_ID } from "./workspace";

const PATH = join(workspaceFolders(WORKSPACE_ID).bridge, "channel.log");
const MOST_BYTES = 50_000;

/** What the server did, for whoever looks into a fault. It has no other place, since stdout is its line to
 * Claude. */
export function log(level: "info" | "error", message: string): void {
  appendBoundedLog(PATH, `[${new Date().toISOString()}] [${level}] ${message}\n`, MOST_BYTES);
}
