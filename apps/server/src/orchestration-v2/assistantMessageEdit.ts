import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2EditAssistantMessageRefusal,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";

import { cancelledBeforeStart } from "./RestartBackgroundNote.ts";

const ACTIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);
const isActiveRun = (run: OrchestrationV2Run) => ACTIVE_RUN_STATUSES.has(run.status);

/** The latest run that reached the provider: the one whose reply the next turn follows. */
function latestConversationRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
): OrchestrationV2Run | undefined {
  return runs
    .filter(
      (run) =>
        run.status !== "queued" && run.status !== "rolled_back" && !cancelledBeforeStart(run),
    )
    .reduce<OrchestrationV2Run | undefined>(
      (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
      undefined,
    );
}

/**
 * Only the last reply of the latest turn is editable: a provider can rewrite the tail of its
 * conversation, and an earlier reply is reached by rewinding to its turn first.
 */
export function assistantMessageEditRefusal(input: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly runTurnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly message: OrchestrationV2ConversationMessage | undefined;
  readonly text: string;
}): OrchestrationV2EditAssistantMessageRefusal | null {
  if (input.text.trim().length === 0) return "empty";
  if (input.runs.some(isActiveRun)) return "busy";
  const { message } = input;
  if (message === undefined || message.role !== "assistant" || message.streaming) {
    return "not-editable";
  }
  const latestRun = latestConversationRun(input.runs);
  if (latestRun === undefined || message.runId !== latestRun.id) return "not-editable";
  const lastReply = input.runTurnItems
    .filter(
      (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }> =>
        item.type === "assistant_message" && item.runId === latestRun.id,
    )
    .reduce<Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }> | undefined>(
      (last, item) => (last === undefined || item.ordinal > last.ordinal ? item : last),
      undefined,
    );
  return lastReply?.messageId === message.id ? null : "not-editable";
}
