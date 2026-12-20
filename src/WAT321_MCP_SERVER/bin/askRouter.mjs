import { errorResult } from "./mcpResults.mjs";
import { readCatalog, readLastUsedInstance } from "./routesConfig.mjs";

/**
 * Resolves the free-form `alias` of a `wat321_ask` to a dispatch target
 * and, for a named route, its instance id. Catalog-driven with no model
 * in the loop, so a new route needs no change here. In order: a target
 * keyword, an exact alias or id, a single substring match (several are
 * reported as ambiguous), and with no alias the default route.
 */

const TARGET_KEYWORDS = new Map([
  ["codex", "codex"],
  ["opencode", "opencode"],
  ["local", "local"],
  ["local llm", "local"],
  ["local-llm", "local"],
]);

function instanceKindToTarget(kind) {
  return kind === "local" ? "local" : "opencode";
}

function makeRouter() {
  const catalog = readCatalog();
  function resolve(alias) {
    if (alias === null || alias === undefined) {
      return { useDefault: true };
    }
    const norm = String(alias).trim().toLowerCase();
    if (norm.length === 0) return { useDefault: true };
    if (TARGET_KEYWORDS.has(norm)) {
      return { target: TARGET_KEYWORDS.get(norm) };
    }
    for (const inst of catalog.instances) {
      const a = String(inst.alias || "").toLowerCase();
      const id = String(inst.id || "").toLowerCase();
      if (a === norm || id === norm) {
        return { target: instanceKindToTarget(inst.kind), instance_id: inst.id };
      }
    }
    const candidates = catalog.instances.filter((inst) => {
      const a = String(inst.alias || "").toLowerCase();
      const id = String(inst.id || "").toLowerCase();
      return a.includes(norm) || id.includes(norm);
    });
    if (candidates.length === 1) {
      const inst = candidates[0];
      return { target: instanceKindToTarget(inst.kind), instance_id: inst.id };
    }
    if (candidates.length > 1) {
      return {
        ambiguous: true,
        candidates: candidates.map((c) => c.alias || c.id),
      };
    }
    return { unknown: true, alias };
  }
  return { resolve, catalog };
}

/** `{ target, instance_id?, named? }` for a `wat321_ask`, or `{ error }`
 * with the result to return. `named` marks a route the caller asked
 * for, as against the default one. A `target` argument, which the
 * schema does not offer, is taken as given. */
export function resolveAskTarget(args, enabled) {
  const router = makeRouter();
  const explicitTarget = typeof args?.target === "string" ? args.target : null;
  const explicitInstance =
    typeof args?.instance_id === "string" ? args.instance_id : null;
  const alias = typeof args?.alias === "string" ? args.alias : null;

  if (explicitTarget !== null) {
    return {
      target: explicitTarget,
      instance_id: explicitInstance ?? undefined,
      named: explicitInstance !== null,
    };
  }

  const resolved = router.resolve(alias);
  if (resolved.ambiguous) {
    return {
      error: errorResult(
        `Alias '${alias}' is ambiguous - matched: ${resolved.candidates.join(", ")}. Be more specific.`
      ),
    };
  }
  if (resolved.unknown) {
    return {
      error: errorResult(
        `Alias '${resolved.alias}' is not a known backend. Read the bridge://instances resource for available aliases, or use a known target keyword (Codex / OpenCode / Local LLM).`
      ),
    };
  }
  if (!resolved.useDefault) {
    return {
      target: resolved.target,
      instance_id: resolved.instance_id,
      named: resolved.instance_id !== undefined,
    };
  }

  // The default route: the last-used route, then the active one, then
  // Codex, which is what the widget shows. A candidate whose target is
  // off is passed over, since the refusal it would draw reads as a
  // broken bridge. A named alias for a disabled target still errors.
  const usable = (inst) =>
    inst !== undefined && enabled[instanceKindToTarget(inst.kind)];

  const lastUsed = readLastUsedInstance();
  if (lastUsed?.instanceId) {
    const inst = router.catalog.instances.find((i) => i.id === lastUsed.instanceId);
    if (usable(inst)) {
      return { target: instanceKindToTarget(inst.kind), instance_id: inst.id };
    }
  }
  if (router.catalog.activeInstanceId) {
    const inst = router.catalog.instances.find(
      (i) => i.id === router.catalog.activeInstanceId
    );
    if (usable(inst)) {
      return { target: instanceKindToTarget(inst.kind), instance_id: inst.id };
    }
  }
  if (enabled.codex) return { target: "codex" };
  return {
    error: errorResult(
      "No alias passed and no default could be resolved. Pass alias='Codex' / 'Big Pickle' / etc., or set an active instance via the WAT321 widget."
    ),
  };
}
