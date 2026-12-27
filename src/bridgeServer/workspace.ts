import { NO_FOLDER_ID } from "../engine/workspaceHash";

/** The workspace this server speaks for. The window that set the bridge up wrote it into the entry Claude
 * starts the server by, since the folder it's started in can be another one. */
export const WORKSPACE_ID = process.env.WAT321_WORKSPACE_ID || NO_FOLDER_ID;

/** Only for people who read a prompt's file. Mail finds its way by the id. */
export const WORKSPACE_PATH = process.env.WAT321_WORKSPACE_PATH || process.cwd();

/** Without a folder no window takes mail, so a prompt left there would never be answered. */
export const HAS_FOLDER = WORKSPACE_ID !== NO_FOLDER_ID;
export const NEEDS_FOLDER =
  "This needs a folder that is open in VS Code, and this session has none, so nothing was sent. Tell the user to open a folder there and to start the Claude session in it.";
