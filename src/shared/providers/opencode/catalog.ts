/**
 * The routes OpenCode Routes dispatches to: the user's local LLM and
 * the cloud models OpenCode offers this account. Cloud routes are read
 * from the managed server's own model list, so the catalog follows
 * OpenCode with no release of ours. `DEFAULT_CLOUD_ROUTE` stands in
 * until the first list arrives.
 */

export const LOCAL_INSTANCE_ID = "local-llm";

/** Provider ids as the managed `opencode.json` and OpenCode name them.
 * The local provider is ours, declared by `configBuilder.ts`. The cloud
 * provider is OpenCode's own, which carries its free and account
 * models. */
export const LOCAL_PROVIDER_ID = "llama.cpp";
export const CLOUD_PROVIDER_ID = "opencode";

/** The one model the local provider declares. llama.cpp answers with
 * whatever it has loaded, so a fixed name stays right across swaps. */
export const LOCAL_MODEL_ID = "local";

export interface RouteEntry {
  id: string;
  alias: string;
  /** Model id under the route's provider. Empty for the local route,
   * whose provider declares the single `LOCAL_MODEL_ID`. */
  model: string;
  kind: "local" | "remote";
  dataRetention: "local" | "retained";
  harnessProviderID: string;
  /** Usable context window in tokens. Undefined renders tokens without
   * a percentage. */
  contextWindow?: number;
}

/** A provider and model pair, the way OpenCode addresses a model. */
export interface ModelRef {
  id: string;
  providerID: string;
}

/** The model a target's sessions run on. A local session always runs
 * the local provider's one model. A cloud session runs its route's
 * model, and null leaves the session on the model it already has. */
export function modelRefForTarget(
  target: "opencode" | "local",
  route: Pick<RouteEntry, "model" | "harnessProviderID"> | null
): ModelRef | null {
  if (target === "local") return { id: LOCAL_MODEL_ID, providerID: LOCAL_PROVIDER_ID };
  return route?.model ? { id: route.model, providerID: route.harnessProviderID } : null;
}

/** A row of the managed server's model list, narrowed to what a route
 * needs. */
export interface ServeModel {
  modelID: string;
  providerID: string;
  name: string;
  enabled: boolean;
  status: string;
  limit: { context: number; input?: number; output: number };
}

/** The cloud route a dispatch or a new session falls back to when the
 * user has picked none. Its window is unknown until the live list
 * names it. */
export const DEFAULT_CLOUD_ROUTE: RouteEntry = {
  id: "big-pickle",
  alias: "Big Pickle",
  model: "big-pickle",
  kind: "remote",
  dataRetention: "retained",
  harnessProviderID: CLOUD_PROVIDER_ID,
};

/** The local route. Its window here is unknown: llama-server reports
 * the real one at runtime. */
export const LOCAL_ROUTE: RouteEntry = {
  id: LOCAL_INSTANCE_ID,
  alias: "Local LLM",
  model: "",
  kind: "local",
  dataRetention: "local",
  harnessProviderID: LOCAL_PROVIDER_ID,
};

/** A route id is the model id with dots flattened, the shape saved
 * preferences and session bindings already hold. */
function routeIdFor(modelID: string): string {
  return modelID.replace(/\./g, "-");
}

/** Cloud routes from the managed server's model list: OpenCode's own
 * enabled models, the default route first and the rest in OpenCode's
 * order. Empty when the list names none, so the caller keeps what it
 * had. */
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
      // OpenCode budgets against the input limit when a model has one.
      contextWindow: m.limit.input ?? m.limit.context,
    }));
  const defaultIndex = routes.findIndex((r) => r.id === DEFAULT_CLOUD_ROUTE.id);
  if (defaultIndex > 0) routes.unshift(...routes.splice(defaultIndex, 1));
  return routes;
}
