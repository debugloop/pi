import type { BeforeAgentStartCustomEvent } from "@earendil-works/pi-coding-agent";
import { type Component, stripTerminalSequences } from "@earendil-works/pi-tui";

type CustomMessage = BeforeAgentStartCustomEvent["message"];

/** What the row of a folded turn shows. */
export type PeerUpdate = {
  /** Kinds of sender, such as Hcom. */
  sources: string[];
  senders: string[];
  count: number;
};

export type PeerTurnDetails = { peerTurn: PeerUpdate };

/** Extensions do not share module state, so the rendered component carries its message. */
export type PeerTurnComponent = Component & { peerMessage: CustomMessage };

export function isHcomPrompt(text: string): boolean {
  return text.startsWith("<hcom>") && text.endsWith("</hcom>");
}

// Hcom labels both intent-bearing and untyped messages, optionally with a thread.
function headers(text: string) {
  if (!isHcomPrompt(text)) return;
  const body = text.slice(6, -7);
  const batch = /^\[(\d+) new messages\] \| /.exec(body);
  const messages = [
    ...body.matchAll(
      /(?:^| \| )\[(?:(inform|ack|request)(?::[^\]]+)?|thread:[^\]]+|new message) #\d+\] (\S+) -> \S+: /g,
    ),
  ];
  return { messages, expected: batch ? Number(batch[1]) : 1 };
}

/** Bigboss is the user, sending through the hcom CLI. */
export function isBigbossPrompt(text: string): boolean {
  return (
    headers(text)?.messages.some((message) => message[2] === "bigboss") ?? false
  );
}

/** Parse a delivery that comes only from peers. A delivery that includes bigboss is a user prompt. */
export function peerUpdate(text: string): PeerUpdate | undefined {
  const envelope = headers(text);
  if (
    !envelope ||
    isBigbossPrompt(text) ||
    !envelope.messages.length ||
    envelope.messages.length !== envelope.expected
  )
    return undefined;
  const { messages } = envelope;
  return {
    sources: ["Hcom"],
    senders: [
      ...new Set(messages.map((message) => stripTerminalSequences(message[2]))),
    ],
    count: messages.length,
  };
}

/** A message that starts or joins an agent's turn. */
export type Incoming = {
  /** Identifies the message in the transcript and in before_agent_start. */
  key: string;
  /** Another agent sent it, not the user. */
  peer: boolean;
  update?: PeerUpdate;
};

export function incomingPrompt(text: string): Incoming {
  return {
    key: text,
    peer: isHcomPrompt(text) && !isBigbossPrompt(text),
    update: peerUpdate(text),
  };
}

/**
 * Reads a custom message whose details describe a peer turn. Any extension can fold the turn that its
 * message starts: put a PeerTurnDetails in the details, and return a PeerTurnComponent from the renderer.
 */
export function incomingCustom(message: CustomMessage): Incoming | undefined {
  const turn = (message.details as Partial<PeerTurnDetails> | undefined)
    ?.peerTurn;
  if (!turn) return undefined;
  return {
    // Two messages can have the same text, so the time tells them apart.
    key: `${message.customType}:${message.timestamp}`,
    peer: true,
    update: { ...turn, senders: turn.senders.map(stripTerminalSequences) },
  };
}
