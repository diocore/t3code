import {
  CommandId,
  type MessageId,
  OrchestrationV2EditAssistantMessageError,
  type OrchestrationV2EditAssistantMessageResult,
  type ProviderThreadId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { assistantMessageEditRefusal } from "./assistantMessageEdit.ts";
import { EffectOutboxV2 } from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "./RuntimePolicy.ts";

export class AssistantMessageEditService extends Context.Service<
  AssistantMessageEditService,
  {
    /** Rewrites the latest reply; the provider's copy too when it can, otherwise only what is shown. */
    readonly edit: (input: {
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
      readonly text: string;
    }) => Effect.Effect<
      OrchestrationV2EditAssistantMessageResult,
      OrchestrationV2EditAssistantMessageError
    >;
    /** The `provider-thread.assistant-message.edit` effect. */
    readonly applyToProvider: (input: {
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly providerThreadId: ProviderThreadId;
      readonly messageId: MessageId;
      readonly text: string;
    }) => Effect.Effect<void, unknown>;
  }
>()("t3/orchestration-v2/AssistantMessageEditService") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStoreV2;
  const effectOutbox = yield* EffectOutboxV2;
  const sessions = yield* ProviderSessionManagerV2;
  const runtimePolicy = yield* RuntimePolicyV2;
  const random = yield* SecureRandom.SecureRandom;

  const edit: AssistantMessageEditService["Service"]["edit"] = Effect.fn(
    "AssistantMessageEditService.edit",
  )(function* ({ threadId, messageId, text }) {
    const failed = (cause: unknown) =>
      new OrchestrationV2EditAssistantMessageError({ threadId, cause });
    const { runs, messages } = yield* projections
      .getThreadRecords(threadId, ["runs", "messages"], { messageIds: [messageId] })
      .pipe(Effect.mapError(failed));
    const message = messages.find((candidate) => candidate.id === messageId);
    const { turnItems } =
      message?.runId == null
        ? { turnItems: [] }
        : yield* projections
            .getThreadRecords(threadId, ["turnItems"], {
              turnItemRunIds: [message.runId],
              turnItemTypes: ["assistant_message"],
            })
            .pipe(Effect.mapError(failed));
    const refusal = assistantMessageEditRefusal({ runs, runTurnItems: turnItems, message, text });
    if (refusal !== null) {
      return yield* new OrchestrationV2EditAssistantMessageError({ threadId, reason: refusal });
    }

    const uuid = yield* random.uuidV4().pipe(Effect.orDie);
    const commandId = CommandId.make(`server:message-edit:${threadId}:${uuid}`);
    const result = yield* orchestrator
      .dispatch({ type: "message.edit", commandId, threadId, messageId, text })
      .pipe(Effect.mapError(failed));
    if (result.storedEvents.some((stored) => stored.event.type === "message.updated")) {
      return { modelContext: "display_only" as const };
    }

    const [effect] = yield* effectOutbox.listByCommandId(commandId).pipe(Effect.mapError(failed));
    if (effect === undefined) return yield* failed("The edit was not queued.");
    yield* effectOutbox.awaitSettled(effect.id).pipe(Effect.mapError(failed));
    const settled = yield* effectOutbox.get(effect.id).pipe(Effect.mapError(failed));
    if (Option.isNone(settled) || settled.value.status !== "succeeded") {
      return yield* new OrchestrationV2EditAssistantMessageError({
        threadId,
        reason: "provider-failed",
      });
    }
    return { modelContext: "applied" as const };
  });

  const applyToProvider: AssistantMessageEditService["Service"]["applyToProvider"] = Effect.fn(
    "AssistantMessageEditService.applyToProvider",
  )(function* (input) {
    const { thread, providerThreads, providerSessions } = yield* projections.getThreadRecords(
      input.threadId,
      ["providerThreads", "providerSessions"],
      { providerThreadIds: [input.providerThreadId] },
    );
    const providerThread = providerThreads.find(
      (candidate) => candidate.id === input.providerThreadId,
    );
    if (providerThread?.providerSessionId == null) {
      return yield* Effect.fail(`Provider thread ${input.providerThreadId} has no session.`);
    }
    const existingSession = providerSessions.find(
      (candidate) => candidate.id === providerThread.providerSessionId,
    );
    const session = yield* sessions.open({
      threadId: input.threadId,
      providerSessionId: providerThread.providerSessionId,
      modelSelection: thread.modelSelection,
      runtimePolicy: yield* runtimePolicy.resolve({
        thread,
        modelSelection: thread.modelSelection,
      }),
      expectedDriver: providerThread.nativeThreadRef?.driver ?? providerThread.driver,
      ...(existingSession === undefined ? {} : { resumeFromSession: existingSession }),
      ...(providerThread.nativeThreadRef?.nativeId == null
        ? {}
        : { initialNativeThreadId: providerThread.nativeThreadRef.nativeId }),
      ...(providerThread.nativeMetadata?.itemIdentityVersion === undefined
        ? {}
        : {
            initialProviderItemIdentityVersion: providerThread.nativeMetadata.itemIdentityVersion,
          }),
    });
    if (session.editLastAssistantMessage === undefined) {
      return yield* Effect.fail(`Provider thread ${input.providerThreadId} cannot edit replies.`);
    }
    yield* session.editLastAssistantMessage({ providerThread, text: input.text });
    yield* orchestrator.dispatch({
      type: "message.edit.apply",
      commandId: CommandId.make(`${input.commandId}:apply`),
      threadId: input.threadId,
      messageId: input.messageId,
      text: input.text,
    });
  });

  return AssistantMessageEditService.of({ edit, applyToProvider });
});

export const layer = Layer.effect(AssistantMessageEditService, make);
