// What the usage bars show: numbers only while there are any, a bar only for a limit that exists, the
// right name for each limit, and a provider's text never as an icon or a link.
import { home, standIn } from "./support/extensionHost.mjs";
import { claudePayload, codexLimit, codexPayload, FIVE_HOURS, holdRequests, SEVEN_DAYS, signIn } from "./support/usage.mjs";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { setProviderActive } from "../out/engine/displayMode.js";
import { CLAUDE_USAGE_BARS, CLAUDE_USAGE_STATUS } from "../out/usage/claude/claudeUsageWidgets.js";
import { codexUsageRows } from "../out/usage/codex/codexUsageRows.js";
import { CODEX_USAGE_BARS } from "../out/usage/codex/codexUsageWidgets.js";
import { resetLine } from "../out/usage/widget/resetLine.js";
import { UsageStatusWidget } from "../out/usage/widget/usageStatusWidget.js";
import { UsageWidget } from "../out/usage/widget/usageWidget.js";

const DAY = 86_400;
const DIM = "#404040";
const BARS = [...CLAUDE_USAGE_BARS, ...CODEX_USAGE_BARS].map((bar) => () => new UsageWidget(bar));
const [claudeShort, claudeWeekly, codexFirst, codexSecond] = BARS;
const claudeStatus = () => new UsageStatusWidget(CLAUDE_USAGE_STATUS);

const ok = (data, ageMs = 0) => ({ status: "ok", data, fetchedAt: Date.now() - ageMs });
const codexBoth = (used = 30) => codexPayload(codexLimit(used, FIVE_HOURS), codexLimit(used, SEVEN_DAYS));
const setting = (key, value) => (standIn.settings.user[`wat321.${key}`] = value);

/** A new widget that saw these states, and its item on the status bar. */
function show(create, ...states) {
  const widget = create();
  const item = standIn.statusBarItems.at(-1);
  for (const state of states) widget.update(state);
  return item;
}

beforeEach((t) => {
  holdRequests(t);
  standIn.settings.user = {};
  setting("displayMode", "Full");
  setProviderActive("claude", true);
  setProviderActive("codex", true);
  signIn();
});

describe("without numbers", () => {
  test("a bar shows -- from its first frame on, empty and dimmed", () => {
    for (const [mode, empty] of [["Full", "⬛".repeat(10)], ["Compact", "⬛".repeat(5)], ["Minimal", ""]]) {
      setting("displayMode", mode);
      for (const create of BARS) {
        const item = show(create);
        assert.equal(item.visible, true);
        assert.match(item.text, mode === "Minimal" ? /\[--\]$/ : new RegExp(` ${empty} --$`), item.text);
        assert.equal(item.color, DIM);
      }
    }
  });

  test("an answer without a limit in it shows -- too", () => {
    for (const data of [codexPayload(null, null), { plan_type: "enterprise", rate_limit: null, credits: null }]) {
      for (const create of [codexFirst, codexSecond]) {
        const item = show(create, ok(data));
        assert.equal(item.visible, true);
        assert.match(item.text, /--$/);
        assert.match(item.tooltip.value, /Usage data unavailable/);
      }
    }
  });

  test("an outage keeps the last ones, dimmed and with their age", () => {
    const item = show(claudeShort, ok(claudePayload(40), 300_000), { status: "offline", message: "ENOTFOUND" });
    assert.match(item.text, /40%$/);
    assert.equal(item.color, DIM);
    assert.match(item.tooltip.value, /Network unavailable.*Last updated 5m ago\./);
  });

  test("signing out drops them, since another account may follow", () => {
    for (const status of ["no-auth", "not-connected"]) {
      const item = show(claudeShort, ok(claudePayload(40)), { status }, { status: "loading" });
      assert.match(item.text, /--$/);
      assert.doesNotMatch(item.tooltip.value, /40%/);
    }
  });
});

