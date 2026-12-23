import assert from "node:assert/strict";
import test from "node:test";
import {
  AssistantMessageComponent,
  initTheme,
  UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import {
  backgroundAnsi,
  Container,
  mixColors,
  rgbColor,
  ScrollView,
  Spacer,
  stripTerminalSequences,
  TuiAltScreen,
  VStack,
  visibleWidth,
} from "@earendil-works/pi-tui";
import install, {
  COLLAPSED_TURN_QUERY,
  HCOM_VISIBILITY_STATUS,
  foldUpdates,
  peerUpdate,
} from "../index.ts";
import { hcomMessage, isBigbossPrompt } from "../envelope.ts";

initTheme("dark");
const KANAGAWA_COLORS = {
  background: { r: 31, g: 31, b: 40 },
  palette: [
    { r: 22, g: 22, b: 29 },
    ...Array(4).fill({ r: 0, g: 0, b: 0 }),
    { r: 149, g: 127, b: 184 },
  ],
};
const THEME = globalThis[Symbol.for("@earendil-works/pi-coding-agent:theme")];
const update = (name = "nara", intent = "inform") =>
  `<hcom>[${intent} #42] ${name} -> lead: update</hcom>`;
const answer = (text, stopReason = "stop") =>
  new AssistantMessageComponent({
    role: "assistant",
    content: [{ type: "text", text }],
    stopReason,
  });
const output = (chat) => chat.render(80).map(stripTerminalSequences).join("\n");

test("match structured peer updates, preserve user and clarification messages", () => {
  assert.deepEqual(peerUpdate(update()), { senders: ["nara"], count: 1 });
  assert.deepEqual(
    peerUpdate(
      "<hcom>[2 new messages] | [inform #41] nara -> lead: one | [ack #42] bob -> lead: two</hcom>",
    ),
    { senders: ["nara", "bob"], count: 2 },
  );
  assert.equal(peerUpdate(update("bigboss")), undefined);
  assert.equal(peerUpdate(update("nara", "request")), undefined);
  assert.equal(
    peerUpdate(
      "<hcom>[2 new messages] | [inform #41] nara -> lead: one | [request #42] bob -> lead: two</hcom>",
    ),
    undefined,
  );
  assert.equal(peerUpdate("a human prompt"), undefined);
});

test("three visibility modes include requests, untyped instructions and mixed Hcom turns", () => {
  const chat = new Container();
  const folds = foldUpdates(chat, () => {}, THEME);
  const routine = update("nara");
  const request = update("bob", "request");
  const untyped =
    "<hcom>[new message #43] bigboss -> lead: user instruction</hcom>";
  assert.equal(hcomMessage(routine).request, false);
  assert.equal(hcomMessage(request).request, true);
  assert.equal(hcomMessage(untyped).request, true);
  chat.children = [
    new UserMessageComponent(routine),
    answer("routine answer"),
    new UserMessageComponent(request),
    answer("request answer"),
    new UserMessageComponent(untyped),
    answer("user instruction answer"),
    new UserMessageComponent("ordinary prompt"),
    answer("ordinary answer"),
  ];
  assert.doesNotMatch(output(chat), /routine answer/);
  assert.match(output(chat), /request answer/);
  assert.match(output(chat), /user instruction answer/);
  assert.equal(folds.toggle(), "none");
  assert.doesNotMatch(
    output(chat),
    /routine answer|request answer|user instruction answer/,
  );
  assert.match(output(chat), /ordinary answer/);
  for (const prompt of [routine, request, untyped])
    assert.equal(folds.isCompletedCollapsed(prompt), true);
  assert.equal(folds.toggle(), "all");
  assert.match(output(chat), /routine answer/);
  assert.match(output(chat), /request answer/);
  assert.match(output(chat), /user instruction answer/);
  assert.equal(folds.toggle(), "requests");
  chat.children = [
    new UserMessageComponent(routine),
    answer("working", "toolUse"),
    new UserMessageComponent(request),
    answer("mixed answer"),
  ];
  assert.match(output(chat), /mixed answer/);
  assert.equal(folds.toggle(), "none");
  assert.doesNotMatch(output(chat), /mixed answer/);
  assert.equal(folds.isCompletedCollapsed(routine), true);
  assert.equal(folds.isCompletedCollapsed(request), true);
  folds.dispose();
});

test("collapse complete updates and expand individual rows via click; preserve host chat", () => {
  const chat = new Container();
  const prompt = new UserMessageComponent(update());
  const reply = answer("routine response");
  const normal = new UserMessageComponent("human question");
  const normalReply = answer("human answer");
  chat.children = [prompt, new Spacer(2), reply, normal, normalReply];
  const original = chat.children;
  const folds = foldUpdates(chat, () => {}, THEME);
  assert.match(output(chat), /▸ Hcom · nara/);
  assert.doesNotMatch(output(chat), /routine response/);
  assert.match(output(chat), /human answer/);
  assert.equal(chat.children, original);
  const click = {
    type: "click",
    button: "left",
    x: 0,
    y: 0,
    screenX: 0,
    screenY: 0,
    width: 80,
    height: 20,
    shift: false,
    alt: false,
    ctrl: false,
  };
  assert.ok(chat.handleMouse(click)?.handled);
  assert.match(output(chat), /▾ Hcom · nara/);
  assert.match(output(chat), /routine response/);
  assert.ok(chat.handleMouse(click)?.handled);
  assert.doesNotMatch(output(chat), /routine response/);
  assert.equal(folds.toggle(), "none");
  assert.doesNotMatch(output(chat), /routine response/);
  assert.equal(folds.toggle(), "all");
  assert.match(output(chat), /routine response/);
  assert.equal(folds.toggle(), "requests");
  assert.doesNotMatch(output(chat), /routine response/);
  folds.dispose();
  assert.match(output(chat), /routine response/);
});

test("leave historical incomplete, interrupted and human-steered turns visible", () => {
  const chat = new Container();
  foldUpdates(chat, () => {}, THEME);
  const streaming = answer("streaming response");
  streaming.updateContent(
    {
      role: "assistant",
      content: [{ type: "text", text: "streaming response" }],
      stopReason: "stop",
    },
    true,
  );
  chat.children = [new UserMessageComponent(update()), streaming];
  assert.match(output(chat), /streaming response/);
  streaming.updateContent(
    {
      role: "assistant",
      content: [{ type: "text", text: "streaming response" }],
      stopReason: "stop",
    },
    false,
  );
  assert.doesNotMatch(output(chat), /streaming response/);
  chat.children = [
    new UserMessageComponent("human question"),
    answer("using tools", "toolUse"),
    new UserMessageComponent(update()),
    answer("answer for human"),
  ];
  assert.match(output(chat), /answer for human/);
  assert.doesNotMatch(output(chat), /▸ Hcom/);
  chat.children = [
    new UserMessageComponent(update()),
    new UserMessageComponent("human steering"),
    answer("answer for human"),
  ];
  assert.match(output(chat), /answer for human/);
  assert.doesNotMatch(output(chat), /▸ Hcom/);
  chat.children = [
    new UserMessageComponent(update()),
    answer("using tools", "toolUse"),
    new UserMessageComponent(update("bob")),
    answer("both updates"),
  ];
  assert.match(output(chat), /▸ Hcom · nara, bob · 2 messages/);
  assert.doesNotMatch(output(chat), /both updates/);
  const question = new AssistantMessageComponent({
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "question",
        name: "questionnaire",
        arguments: {},
      },
    ],
    stopReason: "toolUse",
  });
  chat.children = [
    new UserMessageComponent(update()),
    question,
    answer("question answered"),
  ];
  assert.match(output(chat), /question answered/);
  assert.doesNotMatch(output(chat), /▸ Hcom/);
  chat.children = [
    new UserMessageComponent(update()),
    answer("interrupted", "aborted"),
  ];
  assert.doesNotMatch(output(chat), /▸ Hcom/);
});

