import { stripTerminalSequences } from "@earendil-works/pi-tui";

export type PeerUpdate = { senders: string[]; count: number };
export type HcomMessage = PeerUpdate & { request: boolean };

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

export function isBigbossPrompt(text: string): boolean {
  return (
    headers(text)?.messages.some((message) => message[2] === "bigboss") ?? false
  );
}

// Treat direct user instructions and untyped messages as requests for visibility purposes.
export function hcomMessage(text: string): HcomMessage | undefined {
  const envelope = headers(text);
  if (
    !envelope ||
    !envelope.messages.length ||
    envelope.messages.length !== envelope.expected
  )
    return undefined;
  const { messages } = envelope;
  return {
    senders: [
      ...new Set(messages.map((message) => stripTerminalSequences(message[2]))),
    ],
    count: messages.length,
    request: messages.some(
      (message) =>
        (message[1] !== "inform" && message[1] !== "ack") ||
        message[2] === "bigboss",
    ),
  };
}

export function peerUpdate(text: string): PeerUpdate | undefined {
  const message = hcomMessage(text);
  if (!message || message.request) return undefined;
  return { senders: message.senders, count: message.count };
}
