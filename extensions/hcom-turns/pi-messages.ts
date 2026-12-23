import type {
  AssistantMessageComponent,
  UserMessageComponent,
} from "@earendil-works/pi-coding-agent";

// Pi has no public way to read a message back from its chat component. All reads of private fields
// are here. When Pi changes a field, a reader returns undefined and the turn shows unfolded.

export type AssistantReply = {
  streaming: boolean;
  stopReason?: string;
  calls: { name?: string; arguments?: { action?: string } }[];
};

export function userText(component: UserMessageComponent): string | undefined {
  const { text } = component as unknown as { text?: unknown };
  return typeof text === "string" ? text : undefined;
}

export function assistantReply(
  component: AssistantMessageComponent,
): AssistantReply | undefined {
  const { isStreaming, lastMessage } = component as unknown as {
    isStreaming?: unknown;
    lastMessage?: { stopReason?: string; content?: unknown };
  };
  // A reply that has not started has the field, without a value.
  if (typeof isStreaming !== "boolean" || !("lastMessage" in component))
    return undefined;
  const content = lastMessage ? lastMessage.content : [];
  if (!Array.isArray(content)) return undefined;
  return {
    streaming: isStreaming,
    stopReason: lastMessage?.stopReason,
    calls: content.filter((block) => block.type === "toolCall"),
  };
}
