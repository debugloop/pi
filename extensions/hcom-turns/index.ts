import {
  AssistantMessageComponent,
  CustomMessageComponent,
  type ExtensionAPI,
  type Theme,
  SkillInvocationMessageComponent,
  ToolExecutionComponent,
  UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import {
  backgroundAnsi,
  type Color,
  colorToOklch,
  type Component,
  Container,
  isKeyRelease,
  isKeyRepeat,
  isViewportTUI,
  matchesKey,
  mixColors,
  rgbColor,
  type TerminalColors,
  ScrollView,
  Spacer,
  Text,
  truncateToWidth,
  visibleWidth,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";

import {
  type Incoming,
  incomingCustom,
  incomingPrompt,
  type PeerTurnComponent,
  type PeerUpdate,
} from "./envelope.ts";
import { assistantReply, userText } from "./pi-messages.ts";
export { peerUpdate } from "./envelope.ts";

export const COLLAPSED_TURN_QUERY = "hcom-turns:collapsed";

type UpdateTurn = {
  prompt: Component;
  update: PeerUpdate;
  prompts: string[];
  start: number;
  end: number;
  open: boolean;
  working: boolean;
};

function primaryScroll(root: Component): ScrollView | undefined {
  if (root instanceof ScrollView && root.primary) return root;
  if (root instanceof Container) {
    for (const child of root.children) {
      const scroll = primaryScroll(child);
      if (scroll) return scroll;
    }
  }
}

function incoming(child: Component): Incoming | undefined {
  if (child instanceof UserMessageComponent) {
    const text = userText(child);
    return text === undefined ? undefined : incomingPrompt(text);
  }
  if (child instanceof CustomMessageComponent) {
    const rendered = child.children.find(
      (part): part is PeerTurnComponent => "peerMessage" in part,
    );
    return rendered && incomingCustom(rendered.peerMessage);
  }
}

function assistantState(component: AssistantMessageComponent) {
  const reply = assistantReply(component);
  // End the turn unfolded, so that the user misses nothing.
  if (!reply)
    return { finished: false, aborted: false, failed: true, userFacing: false };
  const { streaming, stopReason, calls } = reply;
  return {
    finished: !streaming && stopReason === "stop" && calls.length === 0,
    aborted: !streaming && stopReason === "aborted",
    failed: !streaming && ["error", "length"].includes(stopReason ?? ""),
    userFacing: calls.some(
      (call) =>
        call.name === "questionnaire" ||
        call.name === "present" ||
        (call.name === "bell" &&
          (call.arguments?.action === "ring" ||
            call.arguments?.action === "show")),
    ),
  };
}

/**
 * Project peer turns into expandable transcript rows. Pi retains its original chat components.
 * Turns that come from the user or address the user are not peer turns.
 */
export function foldUpdates(
  chat: Container,
  requestRender: () => void,
  theme: Theme,
) {
  let showAll = false;
  let workingPrompt: string | undefined;
  let overrides = new WeakMap<Component, boolean>();
  const summaries = new WeakMap<
    Component,
    { turns: UpdateTurn[]; row: Component }
  >();
  const shaded = new WeakMap<Component, Component>();
  const customSeparator = new Spacer(1);
  let palette = { background: "", prompt: "", user: "", custom: "" };
  let turnBackground: Color | undefined;
  let promptBackground: Color | undefined;
  const render = chat.render;
  const handleMouse = chat.handleMouse;

  function tintLine(
    line: string,
    width: number,
    background: string,
    original?: string,
  ): string {
    // Image escape sequences carry their own cell geometry.
    if (line.includes("\x1b_G") || line.includes("\x1b]1337;File="))
      return line;
    if (original) line = line.replaceAll(original, background);
    // Resume the turn background when nested styling resets it.
    line = line.replace(/\x1b\[(?:0|49)?m/g, (reset) => reset + background);
    return (
      background +
      line +
      " ".repeat(Math.max(0, width - visibleWidth(line))) +
      "\x1b[49m"
    );
  }

  function tint(child: Component, prompt: boolean): Component {
    const existing = shaded.get(child);
    if (existing) return existing;
    let cache:
      | {
          source: readonly string[];
          width: number;
          background: string;
          original?: string;
          lines: string[];
        }
      | undefined;
    const row: Component = {
      render(width) {
        const source = child.render(width);
        const background = prompt ? palette.prompt : palette.background;
        const custom = child instanceof CustomMessageComponent;
        const original = prompt
          ? custom
            ? palette.custom
            : palette.user
          : undefined;
        if (!background) return source;
        if (
          cache?.source === source &&
          cache.width === width &&
          cache.background === background &&
          cache.original === original
        )
          return cache.lines;
        // A custom message starts with its own separator line, which is not part of its panel.
        const lines = source.map((line, index) =>
          tintLine(
            line,
            width,
            custom && index === 0 ? palette.background : background,
            original,
          ),
        );
        cache = { source, width, background, original, lines };
        return lines;
      },
      invalidate() {
        cache = undefined;
        child.invalidate();
      },
      handleMouse: (event) => child.handleMouse?.(event),
      ...(child.handleInput
        ? { handleInput: child.handleInput.bind(child) }
        : {}),
    };
    shaded.set(child, row);
    return row;
  }

  function summary(turns: UpdateTurn[]): Component {
    const first = turns[0].prompt;
    const existing = summaries.get(first);
    if (existing) {
      existing.turns = turns;
      return existing.row;
    }
    const row: Component = {
      render(width) {
        const open = state.turns[0].open;
        const working = state.turns.some((turn) => turn.working);
        const senders = [
          ...new Set(state.turns.flatMap((turn) => turn.update.senders)),
        ];
        const sources = [
          ...new Set(state.turns.flatMap((turn) => turn.update.sources)),
        ];
        const count = state.turns.reduce(
          (sum, turn) => sum + turn.update.count,
          0,
        );
        return [
          tintLine(
            theme.fg(
              "muted",
              truncateToWidth(
                `${open ? "▾" : "▸"} ${sources.join(" + ")}${working ? " …" : ""} · ${senders.join(", ")} · ${count} message${count === 1 ? "" : "s"}`,
                width,
                "…",
                true,
              ),
            ),
            width,
            palette.background,
          ),
        ];
      },
      invalidate() {},
      handleMouse(event: TuiMouseEvent) {
        if (event.button !== "left") return undefined;
        if (event.type === "press") return { handled: true, render: false };
        if (event.type !== "click") return undefined;
        const open = !state.turns[0].open;
        for (const turn of state.turns) overrides.set(turn.prompt, open);
        requestRender();
        return { handled: true };
      },
    };
    const state = { turns, row };
    summaries.set(first, state);
    return row;
  }

  function isOpen(prompt: Component): boolean {
    return overrides.get(prompt) ?? showAll;
  }

  function project() {
    palette = {
      background: turnBackground
        ? backgroundAnsi(turnBackground, theme.getColorMode())
        : theme.getBgAnsi("customMessageBg"),
      prompt: promptBackground
        ? backgroundAnsi(promptBackground, theme.getColorMode())
        : theme.getBgAnsi("userMessageBg"),
      user: theme.getBgAnsi("userMessageBg"),
      custom: theme.getBgAnsi("customMessageBg"),
    };
    const components: Component[] = [];
    const turns: UpdateTurn[] = [];
    const separators = new Set<Component>();
    let boundary = true;
    let hcomTurn = false;
    let previousHcomTurn = false;
    let turnRows: { index: number; child: Component }[] = [];
    let abortedTurn: UpdateTurn | undefined;
    let pending:
      | {
          start: number;
          prompt: Component;
          update: PeerUpdate;
          prompts: string[];
        }
      | undefined;
    for (const child of chat.children) {
      const message = incoming(child);
      const hcom = message?.peer ?? false;
      if (
        child instanceof UserMessageComponent ||
        child instanceof SkillInvocationMessageComponent ||
        child instanceof CustomMessageComponent
      ) {
        if (boundary) turnRows = [];
        abortedTurn = undefined;
        if (hcom && boundary && previousHcomTurn) {
          const separator = components.at(-1);
          if (separator instanceof Spacer) {
            const separatorRow = tint(separator, false);
            components[components.length - 1] = separatorRow;
            separators.add(separatorRow);
            turnRows.push({ index: components.length - 1, child: separator });
          }
        }
        hcomTurn = hcom && (boundary || hcomTurn);
        if (boundary && message?.update) {
          pending = {
            start: components.length,
            prompt: child,
            update: message.update,
            prompts: [message.key],
          };
        } else if (pending && message?.update) {
          const { update } = message;
          pending.prompts.push(message.key);
          pending.update.sources = [
            ...new Set([...pending.update.sources, ...update.sources]),
          ];
          pending.update.senders = [
            ...new Set([...pending.update.senders, ...update.senders]),
          ];
          pending.update.count += update.count;
        } else pending = undefined;
        boundary = false;
      }
      if (hcomTurn && !hcom)
        turnRows.push({ index: components.length, child });
      // Pi adds the tool rows of an aborted reply after the reply itself.
      const abortedTool =
        abortedTurn !== undefined && child instanceof ToolExecutionComponent;
      components.push(
        hcom || hcomTurn || abortedTool ? tint(child, hcom) : child,
      );
      if (abortedTurn && abortedTool) abortedTurn.end = components.length;
      if (child instanceof AssistantMessageComponent) {
        const assistant = assistantState(child);
        if (assistant.userFacing || assistant.failed) pending = undefined;
        // An agent that addresses the user leaves the Hcom chatter, so the turn looks
        // like a normal one. Only the peer's own message keeps its Hcom panel.
        if (assistant.userFacing && hcomTurn) {
          for (const row of turnRows) components[row.index] = row.child;
          hcomTurn = false;
        }
        boundary = assistant.finished || assistant.aborted || assistant.failed;
        if (boundary) {
          previousHcomTurn = hcomTurn;
          hcomTurn = false;
        }
        if (boundary && pending) {
          const turn = {
            ...pending,
            end: components.length,
            open: isOpen(pending.prompt),
            working: false,
          };
          turns.push(turn);
          if (assistant.aborted) abortedTurn = turn;
          pending = undefined;
        }
      }
    }
    // The last turn can be unfinished: it is live, or its run stopped without a reply.
    // Failures, user-facing tools and human prompts clear the candidate.
    if (pending) {
      let end = components.length;
      // Pi appends status lines, such as toggle notices, to the transcript. Keep the
      // newest one out of the live turn, so that a fold does not hide it.
      const [spacer, status] = chat.children.slice(-2);
      if (spacer instanceof Spacer && status instanceof Text) {
        end -= 2;
        components.splice(end, 2, spacer, status);
      }
      turns.push({
        ...pending,
        end,
        open: isOpen(pending.prompt),
        working:
          workingPrompt !== undefined && pending.prompts.includes(workingPrompt),
      });
    }
    // Combine neighboring turns with the same visibility, keeping their full components
    // (including the dark separators) available when the group is expanded.
    const projected: Component[] = [];
    const collapsed = new Set<string>();
    let cursor = 0;
    for (let i = 0; i < turns.length;) {
      const first = turns[i];
      let j = i + 1;
      while (
        j < turns.length &&
        turns[j].open === first.open &&
        components
          .slice(turns[j - 1].end, turns[j].start)
          .every(
            (component) =>
              component instanceof Spacer || separators.has(component),
          )
      )
        j++;
      const group = turns.slice(i, j);
      const last = group[group.length - 1];
      projected.push(...components.slice(cursor, first.start));
      // Pi puts the separator of a custom message inside its component, which the fold hides.
      if (first.prompt instanceof CustomMessageComponent)
        projected.push(customSeparator);
      projected.push(summary(group));
      if (first.open)
        projected.push(...components.slice(first.start, last.end));
      else
        for (const turn of group)
          if (!turn.working)
            for (const prompt of turn.prompts) collapsed.add(prompt);
      cursor = last.end;
      i = j;
    }
    projected.push(...components.slice(cursor));
    return { components: projected, collapsed };
  }

  // Keep the host's component array available to its message, tool and navigation handlers.
  // Its normal layout cache still maps the projected rows for scrolling and mouse dispatch.
  function withProjection<T>(run: () => T): T {
    const original = chat.children;
    chat.children = project().components;
    try {
      return run();
    } finally {
      chat.children = original;
    }
  }
  chat.render = (width) => withProjection(() => render.call(chat, width));
  chat.handleMouse = (event) =>
    withProjection(() => handleMouse.call(chat, event));
  return {
    setBackground(colors: TerminalColors) {
      const background = colors.background;
      if (!background) return;
      const base = rgbColor(background.r, background.g, background.b);
      const black = colors.palette?.[0];
      const dark = black && rgbColor(black.r, black.g, black.b);
      // Kanagawa's ANSI black is the same palette entry as dark_bg in dotfiles.
      // Use it on dark terminals when it is darker than the default background.
      const darkBase =
        theme.appearance === "dark" &&
        dark &&
        colorToOklch(dark).l < colorToOklch(base).l
          ? dark
          : rgbColor(
              background.r * 0.82,
              background.g * 0.82,
              background.b * 0.82,
            );
      // Blend the darker background with the terminal violet rather than adding a bright panel.
      const violet = colors.palette?.[5];
      turnBackground =
        theme.appearance === "dark"
          ? mixColors(
              darkBase,
              violet
                ? rgbColor(violet.r, violet.g, violet.b)
                : theme.colors.customMessageBg,
              violet ? 0.14 : 0.5,
              "srgb",
            )
          : theme.colors.customMessageBg;
      // Keep the native user-message panel, with a small increase in violet over the turn.
      promptBackground =
        theme.appearance === "dark"
          ? mixColors(
              turnBackground,
              violet
                ? rgbColor(violet.r, violet.g, violet.b)
                : theme.colors.userMessageBg,
              0.1,
              "srgb",
            )
          : theme.colors.userMessageBg;
      requestRender();
    },
    setWorkingPrompt(prompt: string | undefined) {
      workingPrompt = prompt;
      requestRender();
    },
    isCompletedCollapsed(prompt: string) {
      return project().collapsed.has(prompt);
    },
    /** Switch between hidden and shown peer turns. Returns whether they are shown now. */
    toggle(): boolean {
      showAll = !showAll;
      overrides = new WeakMap();
      requestRender();
      return showAll;
    },
    dispose() {
      chat.render = render;
      chat.handleMouse = handleMouse;
      requestRender();
    },
  };
}

export default function (pi: ExtensionAPI) {
  let folds: ReturnType<typeof foldUpdates> | undefined;
  let activePrompt: string | undefined;
  pi.events.on(COLLAPSED_TURN_QUERY, (reply) => {
    if (typeof reply === "function")
      reply(
        activePrompt !== undefined &&
          (folds?.isCompletedCollapsed(activePrompt) ?? false),
      );
  });
  pi.on("session_start", (_event, ctx) => {
    activePrompt = undefined;
    if (!ctx.hasUI) return;
    ctx.ui.setWidget(
      "hcom-turns",
      (tui, theme) => {
        const empty = { render: () => [], invalidate() {} };
        if (!isViewportTUI(tui)) return empty;
        const viewport = tui as typeof tui & {
          getMountedRoots?(): readonly Component[];
        };
        const root = viewport.getMountedRoots?.()[0];
        const scroll = root && primaryScroll(root);
        const document = scroll?.children[0];
        const chat =
          document instanceof Container ? document.children.at(-1) : undefined;
        if (!(chat instanceof Container)) return empty;
        const current = foldUpdates(chat, () => tui.requestRender(), theme);
        folds = current;
        let revision = 0;
        function refreshBackground() {
          const query = ++revision;
          const update = (colors: TerminalColors) => {
            if (query === revision && colors.background)
              current.setBackground(colors);
          };
          void tui
            .queryTerminalColors({ timeoutMs: 200, onLateReply: update })
            .then(update)
            .catch(() => {});
        }
        const unsubscribeColors =
          tui.onTerminalColorSchemeChange(refreshBackground);
        refreshBackground();
        // The raw Ctrl-H byte is also Backspace on legacy terminals. Only consume
        // a distinct Ctrl-H key event, such as Kitty's CSI-u sequence.
        const unsubscribe = ctx.ui.onTerminalInput((data) => {
          if (data === "\b" || !matchesKey(data, "ctrl+h")) return undefined;
          if (!isKeyRelease(data) && !isKeyRepeat(data))
            ctx.ui.notify(
              `Agent bus turns: ${current.toggle() ? "visible" : "hidden"}`,
            );
          return { consume: true };
        });
        return {
          ...empty,
          dispose() {
            unsubscribe();
            unsubscribeColors();
            revision++;
            current.dispose();
            if (folds === current) folds = undefined;
          },
        };
      },
      { placement: "belowEditor" },
    );
  });
  pi.on("before_agent_start", (event, ctx) => {
    const message =
      event.messageType === "user"
        ? incomingPrompt(event.prompt)
        : incomingCustom(event.message);
    activePrompt = ctx.hasUI && message?.update ? message.key : undefined;
    folds?.setWorkingPrompt(activePrompt);
    if (activePrompt !== undefined) {
      event.systemPromptOptions?.promptGuidelines.push(
        event.messageType === "custom"
          ? "A turn that a background result starts is collapsed in Pi's transcript, and the user normally does not want to see it. Read the result, continue the work, and keep the reply brief. Do not call the bell tool to report progress, a finished subagent, or a failure that you can handle. Call it with action show only when this turn completes the work that the user asked for, and with ring only when you cannot continue without the user. Use the questionnaire for a decision."
          : "Turns that an Hcom peer starts, including requests, are collapsed in Pi's transcript, so the user does not see your reply. Process the message and update the supervisor board when relevant. Keep the final reply brief and avoid repeating the peer's message. Use the questionnaire for a decision that requires the user. Collapsed turns do not ring the auto bell. Use the bell tool with action show to keep this turn visible quietly, or ring to reveal it and mark the window urgent when the user needs to act.",
      );
    }
  });
  pi.on("agent_settled", () => {
    folds?.setWorkingPrompt(undefined);
  });
}
