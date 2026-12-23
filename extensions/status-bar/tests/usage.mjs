import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import extension, { sessionStats } from "../index.ts";
import { HCOM_VISIBILITY_STATUS } from "../../hcom-turns/index.ts";

const settings = JSON.parse(readFileSync(new URL("../../../settings.json", import.meta.url), "utf8"));

function harness(provider, branch = []) {
  const handlers = new Map();
  let footer;
  const statuses = new Map();
  const model = { provider, id: settings.defaultModel, contextWindow: 500000 };
  const ctx = {
    hasUI: true,
    model,
    ui: {
      setFooter(factory) {
        footer = factory(
          { requestRender() {} },
          { fg: (_, text) => text },
          { onBranchChange: () => () => {}, getExtensionStatuses: () => statuses },
        );
      },
    },
    sessionManager: {
      getEntries: () => branch,
      getLeafId: () => "leaf",
      getHeader: () => ({}),
      getBranch: () => branch,
      getCwd: () => "/etc/nixos",
      getSessionName: () => "Usage test",
    },
    getContextUsage: () => ({ tokens: 1000, contextWindow: model.contextWindow }),
  };
  extension({
    on(name, handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    getSettings: () => ({ defaultThinkingLevel: settings.defaultThinkingLevel }),
    getThinkingLevel: () => settings.defaultThinkingLevel,
  });
  const emit = (name, event = {}) => {
    for (const handler of handlers.get(name) ?? []) handler(event, ctx);
  };
  emit("session_start");
  return { ctx, emit, statuses, render: (width = 150) => footer.render(width).join("\n") };
}

test("Hcom visibility notices reuse the first status-bar row", () => {
  const h = harness(settings.defaultProvider);
  const initial = h.render();
  assert.equal(initial.split("\n").length, 2);
  h.statuses.set(HCOM_VISIBILITY_STATUS, "Hcom: Show none");
  const withNotice = h.render();
  assert.equal(withNotice.split("\n").length, 2);
  assert.match(withNotice.split("\n")[0], /Hcom: Show none/);
  assert.match(h.render(18).split("\n")[0], /Hcom: Show none/);
  h.statuses.set("other", "Other status");
  assert.equal(h.render().split("\n").length, 3);
  assert.equal(h.render().split("\n")[2], "Other status");
  h.statuses.delete(HCOM_VISIBILITY_STATUS);
  assert.doesNotMatch(h.render(), /Hcom: Show none/);
  assert.equal(h.render().split("\n").length, 3);
  h.statuses.delete("other");
  assert.equal(h.render(), initial);
});

function reportLimits(h) {
  h.emit("provider_stream_event", {
    provider: "openai-codex",
    data: {
      type: "codex.rate_limits",
      rate_limits: {
        primary: { used_percent: 42, window_minutes: 300 },
        secondary: { used_percent: 17, window_minutes: 10080 },
      },
    },
  });
}

test("the personal default provider shows subscription usage from Codex", () => {
  const h = harness(settings.defaultProvider);
  reportLimits(h);
  assert.match(h.render(), /42%\/17%/, "The personal default must support numeric Codex plan usage");
});

test("the explicit Codex provider keeps both subscription windows", () => {
  const h = harness("openai-codex");
  reportLimits(h);
  assert.match(h.render(), /42%\/17%/);
});

test("Codex limits stay hidden for other providers and reset with the session", () => {
  const h = harness("openai-codex");
  reportLimits(h);
  h.ctx.model.provider = "openai";
  assert.doesNotMatch(h.render(), /42%\/17%/);
  h.ctx.model.provider = "openai-codex";
  h.emit("session_start", { reason: "reload" });
  assert.doesNotMatch(h.render(), /42%\/17%/);
});

function claudeReply(used, overage = false) {
  return {
    type: "message",
    message: {
      role: "assistant", provider: "claude-code", usage: { cost: { total: 0.25 } },
      diagnostics: used ? [{
        type: "claude-code.rate-limit",
        details: {
          isUsingOverage: overage,
          unifiedWindows: { seven_day: { utilization: used[1] }, five_hour: { utilization: used[0] } },
        },
      }] : [],
    },
  };
}

test("Claude restores both windows, updates on replies and keeps Codex usage separate", () => {
  const branch = [claudeReply([0.3, 0.33])];
  const h = harness("claude-code", branch);
  assert.match(h.render(), /30%\/33%/);
  branch.push(claudeReply([0.45, 0.36], true), claudeReply());
  assert.match(h.render(), /45%\/36%/);
  assert.match(h.render(), /\$0\.50\+\$0\.25/);
  reportLimits(h);
  assert.doesNotMatch(h.render(), /42%\/17%/);
  h.ctx.model.provider = "openai-codex";
  assert.match(h.render(), /42%\/17%/);
  assert.doesNotMatch(h.render(), /45%\/36%/);
  h.ctx.model.provider = "claude-code";
  assert.match(h.render(), /45%\/36%/);
  branch.length = 0;
  assert.doesNotMatch(h.render(), /45%\/36%/);
});


test("bigboss Hcom messages count as user turns", () => {
  const entries = [
    "typed prompt",
    "<hcom>[inform #41] peer -> lead: update</hcom>",
    "<hcom>[new message #42] bigboss -> lead: instruction</hcom>",
    "<hcom>[2 new messages] | [inform #43] peer -> lead: update | [request #44] bigboss -> lead: instruction</hcom>",
  ].map(text => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } }));
  assert.equal(sessionStats(entries).typed, 3);
});

test("the bar shows the speed of the last complete reply", () => {
  const reply = (output, durationMs, stopReason) => ({
    type: "message",
    message: { role: "assistant", usage: { output }, durationMs, stopReason },
  });
  const branch = [];
  const h = harness("claude-code", branch);
  assert.doesNotMatch(h.render(), /tok\/s/);
  branch.push(reply(500, 10_000, "toolUse"));
  assert.match(h.render().split("\n")[0], /50 tok\/s · work 10s · tools 0s$/);
  branch.push(reply(1, 10_000, "aborted"), reply(0, 10_000, "error"));
  assert.match(h.render(), /50 tok\/s/);
  branch.push(reply(820, 10_000, "stop"));
  assert.match(h.render(), /82 tok\/s/);
});

test("the bar counts compactions, also those copied into a fork", () => {
  const branch = [];
  const h = harness("claude-code", branch);
  assert.doesNotMatch(h.render(), /⟳/);
  branch.push({ type: "compaction" }, { type: "compaction" });
  assert.match(h.render().split("\n")[1], /%\/500k 2⟳/);
  assert.equal(sessionStats(branch, branch.length).compactions, 2);
});
