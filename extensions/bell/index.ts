import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { COLLAPSED_TURN_QUERY } from "../hcom-turns/index.ts";

// Ring the terminal bell when the agent finishes or asks a question.
// The terminal turns the bell into a window-urgency hint.
// PI_BELL=0 turns the bell off, for example for an agent that reports to an integrator.
// The bell tool lets a session turn off the end-of-turn bell and ring by hand instead.
const STATE_ENTRY = "bell-state";

export default function (pi: ExtensionAPI) {
  let ringOnTurnEnd = true;
  let attentionHandled = false;

  function ringBell(ctx: { hasUI: boolean }) {
    if (!ctx.hasUI || process.env.PI_BELL === "0") return false;
    process.stdout.write("\x07");
    return true;
  }

  pi.on("session_start", (_event, ctx) => {
    ringOnTurnEnd = true;
    attentionHandled = false;
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type === "custom" && entry.customType === STATE_ENTRY) {
        ringOnTurnEnd = (entry.data as { ringOnTurnEnd: boolean })
          .ringOnTurnEnd;
      }
    }
  });

  pi.on("before_agent_start", () => {
    attentionHandled = false;
  });
  pi.on("agent_settled", (_event, ctx) => {
    if (ringOnTurnEnd && !attentionHandled) {
      let collapsed = false;
      // Check the actual transcript projection so a hidden turn cannot mark the window urgent.
      pi.events.emit(COLLAPSED_TURN_QUERY, (value: boolean) => {
        collapsed = value;
      });
      if (!collapsed) ringBell(ctx);
    }
    attentionHandled = false;
  });
  // A questionnaire call that only withdraws questions asks nothing, so it does not ring.
  pi.on("tool_call", (event, ctx) => {
    if (event.toolName !== "questionnaire") return;
    const questions = (event.input as { questions?: unknown[] } | undefined)
      ?.questions;
    if (Array.isArray(questions) && questions.length > 0) ringBell(ctx);
  });

  pi.registerTool({
    name: "bell",
    label: "Bell",
    description:
      "Control the terminal bell, which marks this window as urgent for the user. " +
      "By default the bell rings when a visible turn finishes and when questionnaire asks a question. Collapsed Hcom updates stay quiet. " +
      "Use 'auto_off' when most turns do not need the user, for example in a supervisor that wakes on background jobs. " +
      "Use 'show' to keep this Hcom turn visible without an automatic bell, or 'ring' to reveal the turn and mark the window urgent when the user must act. questionnaire always rings. " +
      "'auto_on' restores the default. The setting persists in this session.",
    parameters: Type.Object({
      action: StringEnum(["ring", "show", "auto_off", "auto_on"] as const, {
        description:
          "ring: reveal this turn and ring now. show: reveal this turn quietly. auto_off: disable the automatic turn-end bell. auto_on: restore it.",
      }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (params.action === "ring" || params.action === "show") {
        attentionHandled = true;
        const text =
          params.action === "show"
            ? "Turn will stay visible without an automatic bell."
            : ringBell(ctx)
              ? "Bell rung. Turn will stay visible."
              : "Bell unavailable in this session. Turn will stay visible.";
        return { content: [{ type: "text", text }], details: {} };
      }
      ringOnTurnEnd = params.action === "auto_on";
      pi.appendEntry(STATE_ENTRY, { ringOnTurnEnd });
      return {
        content: [
          {
            type: "text",
            text: `End-of-turn bell is ${ringOnTurnEnd ? "on" : "off"}.`,
          },
        ],
        details: {},
      };
    },
  });
}