test("mount in a nested viewport and keep original transcript available", async () => {
  const handlers = {},
    events = {};
  install({
    events: {
      on: (name, handler) => {
        events[name] = handler;
      },
    },
    on: (name, handler) => {
      handlers[name] = handler;
    },
  });
  const chat = new Container();
  chat.children = [
    new UserMessageComponent(update()),
    answer("routine response"),
  ];
  const document = new Container();
  document.addChild(chat);
  const viewport = new ScrollView(document, { primary: true, follow: "end" });
  const tui = new TuiAltScreen({
    columns: 60,
    rows: 10,
    write() {},
    hideCursor() {},
    showCursor() {},
  });
  tui.setLayoutRoot(
    new VStack([
      {
        component: new VStack([{ component: viewport, basis: 0, grow: 1 }]),
        basis: 0,
        grow: 1,
      },
    ]),
  );
  tui.requestRender = () => {
    tui.contentChanged = true;
  };
  tui.requestViewRender = () => {};
  tui.queryTerminalColors = async () => KANAGAWA_COLORS;
  tui.stopped = false;
  tui.altScreenActive = true;
  let widget, input;
  const statuses = new Map();
  const ctx = {
    hasUI: true,
    ui: {
      setWidget: (_, factory) => {
        widget = factory(tui, THEME);
      },
      setStatus(key, text) {
        if (text === undefined) statuses.delete(key);
        else statuses.set(key, text);
      },
      onTerminalInput(handler) {
        input = handler;
        return () => {
          input = undefined;
        };
      },
    },
  };
  handlers.session_start({}, ctx);
  await Promise.resolve();
  assert.match(output(chat), /▸ Hcom/);
  tui.doRender();
  assert.match(
    tui.getScreenLines().map(stripTerminalSequences).join("\n"),
    /▸ Hcom/,
  );
  assert.equal(input("\b"), undefined, "legacy Backspace remains available");
  assert.equal(input("\x7f"), undefined, "Backspace remains available");
  assert.doesNotMatch(output(chat), /routine response/);
  assert.deepEqual(input("\x1b[104;5u"), { consume: true });
  assert.doesNotMatch(output(chat), /routine response/);
  assert.equal(statuses.get(HCOM_VISIBILITY_STATUS), "Hcom: Show none");
  assert.deepEqual(input("\x1b[104;5u"), { consume: true });
  assert.match(output(chat), /routine response/);
  assert.equal(statuses.get(HCOM_VISIBILITY_STATUS), "Hcom: Show all");
  const darkened = backgroundAnsi(rgbColor(40, 37, 51), THEME.getColorMode());
  assert.ok(
    chat
      .render(80)
      .find((row) => row.includes("routine response"))
      .includes(darkened),
  );
  input("\x1b[104;5:2u");
  input("\x1b[104;5:3u");
  assert.match(
    output(chat),
    /routine response/,
    "repeat and release do not toggle",
  );
  assert.deepEqual(input("\x1b[104;5u"), { consume: true });
  assert.doesNotMatch(output(chat), /routine response/);
  assert.equal(statuses.get(HCOM_VISIBILITY_STATUS), "Hcom: Show request only");

  const event = {
    messageType: "user",
    prompt: update(),
    systemPromptOptions: { promptGuidelines: [] },
  };
  handlers.before_agent_start(event, ctx);
  let collapsed;
  events[COLLAPSED_TURN_QUERY]((value) => {
    collapsed = value;
  });
  assert.equal(collapsed, true);
  input("\x1b[104;5u");
  events[COLLAPSED_TURN_QUERY]((value) => {
    collapsed = value;
  });
  assert.equal(collapsed, true);
  input("\x1b[104;5u");
  events[COLLAPSED_TURN_QUERY]((value) => {
    collapsed = value;
  });
  assert.equal(collapsed, false);
  assert.match(
    event.systemPromptOptions.promptGuidelines[0],
    /avoid repeating/,
  );
  handlers.before_agent_start(
    { messageType: "user", prompt: "ordinary prompt" },
    ctx,
  );
  events[COLLAPSED_TURN_QUERY]((value) => {
    collapsed = value;
  });
  assert.equal(
    collapsed,
    false,
    "a later user turn never inherits the hidden state",
  );
  // The actual lifecycle hooks fold newly arriving work before the assistant responds.
  const completed = chat.children;
  input("\x1b[104;5u");
  chat.children = [new UserMessageComponent(update("bob"))];
  handlers.before_agent_start(
    { messageType: "user", prompt: update("bob") },
    ctx,
  );
  assert.match(output(chat), /▸ Hcom … · bob/);
  handlers.agent_settled({}, ctx);
  assert.doesNotMatch(output(chat), /▸ Hcom/);
  chat.children = completed;
  assert.deepEqual(
    widget.render(80),
    [],
    "mode notices never add a widget row",
  );
  widget.dispose();
  assert.equal(statuses.has(HCOM_VISIBILITY_STATUS), false);
  assert.equal(input, undefined);
  assert.match(output(chat), /routine response/);
});

