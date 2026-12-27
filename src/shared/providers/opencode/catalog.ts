/**
 * The routes of OpenCode Routes: the user's local model, and the ones OpenCode offers this account. Those
 * come from its server, so a new one shows up by itself. Until the first list is there it's only the default.
 */

const LOCAL_INSTANCE_ID = "local-llm";

/** The names in `opencode.json`. The local provider is ours, and the other is OpenCode's own. */
export const LOCAL_PROVIDER_ID = "llama.cpp";
export const CLOUD_PROVIDER_ID = "opencode";

/** llama.cpp answers with the model it has loaded, whatever it's called here. */
export const LOCAL_MODEL_ID = "local";

export interface RouteEntry {
  id: string;
  alias: string;
  /** Empty for the local one. */
  model: string;
  kind: "local" | "remote";
  dataRetention: "local" | "retained";
  harnessProviderID: string;
  /** Unknown until the server names it. The tokens then show without a percentage. */
  contextWindow?: number;
}

export interface ModelRef {
  id: string;
  providerID: string;
}

/** Null leaves a session on the model it has. */
export function modelRefForTarget(
  target: "opencode" | "local",
  route: Pick<RouteEntry, "model" | "harnessProviderID"> | null
): ModelRef | null {
  if (target === "local") return { id: LOCAL_MODEL_ID, providerID: LOCAL_PROVIDER_ID };
  return route?.model ? { id: route.model, providerID: route.harnessProviderID } : null;
}

export interface ServeModel {
  modelID: string;
  providerID: string;
  name: string;
  enabled: boolean;
  status: string;
  limit: { context: number; input?: number };
}

/** For a prompt when the user has picked none. */
export const DEFAULT_CLOUD_ROUTE: RouteEntry = {
  id: "big-pickle",
  alias: "Big Pickle",
  model: "big-pickle",
  kind: "remote",
  dataRetention: "retained",
  harnessProviderID: CLOUD_PROVIDER_ID,
};

/** llama-server says how much it takes once it runs. */
export const LOCAL_ROUTE: RouteEntry = {
  id: LOCAL_INSTANCE_ID,
  alias: "Local LLM",
  model: "",
  kind: "local",
  dataRetention: "local",
  harnessProviderID: LOCAL_PROVIDER_ID,
};

/** The saved picks and sessions have the names in this form. */
function routeIdFor(modelID: string): string {
  return modelID.replace(/\./g, "-");
}

/** The default first, and the rest in OpenCode's order. Empty when there's none in it, and then the list from
 * before stays. */
export function cloudRoutesFromModels(models: readonly ServeModel[]): RouteEntry[] {
  const routes = models
    .filter(
      (m) => m.providerID === CLOUD_PROVIDER_ID && m.enabled && m.status !== "deprecated"
    )
    .map((m): RouteEntry => ({
      id: routeIdFor(m.modelID),
      alias: m.name.replace(/\s+free$/i, ""),
      model: m.modelID,
      kind: "remote",
      dataRetention: "retained",
      harnessProviderID: CLOUD_PROVIDER_ID,
      // OpenCode goes by the input limit when there is one.
      contextWindow: m.limit.input ?? m.limit.context,
    }));
  const defaultIndex = routes.findIndex((r) => r.id === DEFAULT_CLOUD_ROUTE.id);
  if (defaultIndex > 0) routes.unshift(...routes.splice(defaultIndex, 1));
  return routes;
}
