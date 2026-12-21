import { useAtomValue } from "@effect/atom-react";
import {
  editAssistantMessageRefusalMessage,
  thrownErrorMessage,
} from "@t3tools/client-runtime/errors";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  type EnvironmentId,
  type MessageId,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg, useMessages } from "gt-react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { readLocalApi } from "../../localApi";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { waitForRevertedMessage } from "../ChatView.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";

export interface AssistantMessageEditRequest {
  readonly messageId: MessageId;
  readonly runId: RunId;
  readonly text: string;
}

const editingAssistantMessageAtom = Atom.make<{
  readonly threadKey: string;
  readonly messageId: MessageId;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("chat:assistant-message-edit"));

export function openAssistantMessageEditor(threadKey: string, messageId: MessageId): void {
  appAtomRegistry.set(editingAssistantMessageAtom, { threadKey, messageId });
}

export function closeAssistantMessageEditor(): void {
  appAtomRegistry.set(editingAssistantMessageAtom, null);
}

export function useIsEditingAssistantMessage(threadKey: string, messageId: MessageId): boolean {
  const editing = useAtomValue(editingAssistantMessageAtom);
  return editing?.threadKey === threadKey && editing.messageId === messageId;
}

/** The run whose reply the next turn follows; an older reply is edited by rewinding to it. */
function latestConversationRunId(projection: ThreadStructure | null): RunId | null {
  let latest: ThreadStructure["runs"][number] | null = null;
  for (const run of projection?.runs ?? []) {
    if (run.status === "queued" || run.status === "rolled_back") continue;
    if (run.status === "cancelled" && run.startedAt === null) continue;
    if (latest === null || run.ordinal > latest.ordinal) latest = run;
  }
  return latest?.id ?? null;
}

export function useAssistantMessageEdit(input: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly serverProjection: ThreadStructure | null;
  readonly availableRevertTurnCounts: ReadonlyMap<RunId | null, number>;
  readonly supportsConversationRollback: boolean;
  readonly isBusy: boolean;
}) {
  const m = useMessages();
  const editReply = useAtomCommand(orchestrationEnvironment.editAssistantMessage, {
    reportFailure: false,
  });
  const revertThreadCheckpoint = useOrchestrationCommand(threadEnvironment.revertCheckpoint, {
    reportFailure: false,
  });
  const permitted = useAtomValue(
    orchestrationEnvironment.editAssistantMessage.permissionAtom(input.environmentId),
  );

  const failed = (description: string) => {
    toastManager.add(
      stackedThreadToast({ type: "error", title: m(msg("Could not edit the reply")), description }),
    );
    return false;
  };

  const rewindToRun = async (runId: RunId): Promise<boolean> => {
    const turnCount = input.supportsConversationRollback
      ? input.availableRevertTurnCounts.get(runId)
      : undefined;
    if (turnCount === undefined) {
      return failed(
        m(msg("This thread cannot rewind to that reply. Only the latest reply can be edited.")),
      );
    }
    const confirmed = await readLocalApi()?.dialogs.confirm(
      m(
        msg(
          "Editing this reply removes every later turn from the conversation. Files are left as they are.",
        ),
      ),
      { variant: "destructive" },
    );
    if (!confirmed) return false;
    const commandId = CommandId.make(randomUUID());
    try {
      await waitForRevertedMessage(input.threadRef, turnCount, commandId, async () => {
        const result = await revertThreadCheckpoint({
          environmentId: input.environmentId,
          input: { commandId, threadId: input.threadRef.threadId, turnCount, restoreFiles: false },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      });
      return true;
    } catch (error) {
      return failed(thrownErrorMessage(error, m) ?? m(msg("Failed to rewind to this reply.")));
    }
  };

  /** Resolves true once the edit is saved; failures show a toast. */
  const editAssistantMessage = async (request: AssistantMessageEditRequest): Promise<boolean> => {
    if (input.isBusy) {
      return failed(m(msg("Wait for the current turn to finish before editing a reply.")));
    }
    if (request.runId !== latestConversationRunId(input.serverProjection)) {
      if (!(await rewindToRun(request.runId))) return false;
    }
    const result = await editReply({
      environmentId: input.environmentId,
      input: {
        threadId: input.threadRef.threadId,
        messageId: request.messageId,
        text: request.text,
      },
    });
    if (result._tag === "Success") {
      if (result.value.modelContext === "display_only") {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: m(msg("Reply edited for display only")),
            description: m(
              msg("This agent cannot change its own history, so it still sees the original reply."),
            ),
          }),
        );
      }
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    const error = squashAtomCommandFailure(result);
    return failed(
      editAssistantMessageRefusalMessage(error, m) ??
        thrownErrorMessage(error, m) ??
        m(msg("Failed to edit the reply.")),
    );
  };

  const editAssistantMessageStable = useStableCallback(editAssistantMessage);
  return permitted ? editAssistantMessageStable : undefined;
}
