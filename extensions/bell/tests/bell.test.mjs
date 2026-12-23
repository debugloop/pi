import assert from "node:assert/strict";
import test from "node:test";
import bell from "../index.ts";
import { COLLAPSED_TURN_QUERY } from "../../hcom-turns/index.ts";

function harness(t) {
  const handlers = new Map();
  let definition,
    collapsed = false;
  const ctx = { hasUI: true, sessionManager: { getEntries: () => [] } };
  bell({
    on: (event, handler) => handlers.set(event, handler),
    registerTool: (value) => {
      definition = value;
    },
    appendEntry() {},
    events: {
      emit(name, reply) {
        assert.equal(name, COLLAPSED_TURN_QUERY);
        reply(collapsed);
      },
    },
  });
  const previous = process.env.PI_BELL;
  delete process.env.PI_BELL;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_BELL;
    else process.env.PI_BELL = previous;
  });
  t.mock.method(process.stdout, "write", () => true);
  handlers.get("session_start")({}, ctx);
  return {
    start(hidden) {
      collapsed = hidden;
      handlers.get("before_agent_start")({}, ctx);
    },
    settle() {
      handlers.get("agent_settled")({}, ctx);
    },
    async action(action) {
      await definition.execute("bell", { action }, undefined, undefined, ctx);
    },
    rings() {
      return process.stdout.write.mock.callCount();
    },
  };
}

test("automatic bell follows actual transcript visibility", (t) => {
  const bell = harness(t);
  bell.start(true);
  bell.settle();
  assert.equal(bell.rings(), 0);
  bell.start(false);
  bell.settle();
  assert.equal(bell.rings(), 1);
});

test("explicit ring and quiet show override the automatic bell for that turn", async (t) => {
  const bell = harness(t);
  bell.start(true);
  await bell.action("ring");
  assert.equal(bell.rings(), 1);
  bell.settle();
  assert.equal(bell.rings(), 1);
  bell.start(false);
  await bell.action("show");
  bell.settle();
  assert.equal(bell.rings(), 1);
  bell.start(false);
  bell.settle();
  assert.equal(bell.rings(), 2);
  await bell.action("auto_off");
  bell.start(true);
  await bell.action("ring");
  bell.settle();
  assert.equal(bell.rings(), 3, "manual urgency overrides auto_off");
});
