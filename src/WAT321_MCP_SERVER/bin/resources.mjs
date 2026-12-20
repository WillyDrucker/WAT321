import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { anyTargetEnabled, readEnabledTargets } from "./bridgeConfig.mjs";
import { listInboxResource } from "./codex/mailbox.mjs";
import { WORKSPACE_HASH } from "./epicHandshakePaths.mjs";
import { listNonCodexInboxResource } from "./nonCodexMailbox.mjs";
import { listSessionsResource } from "./opencode/sessions.mjs";
import { readCatalog, readLastUsedInstance, readServe } from "./routesConfig.mjs";

/**
 * The MCP resources: read-only state Claude fetches on demand (routes,
 * sessions, inboxes, status) and the `bridge://docs/*` pages. A
 * resource costs its URI, name, and description in `resources/list`,
 * and its body stays out of context until read. That is how the tool
 * descriptions stay lean: they point at a doc page instead of carrying
 * the guidance themselves.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = join(__dirname, "docs");

/** The docs ship beside this file and load once. A missing one reads
 * as a short placeholder, so the resource still answers. */
function loadDoc(fileName) {
  try {
    return readFileSync(join(DOCS_DIR, fileName), "utf8");
  } catch {
    return `(WAT321 doc \`${fileName}\` not found in bridge install. Reinstall the extension or run the Reset WAT321 command to re-extract bin assets.)`;
  }
}

const DISPATCH_DOC = loadDoc("dispatch.md");
const DISPATCH_ROUTING_DOC = loadDoc("dispatch-routing.md");
const DISPATCH_ERRORS_DOC = loadDoc("dispatch-errors.md");
const DISPATCH_JUDGEMENT_DOC = loadDoc("dispatch-judgement.md");
const INBOX_DOC = loadDoc("inbox.md");
const CODEX_COMPACT_DOC = loadDoc("codex-compact.md");

/** The compact command for THIS workspace, ready to paste. Claude's
 * shell has neither the workspace id nor the install path, and this
 * server has both. Forward slashes run under every shell Claude uses. */
function compactCommand() {
  const script = join(__dirname, "codex", "compactSession.mjs").replaceAll("\\", "/");
  return `node "${script}" ${WORKSPACE_HASH}`;
}

const RESOURCE_DEFS = [
  {
    uri: "bridge://instances",
    name: "Bridge instances",
    description: "Catalog of available AI backends.",
    mimeType: "application/json",
  },
  {
    uri: "bridge://sessions/opencode",
    name: "OpenCode sessions",
    description: "Active OpenCode session aliases.",
    mimeType: "application/json",
  },
  {
    uri: "bridge://sessions/local",
    name: "Local LLM sessions",
    description: "Active Local LLM session aliases.",
    mimeType: "application/json",
  },
  {
    uri: "bridge://inbox/codex",
    name: "Codex inbox",
    description: "Pending late replies from Codex.",
    mimeType: "application/json",
  },
  {
    uri: "bridge://inbox/opencode",
    name: "OpenCode inbox",
    description: "Pending fire-and-forget replies from OpenCode-aliased models.",
    mimeType: "application/json",
  },
  {
    uri: "bridge://inbox/local",
    name: "Local LLM inbox",
    description: "Pending fire-and-forget replies from Local LLM.",
    mimeType: "application/json",
  },
  {
    uri: "bridge://status",
    name: "Bridge status",
    description: "Enabled backends and the last-used route.",
    mimeType: "application/json",
  },
  {
    uri: "bridge://docs/dispatch",
    name: "Dispatch (core)",
    description: "Required first read before wat321_ask: wait modes + retrieval contract.",
    mimeType: "text/markdown",
  },
  {
    uri: "bridge://docs/dispatch/routing",
    name: "Dispatch routing",
    description: "Alias resolution, target capability matrix, sticky-flag mechanics.",
    mimeType: "text/markdown",
  },
  {
    uri: "bridge://docs/dispatch/errors",
    name: "Dispatch errors",
    description: "Error patterns and recovery without looping.",
    mimeType: "text/markdown",
  },
  {
    uri: "bridge://docs/dispatch/judgement",
    name: "Dispatch judgement",
    description: "Optional. When to override sticky Adaptive with explicit fire_and_forget on implicit user intent.",
    mimeType: "text/markdown",
  },
  {
    uri: "bridge://docs/inbox",
    name: "Inbox reference",
    description: "Required reading before wat321_bridge: drain mechanics, why never to read inbox files directly.",
    mimeType: "text/markdown",
  },
  {
    uri: "bridge://docs/codex/compact",
    name: "Compact the Codex session",
    description: "Read when asked to compact the Codex session: the one command to run.",
    mimeType: "text/markdown",
  },
];