test("tint Hcom prompts and their turns, preserving human prompts and nested tool colors", () => {
  const chat = new Container();
  const folds = foldUpdates(chat, () => {}, THEME);
  const request = new UserMessageComponent(update("nara", "request"));
  const normal = new UserMessageComponent("human question");
  const extraDarkBg = backgroundAnsi(
    rgbColor(22, 22, 29),
    THEME.getColorMode(),
  );
  const userBg = THEME.getBgAnsi("userMessageBg");
  const bodyBg = backgroundAnsi(rgbColor(40, 37, 51), THEME.getColorMode());
  const promptBg = backgroundAnsi(rgbColor(51, 46, 64), THEME.getColorMode());
  folds.setBackground(KANAGAWA_COLORS);
  const toolBg = THEME.getBgAnsi("toolErrorBg");
  const tool = { render: () => [`${toolBg}error\x1b[49m`], invalidate() {} };
  chat.children = [
    request,
    answer("checking", "toolUse"),
    tool,
    answer("peer response"),
    normal,
    answer("human answer"),
  ];
  let rows = chat.render(80);
  const line = (text) =>
    rows.find((row) => stripTerminalSequences(row).includes(text));
  assert.ok(line("nara -> lead").includes(promptBg));
  assert.ok(!line("nara -> lead").includes(bodyBg));
  assert.ok(!line("nara -> lead").includes(extraDarkBg));
  assert.ok(!line("nara -> lead").includes(userBg));
  assert.ok(line("peer response").includes(bodyBg));
  assert.ok(line("checking").includes(bodyBg));
  assert.ok(line("error").includes(toolBg));
  assert.ok(line("error").includes(bodyBg));
  assert.equal(visibleWidth(line("peer response")), 80);
  assert.ok(line("human question").includes(userBg));
  assert.ok(!line("human question").includes(bodyBg));
  assert.ok(!line("human answer").includes(bodyBg));
  chat.children = [
    normal,
    answer("using tools", "toolUse"),
    request,
    answer("human answer"),
  ];
  rows = chat.render(80);
  assert.ok(line("nara -> lead").includes(promptBg));
  assert.ok(
    !line("human answer").includes(bodyBg),
    "Hcom steering keeps the human turn's background",
  );
  chat.children = [request, answer("peer response")];
  folds.setBackground({
    background: { r: 31, g: 31, b: 40 },
    palette: [{ r: 50, g: 50, b: 50 }],
  });
  rows = chat.render(80);
  const fallbackBg = backgroundAnsi(
    mixColors(
      rgbColor(31 * 0.82, 31 * 0.82, 40 * 0.82),
      THEME.colors.customMessageBg,
      0.5,
      "srgb",
    ),
    THEME.getColorMode(),
  );
  const fallbackPrompt = backgroundAnsi(
    mixColors(
      mixColors(
        rgbColor(31 * 0.82, 31 * 0.82, 40 * 0.82),
        THEME.colors.customMessageBg,
        0.5,
        "srgb",
      ),
      THEME.colors.userMessageBg,
      0.1,
      "srgb",
    ),
    THEME.getColorMode(),
  );
  assert.ok(line("nara -> lead").includes(fallbackPrompt));
  assert.ok(line("peer response").includes(fallbackBg));
  folds.setBackground({ background: { r: 240, g: 240, b: 240 } });
  rows = chat.render(80);
  const lightFallback = backgroundAnsi(
    mixColors(
      rgbColor(240 * 0.82, 240 * 0.82, 240 * 0.82),
      THEME.colors.customMessageBg,
      0.5,
      "srgb",
    ),
    THEME.getColorMode(),
  );
  const lightPrompt = backgroundAnsi(
    mixColors(
      mixColors(
        rgbColor(240 * 0.82, 240 * 0.82, 240 * 0.82),
        THEME.colors.customMessageBg,
        0.5,
        "srgb",
      ),
      THEME.colors.userMessageBg,
      0.1,
      "srgb",
    ),
    THEME.getColorMode(),
  );
  assert.ok(line("nara -> lead").includes(lightPrompt));
  assert.ok(line("peer response").includes(lightFallback));
  assert.ok(!line("nara -> lead").includes(userBg));
  folds.dispose();
});

