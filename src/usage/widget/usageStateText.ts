import type { ServiceState } from "../../engine/serviceTypes";
import { getIncidentStatus, getProviderOwner } from "../service/incidentStatus";
import { escapeMarkdown } from "./tooltipEscape";
import type { UsageBrand } from "./usageBrand";

/** What to say while there are no numbers: a word for the status bar, and a sentence in Markdown for every
 * tooltip. */
export function usageStateText(
  state: Exclude<ServiceState<unknown>, { status: "ok" }>,
  { key, name }: UsageBrand
): { label: string; detail: string } {
  switch (state.status) {
    case "loading":
      return { label: "Loading", detail: `Fetching ${name} usage data.` };
    case "not-connected":
      return {
        label: "Not Connected",
        detail: `${name} is not connected yet. Bars appear automatically once usage data lands.`,
      };
    case "no-auth":
      return {
        label: "Signed Out",
        detail: `${name} is signed out. Will reconnect automatically when credentials return.`,
      };
    case "token-expired":
      return {
        label: "Refreshing",
        detail: `${name} is refreshing credentials. Will reconnect automatically on next activity.`,
      };
    case "offline":
      return { label: "Offline", detail: "Network unavailable. Will reconnect automatically." };
    case "error":
      return { label: "Idle", detail: `${name} usage temporarily unavailable. Will retry automatically.` };
    case "rate-limited": {
      const said = state.serverMessage ? ` API: ${escapeMarkdown(state.serverMessage)}.` : "";
      if (state.isColdStart) {
        return { label: "Idle", detail: `Idle.${said} Usage data becomes available after ${name}'s next activity.` };
      }
      const minutes = Math.ceil((state.rateLimitedAt + state.retryAfterMs - Date.now()) / 60_000);
      const wait = minutes > 0 ? ` in up to ${minutes} minute${minutes === 1 ? "" : "s"}` : "";
      const incident = getIncidentStatus(key);
      const status =
        incident === null || incident.indicator === "none"
          ? ""
          : ` ${getProviderOwner(key)} status: ${escapeMarkdown(incident.description)}.`;
      return {
        label: "Paused",
        detail: `Temporarily throttled by ${name} (their side, not yours). Reconnecting${wait}.${said}${status}`,
      };
    }
  }
}
