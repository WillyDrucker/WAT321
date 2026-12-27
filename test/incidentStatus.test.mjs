// The provider's own status page: asked at most every five minutes, silent when it can't be read, and
// never quoted once its last answer is too old to go by.
import { standIn } from "./support/extensionHost.mjs";
import { holdRequests, settle } from "./support/usage.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { getIncidentStatus, refreshIncidentStatus } from "../out/usage/service/incidentStatus.js";
import { CLAUDE_USAGE_STATUS } from "../out/usage/claude/claudeUsageWidgets.js";
import { UsageStatusWidget } from "../out/usage/widget/usageStatusWidget.js";

const FIVE_MINUTES = 300_000;
const outage = { status: { indicator: "major", description: "Major [outage](https://example.invalid)" } };

test("an incident is shown as long as the page can vouch for it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 5, 15, 16, 20) });
  const requests = holdRequests(t);
  const answer = async (how, value) => {
    assert.equal(requests.length, 1);
    requests.shift()[how](value);
    await settle();
  };
  const shown = () => getIncidentStatus("claude");

  refreshIncidentStatus("claude");
  refreshIncidentStatus("claude");
  await answer("reject", new Error("unreachable"));
  refreshIncidentStatus("claude");
  assert.equal(requests.length, 0, "a failed read counts too");

  t.mock.timers.tick(FIVE_MINUTES);
  refreshIncidentStatus("claude");
  await answer("resolve", outage);
  assert.equal(shown().indicator, "major");

  t.mock.timers.tick(FIVE_MINUTES);
  refreshIncidentStatus("claude");
  await answer("reject", new Error("unreachable"));
  assert.equal(shown().indicator, "major", "one failed read doesn't end it");

  new UsageStatusWidget(CLAUDE_USAGE_STATUS).update({ status: "rate-limited", retryAfterMs: 600_000, rateLimitedAt: Date.now(), isColdStart: false });
  assert.ok(standIn.statusBarItems.at(-1).tooltip.value.includes("Major \\[outage\\]\\(https://example\\.invalid\\)"));

  t.mock.timers.tick(2 * FIVE_MINUTES + 1);
  assert.equal(shown(), null, "too old");

  refreshIncidentStatus("claude");
  await answer("resolve", { status: { indicator: "on fire", description: "?" } });
  assert.equal(shown(), null, "an answer in another form");
});