test("explicit bell actions reveal the whole Hcom turn, even after rebuilding the transcript", () => {
  const chat = new Container();
  const folds = foldUpdates(chat, () => {}, THEME);
  for (const action of ["show", "ring", "auto_on"]) {
    const request = new UserMessageComponent(update());
    const call = new AssistantMessageComponent({
      role: "assistant",
      content: [
        { type: "toolCall", id: "bell", name: "bell", arguments: { action } },
      ],
      stopReason: "toolUse",
    });
    chat.children = [request, call, answer("important update")];
    assert.equal(folds.isCompletedCollapsed(update()), action === "auto_on");
    assert.equal(
      output(chat).includes("important update"),
      action !== "auto_on",
    );
  }
  folds.dispose();
});

test("adjacent collapsed Hcom turns share one row and expand together", () => {
  const chat = new Container();
  const folds = foldUpdates(chat, () => {}, THEME);
  folds.setBackground(KANAGAWA_COLORS);
  const bodyBg = backgroundAnsi(rgbColor(40, 37, 51), THEME.getColorMode());
  const extraDarkBg = backgroundAnsi(
    rgbColor(22, 22, 29),
    THEME.getColorMode(),
  );
  const first = new UserMessageComponent(update("nara"));
  const second = new UserMessageComponent(update("bob"));
  const third = new UserMessageComponent(update("nara").replace("#42", "#43"));
  const human = new UserMessageComponent("user question");
  chat.children = [
    first,
    answer("first"),
    new Spacer(1),
    second,
    answer("second"),
  ];
  assert.match(output(chat), /▸ Hcom · nara, bob · 2 messages/);
  chat.children.push(
    new Spacer(1),
    third,
    answer("third"),
    new Spacer(1),
    human,
    answer("human answer"),
  );
  const original = chat.children;
  let rows = chat.render(80);
  const headers = () =>
    rows.filter((row) => stripTerminalSequences(row).includes("Hcom ·"));
  assert.equal(headers().length, 1);
  assert.match(
    stripTerminalSequences(headers()[0]),
    /▸ Hcom · nara, bob · 3 messages/,
  );
  assert.ok(headers()[0].includes(bodyBg));
  assert.ok(
    !rows.some((row) => row.includes(extraDarkBg)),
    "collapsed group uses a single background",
  );
  for (const prompt of [
    update("nara"),
    update("bob"),
    update("nara").replace("#42", "#43"),
  ])
    assert.equal(folds.isCompletedCollapsed(prompt), true);
  const click = {
    type: "click",
    button: "left",
    x: 0,
    y: 0,
    screenX: 0,
    screenY: 0,
    width: 80,
    height: 20,
    shift: false,
    alt: false,
    ctrl: false,
  };
  assert.ok(chat.handleMouse(click)?.handled);
  rows = chat.render(80);
  assert.equal(headers().length, 1);
  assert.match(
    stripTerminalSequences(headers()[0]),
    /▾ Hcom · nara, bob · 3 messages/,
  );
  const line = (text) =>
    rows.findIndex((row) => stripTerminalSequences(row).includes(text));
  assert.ok(line("second") > line("first"));
  assert.ok(line("third") > line("second"));
  assert.ok(
    rows.some(
      (row) => row.includes(bodyBg) && !stripTerminalSequences(row).trim(),
    ),
  );
  assert.ok(
    !rows[line("user question") - 2].includes(bodyBg),
    "separator before human prompt remains normal",
  );
  assert.equal(folds.isCompletedCollapsed(update("bob")), false);
  assert.ok(chat.handleMouse(click)?.handled);
  rows = chat.render(80);
  assert.equal(headers().length, 1);
  assert.ok(!rows.some((row) => row.includes(extraDarkBg)));
  assert.equal(chat.children, original);
  folds.dispose();
});

