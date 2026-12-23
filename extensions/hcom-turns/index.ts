import {
  AssistantMessageComponent,
  CustomMessageComponent,
  type ExtensionAPI,
  type Theme,
  SkillInvocationMessageComponent,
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
  truncateToWidth,
  visibleWidth,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";

import {
  hcomMessage,
  isHcomPrompt,
  peerUpdate,
  type HcomMessage,
} from "./envelope.ts";
export { peerUpdate } from "./envelope.ts";

export const COLLAPSED_TURN_QUERY = "hcom-turns:collapsed";
export const HCOM_VISIBILITY_STATUS = "hcom-turns:visibility";

const VISIBILITY = ["all", "requests", "none"] as const;
type Visibility = (typeof VISIBILITY)[number];
const VISIBILITY_LABEL: Record<Visibility, string> = {
  all: "Show all",
  requests: "Show request only",
  none: "Show none",
};

type UpdateTurn = {
  prompt: UserMessageComponent;
  update: HcomMessage;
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

function assistantState(component: AssistantMessageComponent) {
  const assistant = component as unknown as {
    isStreaming: boolean;
    lastMessage?: {
      stopReason: string;
      content: {
        type: string;
        name?: string;
        arguments?: { action?: string };
      }[];
    };
  };
  const calls =
    assistant.lastMessage?.content.filter(
      (block) => block.type === "toolCall",
    ) ?? [];
  return {
    finished:
      !assistant.isStreaming &&
      assistant.lastMessage?.stopReason === "stop" &&
      calls.length === 0,
    interrupted:
      !assistant.isStreaming &&
      ["error", "aborted", "length"].includes(
        assistant.lastMessage?.stopReason ?? "",
      ),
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

/** Project Hcom turns into expandable transcript rows. Pi retains its original chat components. */
export function foldUpdates(
  chat: Container,
  requestRender: () => void,
  theme: Theme,
) {
  let visibility: Visibility = "requests";
  let workingPrompt: string | undefined;
  let overrides = new WeakMap<UserMessageComponent, boolean>();
  const summaries = new WeakMap<
    UserMessageComponent,
    { turns: UpdateTurn[]; row: Component }
  >();
  const shaded = new WeakMap<Component, Component>();
  let palette = { background: "", prompt: "", user: "" };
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
        const original = prompt ? palette.user : undefined;
        if (!background) return source;
        if (
          cache?.source === source &&
          cache.width === width &&
          cache.background === background &&
          cache.original === original
        )
          return cache.lines;
        const lines = source.map((line) =>
          tintLine(line, width, background, original),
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
        const count = state.turns.reduce(
          (sum, turn) => sum + turn.update.count,
          0,
        );
        return [
          tintLine(
            theme.fg(
              "muted",
              truncateToWidth(
                `${open ? "▾" : "▸"} Hcom${working ? " …" : ""} · ${senders.join(", ")} · ${count} message${count === 1 ? "" : "s"}`,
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

  function isOpen(prompt: UserMessageComponent, update: HcomMessage): boolean {
    return (
      overrides.get(prompt) ??
      (visibility === "all" || (visibility === "requests" && update.request))
    );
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
    };
    const components: Component[] = [];
    const turns: UpdateTurn[] = [];
    const separators = new Set<Component>();
    let boundary = true;
    let hcomTurn = false;
    let previousHcomTurn = false;
    let pending:
      | {
          start: number;
          prompt: UserMessageComponent;
          update: HcomMessage;
          prompts: string[];
        }
      | undefined;
    for (const child of chat.children) {
      const prompt =
        child instanceof UserMessageComponent
          ? (child as unknown as { text: string }).text
          : undefined;
      const hcom = prompt !== undefined && isHcomPrompt(prompt);
      if (
        child instanceof UserMessageComponent ||
        child instanceof SkillInvocationMessageComponent ||
        child instanceof CustomMessageComponent
      ) {
        const update = prompt === undefined ? undefined : hcomMessage(prompt);
        if (hcom && boundary && previousHcomTurn) {
          const separator = components.at(-1);
          if (separator instanceof Spacer) {
            const separatorRow = tint(separator, false);
            components[components.length - 1] = separatorRow;
            separators.add(separatorRow);
          }
        }
        hcomTurn = hcom && (boundary || hcomTurn);
        if (
          boundary &&
          update &&
          prompt !== undefined &&
          child instanceof UserMessageComponent
        ) {
          pending = {
            start: components.length,
            prompt: child,
            update,
            prompts: [prompt],
          };
        } else if (pending && update && prompt !== undefined) {
          pending.prompts.push(prompt);
          pending.update.senders = [
            ...new Set([...pending.update.senders, ...update.senders]),
          ];
          pending.update.count += update.count;
          pending.update.request ||= update.request;
        } else pending = undefined;
        boundary = false;
      }
      components.push(hcom || hcomTurn ? tint(child, hcom) : child);
      if (child instanceof AssistantMessageComponent) {
        const assistant = assistantState(child);
        if (assistant.userFacing || assistant.interrupted) pending = undefined;
        boundary = assistant.finished || assistant.interrupted;
        if (boundary) {
          previousHcomTurn = hcomTurn;
          hcomTurn = false;
        }
        if (assistant.finished && pending) {
          turns.push({
            ...pending,
            end: components.length,
            open: isOpen(pending.prompt, pending.update),
            working: false,
          });
          pending = undefined;
        }
      }
    }
    // Only the current live run can fold an unfinished update. Historical incomplete
    // turns stay visible, and interruptions and user-facing tools clear the candidate.
    if (
      pending &&
      workingPrompt !== undefined &&
      pending.prompts.includes(workingPrompt)
    ) {
      turns.push({
        ...pending,
        end: components.length,
        open: isOpen(pending.prompt, pending.update),
        working: true,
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
      projected.push(...components.slice(cursor, first.start), summary(group));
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
    toggle() {
      visibility =
        VISIBILITY[(VISIBILITY.indexOf(visibility) + 1) % VISIBILITY.length];
      overrides = new WeakMap();
      requestRender();
      return visibility;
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
        let noticeTimer: ReturnType<typeof setTimeout> | undefined;
        const unsubscribe = ctx.ui.onTerminalInput((data) => {
          if (data === "\b" || !matchesKey(data, "ctrl+h")) return undefined;
          if (!isKeyRelease(data) && !isKeyRepeat(data)) {
            ctx.ui.setStatus(
              HCOM_VISIBILITY_STATUS,
              `Hcom: ${VISIBILITY_LABEL[current.toggle()]}`,
            );
            clearTimeout(noticeTimer);
            noticeTimer = setTimeout(() => {
              ctx.ui.setStatus(HCOM_VISIBILITY_STATUS, undefined);
            }, 2000);
          }
          return { consume: true };
        });
        return {
          ...empty,
          dispose() {
            clearTimeout(noticeTimer);
            ctx.ui.setStatus(HCOM_VISIBILITY_STATUS, undefined);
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
    activePrompt =
      ctx.hasUI && event.messageType === "user" && hcomMessage(event.prompt)
        ? event.prompt
        : undefined;
    folds?.setWorkingPrompt(activePrompt);
    if (activePrompt !== undefined && peerUpdate(activePrompt)) {
      event.systemPromptOptions?.promptGuidelines.push(
        "Routine Hcom update turns are usually collapsed in Pi's transcript. Process the update and update the supervisor board when relevant. Keep the final reply brief and avoid repeating the peer's update. Use the questionnaire for a decision that requires the user. Collapsed turns do not ring the auto bell. Use the bell tool with action show to keep this turn visible quietly, or ring to reveal it and mark the window urgent when the user needs to act.",
      );
    }
  });
  pi.on("agent_settled", () => {
    folds?.setWorkingPrompt(undefined);
  });
}