describe("a limit the account doesn't have", () => {
  const { five_hour, seven_day } = claudePayload();
  const session = { limits: [{ group: "session" }] };

  test("takes Claude's weekly bar away", () => {
    const sessionOnly = { five_hour, seven_day: null, ...session };
    assert.equal(show(claudeWeekly, ok(sessionOnly)).visible, false);
    assert.equal(show(claudeShort, ok(sessionOnly)).visible, true);
    assert.equal(show(claudeWeekly, ok({ ...sessionOnly, limits: [{ group: "weekly" }] })).visible, true);
    assert.equal(show(claudeWeekly, ok({ five_hour: null, seven_day: null, limits: [] })).visible, true);
  });

  test("takes Claude's 5-hour bar away, through an outage too", () => {
    const weeklyOnly = { five_hour: null, seven_day, limits: [{ group: "weekly" }] };
    const item = show(claudeShort, ok(weeklyOnly));
    assert.equal(item.visible, false);
    assert.equal(show(claudeShort, ok(weeklyOnly), { status: "offline", message: "x" }).visible, false);
    const weekly = show(claudeWeekly, ok(weeklyOnly));
    assert.equal(weekly.visible, true);
    assert.doesNotMatch(weekly.tooltip.value, /5hr/);
  });

  const signInWith = (plan) =>
    writeFileSync(join(home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { subscriptionType: plan } }));

  test("is only one that Claude leaves out, whatever the plan is called", () => {
    for (const plan of ["free", "pro", "ultra", "enterprise"]) {
      signInWith(plan);
      assert.equal(show(claudeShort, ok({ five_hour: null, seven_day, ...session })).visible, true, plan);
      assert.equal(show(claudeShort, ok({ five_hour: null, seven_day: null, limits: [] })).visible, true, plan);
    }
  });

  test("doesn't show either before the first answer, when the plan is one without it", () => {
    signInWith("pro");
    assert.equal(show(claudeShort).visible, true);
    signInWith("ultra");
    assert.equal(show(claudeShort).visible, false);
    assert.equal(show(claudeShort, { status: "offline", message: "x" }).visible, false);
    assert.equal(show(claudeWeekly).visible, true);
    assert.equal(show(claudeShort, ok(claudePayload(40))).visible, true, "until the account is verified it still has one");
  });

  test("takes Codex's second bar away, and it's back with the limit", () => {
    const one = ok(codexPayload(codexLimit(30, SEVEN_DAYS), null));
    assert.equal(show(codexSecond, one).visible, false);
    assert.equal(show(codexFirst, one).visible, true);
    assert.equal(show(codexSecond, one, ok(codexBoth())).visible, true);
  });
});

test("each Codex limit is named by its own length, the short one first, and a lone weekly one stands for both", () => {
  const names = (...limits) => codexUsageRows(codexPayload(...limits)).map((row) => `${row.label}: ${row.title}`);
  const [hours5, hours8, week, days30] = [FIVE_HOURS, 28_800, SEVEN_DAYS, 30 * DAY].map((seconds) => codexLimit(10, seconds));
  const NAMES = { h5: "5h: 5 hour usage limit", h8: "8h: 8 hour usage limit", week: "Weekly: Weekly usage limit", d30: "30d: 30 day usage limit" };
  assert.deepEqual(names(hours5, week), [NAMES.h5, NAMES.week]);
  assert.deepEqual(names(week, hours5), [NAMES.h5, NAMES.week]);
  assert.deepEqual(names(week, null), ["5h/Weekly: 5h / Weekly usage limit"]);
  assert.deepEqual(names(null, week), ["5h/Weekly: 5h / Weekly usage limit"]);
  assert.deepEqual(names(null, days30), [NAMES.d30]);
  assert.deepEqual(names(hours5, hours8), [NAMES.h5, NAMES.h8]);
  assert.deepEqual(names(week, days30), [NAMES.week, NAMES.d30]);
  assert.match(show(codexFirst, ok(codexPayload(week, null))).text, /^\$\(openai\) 5h\/Weekly /);
});

test("the percent counts the way the user picked, on the bar and in its tooltip", () => {
  for (const [style, claude, codex] of [["Auto", "40%", "70%"], ["Show Used", "40%", "30%"], ["Show Remaining", "60%", "70%"]]) {
    setting("usageDisplay", style);
    for (const [create, data, shown] of [[claudeShort, claudePayload(40), claude], [codexFirst, codexBoth(30), codex]]) {
      const item = show(create, ok(data));
      assert.ok(item.text.endsWith(` ${shown}`), `${style}: ${item.text}`);
      assert.ok(item.tooltip.value.includes(`${shown} ${shown === "40%" || shown === "30%" ? "used" : "remaining"}`), style);
    }
  }
});

test("Codex's first percent counts as none, as it does at ChatGPT", () => {
  for (const [used, left] of [[0, "100%"], [1, "100%"], [2, "98%"], [2.9, "98%"], [100, "0%"], [104, "0%"]]) {
    assert.ok(show(codexFirst, ok(codexBoth(used))).text.endsWith(` ${left}`), `${used} used`);
  }
});