test("a visible request or human turn separates collapsed update groups", () => {
  const chat = new Container();
  const folds = foldUpdates(chat, () => {}, THEME);
  folds.setBackground(KANAGAWA_COLORS);
  chat.children = [
    new UserMessageComponent(update()),
    answer("first update"),
    new Spacer(1),
    new UserMessageComponent(update("bob", "request")),
    answer("clarification response"),
    new Spacer(1),
    new UserMessageComponent(update("bob")),
    answer("second update"),
    new Spacer(1),
    new UserMessageComponent("human question"),
    answer("human response"),
    new Spacer(1),
    new UserMessageComponent(update("nara")),
    answer("third update"),
  ];
  const text = output(chat);
  assert.equal(text.match(/▸ Hcom ·/g).length, 3);
  assert.match(text, /clarification response/);
  assert.match(text, /human response/);
  assert.doesNotMatch(text, /first update|second update|third update/);
  folds.dispose();
});

test("bigboss prompts and mixed deliveries are visible in request-only mode and can be collapsed", () => {
  const chat = new Container();
  const folds = foldUpdates(chat, () => {}, THEME);
  folds.setBackground(KANAGAWA_COLORS);
  const userBg = THEME.getBgAnsi("userMessageBg");
  const extraDarkBg = backgroundAnsi(
    rgbColor(22, 22, 29),
    THEME.getColorMode(),
  );
  const bodyBg = backgroundAnsi(rgbColor(40, 37, 51), THEME.getColorMode());
  for (const prompt of [
    update("bigboss"),
    update("bigboss", "request"),
    "<hcom>[new message #42] bigboss -> lead: user instruction</hcom>",
    "<hcom>[thread:task #43] bigboss -> lead: user instruction</hcom>",
    "<hcom>[2 new messages] | [inform #41] nara -> lead: update | [new message #42] bigboss -> lead: user instruction</hcom>",
  ]) {
    assert.equal(isBigbossPrompt(prompt), true);
    assert.equal(peerUpdate(prompt), undefined);
    chat.children = [
      new UserMessageComponent(prompt),
      answer("answer for Daniel"),
    ];
    const rows = chat.render(80);
    assert.ok(rows.every((row) => !row.includes(extraDarkBg)));
    assert.ok(rows.some((row) => row.includes(bodyBg)));
    assert.ok(rows.every((row) => !row.includes(userBg)));
    assert.match(output(chat), /answer for Daniel/);
    assert.equal(folds.isCompletedCollapsed(prompt), false);
    assert.equal(folds.toggle(), "none");
    assert.doesNotMatch(output(chat), /answer for Daniel/);
    assert.equal(folds.isCompletedCollapsed(prompt), true);
    assert.equal(folds.toggle(), "all");
    assert.match(output(chat), /answer for Daniel/);
    assert.equal(folds.toggle(), "requests");
  }
  assert.equal(
    isBigbossPrompt("<hcom>[inform #42] nara -> lead: bigboss said yes</hcom>"),
    false,
  );
  chat.children = [
    new UserMessageComponent(update()),
    answer("working", "toolUse"),
    new UserMessageComponent(update("bigboss")),
    answer("answer for Daniel"),
  ];
  const response = chat
    .render(80)
    .find((row) => stripTerminalSequences(row).includes("answer for Daniel"));
  assert.ok(
    response.includes(bodyBg),
    "direct Hcom user steering keeps the Hcom turn background",
  );
  assert.doesNotMatch(output(chat), /▸ Hcom/);
  folds.dispose();
});

