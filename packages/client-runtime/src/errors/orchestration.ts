import {
  OrchestrationDispatchCommandError,
  OrchestrationV2CompressThreadError,
  type OrchestrationV2CompressRefusal,
  OrchestrationV2EditAssistantMessageError,
  type OrchestrationV2EditAssistantMessageRefusal,
  OrchestrationV2ThreadLaunchError,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { mSource, msg, type M } from "gt-i18n";

const isOrchestrationDispatchCommandError = Schema.is(OrchestrationDispatchCommandError);
const isCompressThreadError = Schema.is(OrchestrationV2CompressThreadError);
const isEditAssistantMessageError = Schema.is(OrchestrationV2EditAssistantMessageError);
const isOrchestrationV2ThreadLaunchError = Schema.is(OrchestrationV2ThreadLaunchError);

export function wasBootstrapThreadDeleted(error: unknown): boolean {
  return (
    isOrchestrationDispatchCommandError(error) && error.bootstrapThreadDisposition === "deleted"
  );
}

export function wasBootstrapThreadNotCreated(error: unknown): boolean {
  return (
    isOrchestrationDispatchCommandError(error) && error.bootstrapThreadDisposition === "not-created"
  );
}

/** Why the server refused a compress or its undo; undefined for any other failure. */
export function compressRefusalReason(error: unknown): OrchestrationV2CompressRefusal | undefined {
  return isCompressThreadError(error) ? error.reason : undefined;
}

const COMPRESS_REFUSAL_MESSAGES = {
  busy: msg("This thread has a turn in progress; /compress runs only when the thread is idle."),
  "background-work": msg(
    "The current session is still running background agents or commands, and a fresh session would end them. Wait for them to finish, or use /compact instead.",
  ),
  "transfer-pending": msg(
    "A fork or merge is still being applied to this thread; send a message first.",
  ),
  unsupported: msg("/compress is available only on Claude threads."),
  "nothing-to-compress": msg("There is nothing to compress since the last fresh session."),
  "not-undoable": msg("This compress can no longer be undone."),
} satisfies Record<OrchestrationV2CompressRefusal, string>;

/** The refusal in the active language, or null when the failure is not a refusal. */
export function compressRefusalMessage(error: unknown, resolve: M = mSource): string | null {
  const reason = compressRefusalReason(error);
  return reason === undefined ? null : resolve(COMPRESS_REFUSAL_MESSAGES[reason]);
}

const EDIT_ASSISTANT_MESSAGE_REFUSAL_MESSAGES = {
  busy: msg("Wait for the current turn to finish before editing a reply."),
  empty: msg("A reply cannot be edited to empty text."),
  "not-editable": msg(
    "Only the last reply of the latest turn can be edited. Rewind to edit an earlier one.",
  ),
  "provider-failed": msg(
    "The agent's session could not be updated, so the reply was left unchanged. Check the server logs.",
  ),
} satisfies Record<OrchestrationV2EditAssistantMessageRefusal, string>;

/** Why the server refused a reply edit, in the active language; null for any other failure. */
export function editAssistantMessageRefusalMessage(
  error: unknown,
  resolve: M = mSource,
): string | null {
  return isEditAssistantMessageError(error) && error.reason !== undefined
    ? resolve(EDIT_ASSISTANT_MESSAGE_REFUSAL_MESSAGES[error.reason])
    : null;
}

export function wasLaunchThreadIdTaken(error: unknown): boolean {
  return isOrchestrationV2ThreadLaunchError(error) && error.threadIdTaken === true;
}
