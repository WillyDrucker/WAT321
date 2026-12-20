import type { ProviderKey } from "../../engine/contracts";
import type { ServiceState as GenericServiceState } from "../../engine/serviceTypes";
import { getIncidentStatus, getProviderOwner } from "../incidentStatus";
import { escapeMarkdown } from "./tooltipEscape";

/**
 * Maps every non-ok service state to a one-word status label and a
 * tooltip sentence in Markdown. The usage bars and the status label both
 * read it, so the two never disagree. Pure: refreshing the incident
 * status is the bar widget's job. Provider text goes in as literal text.
 */

interface NonOkClassification {
  label: string;
  detail: string;
}

export function classifyUsageNonOk<TData>(
  state: Exclude<GenericServiceState<TData>, { status: "ok" }>,
  providerName: string,
  providerKey: ProviderKey
): NonOkClassification {
  switch (state.status) {
    case "loading":
      return {
        label: "Loading",
        detail: `Fetching ${providerName} usage data.`,
      };
    case "not-connected":
      return {
        label: "Not Connected",
        detail: `${providerName} is not connected yet. Bars appear automatically once usage data lands.`,
      };
    case "no-auth":
      return {
        label: "Signed Out",
        detail: `${providerName} is signed out. Will reconnect automatically when credentials return.`,
      };
    case "token-expired":
      return {
        label: "Refreshing",
        detail: `${providerName} is refreshing credentials. Will reconnect automatically on next activity.`,
      };
    case "rate-limited": {
      const server = state.serverMessage ? ` API: ${escapeMarkdown(state.serverMessage)}.` : "";
      if (state.isColdStart === true) {
        return {
          label: "Idle",
          detail: `Idle.${server} Usage data becomes available after ${providerName}'s next activity.`,
        };
      }
      const elapsed = Date.now() - state.rateLimitedAt;
      const remainingMin = Math.max(0, Math.ceil((state.retryAfterMs - elapsed) / 60_000));
      const countdown =
        remainingMin > 0
          ? ` Reconnecting in up to ${remainingMin} minute${remainingMin !== 1 ? "s" : ""}.`
          : " Reconnecting.";
      // The provider's status page, while it reports a live incident.
      const status = getIncidentStatus(providerKey);
      const incident =
        status && status.indicator !== "none"
          ? ` ${getProviderOwner(providerKey)} status: ${escapeMarkdown(status.description)}.`
          : "";
      return {
        label: "Paused",
        detail: `Temporarily throttled by ${providerName} (their side, not yours).${countdown}${server}${incident}`,
      };
    }
    case "offline":
      return {
        label: "Offline",
        detail: "Network unavailable. Will reconnect automatically.",
      };
    case "error":
      return {
        label: "Idle",
        detail: `${providerName} usage temporarily unavailable. Will retry automatically.`,
      };
  }
}