test("a running peer update folds into the preceding group with a working indicator", () => {
  const chat = new Container();
  const folds = foldUpdates(chat, () => {}, THEME);
  folds.setBackground(KANAGAWA_COLORS);
  const previous = update("nara");
  const current = update("bob");
  const streaming = answer("live output");
  streaming.updateContent(
    {
      role: "assistant",
      content: [{ type: "text", text: "live output" }],
      stopReason: "stop",
    },
    true,
  );
  chat.children = [
    new UserMessageComponent(previous),
    answer("previous output"),
    new Spacer(1),
    new UserMessageComponent(current),
  ];
  folds.setWorkingPrompt(current);
  assert.match(output(chat), /▸ Hcom … · nara, bob · 2 messages/);
  assert.equal(
    folds.isCompletedCollapsed(current),
    false,
    "unfinished turns cannot suppress the settlement bell",
  );
  assert.equal(folds.isCompletedCollapsed(previous), true);
  chat.addChild(streaming);
  assert.doesNotMatch(output(chat), /live output|previous output/);
  const click = {
    type: "click",
    button: "left",
    x: 0,
    y: 0,
    screenX: 0,
    screenY: 0,
    width: 80,
    height: 20,
    shift: false,
    alt: false,
    ctrl: false,
  };
  assert.ok(chat.handleMouse(click)?.handled);
  assert.match(output(chat), /▾ Hcom … · nara, bob · 2 messages/);
  assert.match(output(chat), /live output/);
  assert.ok(chat.handleMouse(click)?.handled);
  assert.doesNotMatch(output(chat), /live output/);
  streaming.updateContent(
    {
      role: "assistant",
      content: [{ type: "text", text: "finished output" }],
      stopReason: "stop",
    },
    false,
  );
  assert.match(output(chat), /▸ Hcom · nara, bob · 2 messages/);
  assert.doesNotMatch(output(chat), /Hcom …/);
  assert.equal(folds.isCompletedCollapsed(current), true);
  folds.setWorkingPrompt(undefined);
  assert.equal(folds.isCompletedCollapsed(current), true);
  folds.dispose();
});