test("the tooltip carries the time of the fetch, and the plan's name", () => {
  const item = show(claudeShort, ok(claudePayload(), 300_000));
  assert.ok(item.tooltip.value.includes(`Updated ${new Date(Date.now() - 300_000).toLocaleTimeString()}`));
  const planShown = (plan) => show(codexFirst, ok({ ...codexBoth(), plan_type: plan })).tooltip.value;
  assert.match(planShown("plus"), />Plus</);
  // An object looked up by name would answer this one with its own function.
  assert.match(planShown("constructor"), />constructor</);
});

test("a weekly limit for a single model has a row of its own, while there is one", () => {
  const scoped = (name, percent) => ({
    kind: "weekly_scoped",
    group: "weekly",
    percent,
    resets_at: new Date(Date.now() + 2 * DAY * 1_000 + 60_000).toISOString(),
    scope: { model: { id: null, display_name: name }, surface: null },
  });
  const weekly = { kind: "weekly_all", group: "weekly", percent: 20, scope: null };
  const rows = (...limits) => show(claudeShort, ok({ ...claudePayload(), limits })).tooltip.value;
  for (const mode of ["Full", "Minimal"]) {
    setting("displayMode", mode);
    const shown = rows(weekly, scoped("Fable", 64));
    assert.match(shown, mode === "Full" ? /Weekly limit \(Fable\)<[^]*64% used[^]*\(2d 0hr\)/ : /Weekly limit \\\(Fable\\\)[^]*64% used/);
    assert.doesNotMatch(rows(weekly), /Weekly limit[ \\]*\(/);
    const unreadable = [{ ...scoped("Fable", 64), percent: null }, { group: "weekly", scope: "odd" }];
    assert.doesNotMatch(rows(...unreadable, { ...scoped("Fable", 64), group: "session" }), /Fable|odd/);
  }
});

test("a limit says when it starts over, by the clock on its last day", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 5, 15, 21, 5).getTime() });
  const minutes = (count) => Date.now() + count * 60_000;
  assert.equal(resetLine(minutes(4 * 24 * 60 + 65)), "Resets Fri (4d 1hr)");
  assert.equal(resetLine(minutes(23 * 60 + 59)), "Resets 9:04PM (23hr 59min)");
  assert.equal(resetLine(minutes(180)), "Resets 12:05AM (3hr 0min)");
  assert.equal(resetLine(minutes(5)), "Resets 9:10PM (5min)");
  assert.equal(resetLine(minutes(0)), "Resets now");
  const notStarted = { ...claudePayload(), five_hour: { utilization: 0, resets_at: null } };
  assert.match(show(claudeShort, ok(notStarted)).tooltip.value, /Starts with your next message/);
});

test("a hot bar changes color only with the heatmap on", () => {
  const fills = (item) => new Set(item.tooltip.value.match(/background:#[0-9a-f]{6}/gi));
  for (const [create, data, plain] of [[claudeShort, claudePayload(92), "#3b82f6"], [codexFirst, codexBoth(92), "#22c55e"]]) {
    setting("enableHeatmap", true);
    assert.ok(fills(show(create, ok(data))).has("background:#ef4444"));
    setting("enableHeatmap", false);
    const item = show(create, ok(data));
    assert.doesNotMatch(item.text, /🟥|🟨/u);
    assert.ok([...fills(item)].every((fill) => fill === `background:${plain}`));
  }
});

test("a provider's text can't draw an icon or a link", () => {
  const balance = { has_credits: true, unlimited: false, balance: "$(alert) [l](https://e.example)" };
  for (const mode of ["Full", "Minimal"]) {
    setting("displayMode", mode);
    const { value } = show(codexFirst, ok({ ...codexBoth(), credits: balance })).tooltip;
    assert.ok(value.includes("alert") && !value.includes("$(alert)"), value);
    if (mode === "Minimal") assert.ok(!value.includes("[l](https://"), value);
  }
  const paused = { status: "rate-limited", retryAfterMs: 600_000, rateLimitedAt: Date.now(), serverMessage: "[x](https://e.example) $(alert) *b*", isColdStart: false };
  const label = show(claudeStatus, paused);
  assert.equal(label.text, "Paused");
  assert.ok(label.tooltip.value.includes("\\[x\\]\\(https://e\\.example\\) &#36;\\(alert\\) \\*b\\*"), label.tooltip.value);
});

test("the status label is there only while something is wrong", () => {
  const item = show(claudeStatus, { status: "loading" });
  assert.deepEqual([item.visible, item.text], [true, "Loading"]);
  assert.equal(show(claudeStatus, { status: "loading" }, ok(claudePayload())).visible, false);
});
