import { dirname, join } from "node:path";
import type { BridgeTarget } from "../engine/bridgeTypes";
import { listLateReplies } from "../engine/mailbox/lateReplies";
import { isBridgePaused, pickedWaitMode } from "../shared/bridge/bridgeFlags";
import { readLastRouteId } from "../shared/bridge/openCodeBeat";
import { NO_SERVER } from "../shared/bridge/openCodeCall";
import { managedServe, readRoutesConfig } from "../shared/bridge/routesConfig";
import { readServerSettings, sessionDisplayName, type ServerSettings } from "../shared/bridge/serverSettings";
import { readAliases, type SessionTarget } from "../shared/bridge/sessionAliases";
import compactPage from "./docs/codex-compact.md";
import errorsPage from "./docs/dispatch-errors.md";
import routingPage from "./docs/dispatch-routing.md";
import dispatchPage from "./docs/dispatch.md";
import inboxPage from "./docs/inbox.md";
import { WORKSPACE_ID } from "./workspace";

/**
 * The pages Claude can read, state and help. Claude pays for a page's line in the list, and for its text only
 * once it reads it. So the tools stay short and point here.
 */
interface Page {
  uri: string;
  name: string;
  description: string;
  /** The backend it's about. Without one it's there as long as any backend is on. */
  target?: BridgeTarget;
  /** State as an object, help as text. */
  read: () => object | string;
}

const PREVIEW_LENGTH = 200;

const PAGES: Page[] = [
  { uri: "bridge://instances", name: "Bridge instances", description: "Catalog of available AI backends.", read: routes },
  {
    uri: "bridge://sessions/opencode",
    name: "OpenCode sessions",
    description: "Active OpenCode session aliases.",
    target: "opencode",
    read: () => sessions("opencode"),
  },
  {
    uri: "bridge://sessions/local",
    name: "Local LLM sessions",
    description: "Active Local LLM session aliases.",
    target: "local",
    read: () => sessions("local"),
  },
  {
    uri: "bridge://inbox/codex",
    name: "Codex inbox",
    description: "Pending late replies from Codex.",
    target: "codex",
    read: () => pendingReplies("codex"),
  },
  {
    uri: "bridge://inbox/opencode",
    name: "OpenCode inbox",
    description: "Pending fire-and-forget replies from OpenCode-aliased models.",
    target: "opencode",
    read: () => pendingReplies("opencode"),
  },
  {
    uri: "bridge://inbox/local",
    name: "Local LLM inbox",
    description: "Pending fire-and-forget replies from Local LLM.",
    target: "local",
    read: () => pendingReplies("local"),
  },
  {
    uri: "bridge://status",
    name: "Bridge status",
    description: "Enabled backends, pause, wait mode, and the last-used route.",
    read: status,
  },
  {
    uri: "bridge://docs/dispatch",
    name: "Dispatch (core)",
    description: "Required first read before wat321_ask: wait modes + retrieval contract.",
    read: () => dispatchPage,
  },
  {
    uri: "bridge://docs/dispatch/routing",
    name: "Dispatch routing",
    description: "Alias resolution, sessions, and what each target can do.",
    read: () => routingPage,
  },
  {
    uri: "bridge://docs/dispatch/errors",
    name: "Dispatch errors",
    description: "Error patterns and recovery without looping.",
    read: () => errorsPage,
  },
  {
    uri: "bridge://docs/inbox",
    name: "Inbox reference",
    description: "Required reading before wat321_bridge: drain mechanics, why never to read inbox files directly.",
    read: () => inboxPage,
  },
  {
    uri: "bridge://docs/codex/compact",
    name: "Compact the Codex session",
    description: "Read when asked to compact the Codex session: the one command to run.",
    target: "codex",
    read: () => compactPage.replace("{{COMPACT_COMMAND}}", compactCommand),
  },
];

export function offeredPages(enabled: ServerSettings["enabled"]) {
  if (!Object.values(enabled).includes(true)) return [];
  return PAGES.filter(({ target }) => target === undefined || enabled[target]).map((page) => ({
    uri: page.uri,
    name: page.name,
    description: page.description,
    mimeType: page.uri.startsWith("bridge://docs/") ? "text/markdown" : "application/json",
  }));
}

export function readPage(uri: string): { mimeType: string; text: string } {
  const page = PAGES.find((one) => one.uri === uri);
  if (page === undefined) throw new Error(`Unknown resource URI: ${uri}`);
  const content = page.read();
  return typeof content === "string"
    ? { mimeType: "text/markdown", text: content }
    : { mimeType: "application/json", text: JSON.stringify(content, null, 2) };
}

function routes(): object {
  const config = readRoutesConfig(WORKSPACE_ID);
  // One server runs them all, so they're ready together or not at all.
  const isReady = managedServe(config) !== null;
  return {
    instances: (config?.instances ?? []).map(({ id, alias, kind, model, dataRetention }) => ({ id, alias, kind, model, dataRetention, ready: isReady })),
    activeInstanceId: config?.activeInstanceId || null,
    ...(!isReady && { notReady: config?.openCodeServerIssue || NO_SERVER }),
  };
}

function sessions(target: SessionTarget): object {
  const known = readRoutesConfig(WORKSPACE_ID)?.instances ?? [];
  const aliases = readAliases(WORKSPACE_ID);
  return {
    sessions: Object.entries(aliases[target]).map(([alias, { sessionId, instanceId }]) => {
      const route = known.find(({ id }) => id === instanceId);
      return {
        alias,
        active: aliases.activeAliases[target] === alias,
        sessionId,
        displayName: sessionDisplayName(WORKSPACE_ID, target, alias),
        instance: route === undefined ? null : { id: route.id, alias: route.alias, model: route.model },
      };
    }),
  };
}

/** Only how each begins, since whoever wants a reply collects it, and would pay for its text twice. */
function pendingReplies(target: BridgeTarget): object {
  const replies = listLateReplies(WORKSPACE_ID, [target]);
  return {
    pending: replies.map(({ envelope, arrivedAt, sizeKb }) => ({
      id: envelope.id,
      dispatch: envelope.replyToId ?? null,
      from: envelope.alias ?? target,
      failed: envelope.error === true,
      arrivedAt: new Date(arrivedAt).toISOString(),
      sizeKb,
      preview: envelope.body.slice(0, PREVIEW_LENGTH),
    })),
    note: replies.length === 0 ? "Inbox is empty." : "Collect them with `wat321_bridge()`. This page only shows how each one begins.",
  };
}

function status(): object {
  const lastId = readLastRouteId(WORKSPACE_ID);
  const last = readRoutesConfig(WORKSPACE_ID)?.instances.find(({ id }) => id === lastId);
  return {
    enabled: readServerSettings(WORKSPACE_ID).enabled,
    paused: isBridgePaused(WORKSPACE_ID),
    waitMode: pickedWaitMode(WORKSPACE_ID),
    lastUsed: last === undefined ? null : { instanceId: last.id, alias: last.alias },
  };
}

/** Claude's shell knows neither the workspace's id nor where the script lies. Forward slashes are right in
 * every shell it uses. */
function compactCommand(): string {
  const script = join(dirname(process.argv[1]), "codex", "compactSession.mjs").replaceAll("\\", "/");
  return `node "${script}" ${WORKSPACE_ID}`;
}