test("attention, interruption, or a human prompt reveals a working turn immediately", () => {
  const chat = new Container();
  const folds = foldUpdates(chat, () => {}, THEME);
  const prompt = update();
  folds.setWorkingPrompt(prompt);
  for (const action of ["show", "ring"]) {
    const request = new UserMessageComponent(prompt);
    chat.children = [request, answer("working", "toolUse")];
    assert.match(output(chat), /▸ Hcom …/);
    const call = new AssistantMessageComponent({
      role: "assistant",
      content: [
        { type: "toolCall", id: "bell", name: "bell", arguments: { action } },
      ],
      stopReason: "toolUse",
    });
    chat.addChild(call);
    assert.match(output(chat), /working/);
    assert.doesNotMatch(output(chat), /▸ Hcom/);
  }
  for (const reason of ["aborted", "error", "length"]) {
    chat.children = [
      new UserMessageComponent(prompt),
      answer("interrupted", reason),
    ];
    assert.match(output(chat), /interrupted/);
    assert.doesNotMatch(output(chat), /▸ Hcom/);
    assert.equal(folds.isCompletedCollapsed(prompt), false);
  }
  chat.children = [
    new UserMessageComponent(prompt),
    answer("working", "toolUse"),
    new UserMessageComponent(update("bigboss")),
    answer("user response", "toolUse"),
  ];
  assert.match(output(chat), /user response/);
  assert.doesNotMatch(output(chat), /▸ Hcom/);
  chat.children = [
    new UserMessageComponent(prompt),
    answer("working", "toolUse"),
  ];
  assert.match(output(chat), /▸ Hcom …/);
  folds.setWorkingPrompt(undefined);
  assert.match(output(chat), /working/);
  assert.doesNotMatch(output(chat), /▸ Hcom/);
  folds.dispose();
});