/** The resources Claude is offered. A resource named for one target
 * shows only while that target is on, its own doc included. Everything
 * else shows while any target is on, so a user with all of them off
 * pays for no resource, as they pay for no tool. */
export function filterEnabledResources(enabled) {
  if (!anyTargetEnabled(enabled)) return [];
  return RESOURCE_DEFS.filter((r) => {
    if (r.uri.includes("/codex") && !enabled.codex) return false;
    if (r.uri.includes("/opencode") && !enabled.opencode) return false;
    if (r.uri.includes("/local") && !enabled.local) return false;
    return true;
  });
}

/** The declared type of a resource, JSON for a URI with no entry. */
export function resourceMimeType(uri) {
  const def = RESOURCE_DEFS.find((r) => r.uri === uri);
  return def?.mimeType ?? "application/json";
}

/** The body of a `bridge://` resource: JSON text for state, markdown
 * for a doc. Throws for a URI it does not serve. */
export async function readResourceContent(uri) {
  if (uri === "bridge://instances") {
    const catalog = readCatalog();
    // Every route runs through the one managed server, so they are
    // ready together or not at all.
    const { unavailable } = readServe();
    return JSON.stringify(
      {
        instances: catalog.instances.map((i) => ({
          id: i.id,
          alias: i.alias,
          kind: i.kind,
          model: i.model,
          dataRetention: i.dataRetention,
          ready: unavailable === undefined,
        })),
        activeInstanceId: catalog.activeInstanceId,
        ...(unavailable ? { notReady: unavailable } : {}),
      },
      null,
      2
    );
  }
  if (uri === "bridge://sessions/opencode" || uri === "bridge://sessions/local") {
    const target = uri.endsWith("/local") ? "local" : "opencode";
    return JSON.stringify(await listSessionsResource(target), null, 2);
  }
  if (uri === "bridge://inbox/codex") {
    return JSON.stringify(await listInboxResource(), null, 2);
  }
  if (uri === "bridge://inbox/opencode" || uri === "bridge://inbox/local") {
    const target = uri.endsWith("/local") ? "local" : "opencode";
    return JSON.stringify(listNonCodexInboxResource(target), null, 2);
  }
  if (uri === "bridge://status") {
    const lastUsed = readLastUsedInstance();
    return JSON.stringify(
      {
        enabled: readEnabledTargets(),
        lastUsed: lastUsed
          ? {
              instanceId: lastUsed.instanceId,
              alias: lastUsed.alias,
              at: lastUsed.at,
            }
          : null,
      },
      null,
      2
    );
  }
  if (uri === "bridge://docs/dispatch") return DISPATCH_DOC;
  if (uri === "bridge://docs/dispatch/routing") return DISPATCH_ROUTING_DOC;
  if (uri === "bridge://docs/dispatch/errors") return DISPATCH_ERRORS_DOC;
  if (uri === "bridge://docs/dispatch/judgement") return DISPATCH_JUDGEMENT_DOC;
  if (uri === "bridge://docs/inbox") return INBOX_DOC;
  if (uri === "bridge://docs/codex/compact") {
    return CODEX_COMPACT_DOC.replace("{{COMPACT_COMMAND}}", compactCommand);
  }
  throw new Error(`Unknown resource URI: ${uri}`);
}
