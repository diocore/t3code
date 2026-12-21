import { describe, expect, it } from "@effect/vitest";

import { editLastClaudeReply } from "./claudeTranscriptEdit.ts";

const line = (entry: object) => JSON.stringify(entry);
const prompt = (uuid: string, parentUuid: string | null, text: string) =>
  line({ type: "user", uuid, parentUuid, message: { role: "user", content: text } });
const assistant = (uuid: string, parentUuid: string, id: string, content: ReadonlyArray<object>) =>
  line({ type: "assistant", uuid, parentUuid, message: { id, role: "assistant", content } });
const toolResult = (uuid: string, parentUuid: string) =>
  line({
    type: "user",
    uuid,
    parentUuid,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-1" }] },
  });

const replyTexts = (transcript: string) =>
  transcript
    .split("\n")
    .filter((text) => text.length > 0)
    .map((text) => JSON.parse(text))
    .filter((entry) => entry.type === "assistant")
    .flatMap((entry) =>
      entry.message.content.flatMap((block: { type: string; text?: string }) =>
        block.type === "text" ? [block.text] : [],
      ),
    );

describe("editLastClaudeReply", () => {
  const transcript = [
    prompt("u1", null, "first"),
    assistant("a1", "u1", "m1", [{ type: "text", text: "first reply" }]),
    prompt("u2", "a1", "second"),
    assistant("a2", "u2", "m2", [{ type: "text", text: "looking" }]),
    assistant("a3", "a2", "m2", [{ type: "tool_use", id: "tool-1" }]),
    toolResult("t1", "a3"),
    assistant("a4", "t1", "m3", [{ type: "thinking", thinking: "hm", signature: "sig" }]),
    assistant("a5", "a4", "m3", [{ type: "text", text: "final answer" }]),
    line({ type: "system", subtype: "turn_duration", uuid: "s1", parentUuid: "a5" }),
    "",
  ].join("\n");

  it("rewrites only the last reply of the newest turn", () => {
    const edited = editLastClaudeReply({ transcript, text: "edited answer" });
    expect(edited === undefined ? [] : replyTexts(edited)).toEqual([
      "first reply",
      "looking",
      "edited answer",
    ]);
    expect(edited?.split("\n")[6]).toBe(transcript.split("\n")[6]);
  });

  it("rewrites the turn a rewind head points at, not the abandoned branch after it", () => {
    const branched = `${transcript}${assistant("b1", "a1", "m9", [{ type: "text", text: "abandoned" }])}\n`;
    const edited = editLastClaudeReply({ transcript: branched, text: "new first", head: "a1" });
    expect(edited === undefined ? [] : replyTexts(edited)).toEqual([
      "new first",
      "looking",
      "final answer",
      "abandoned",
    ]);
  });

  it("gives up on a reply split over several text blocks or an unreadable line", () => {
    const split = [
      prompt("u1", null, "q"),
      assistant("a1", "u1", "m1", [{ type: "text", text: "one" }]),
      assistant("a2", "a1", "m1", [{ type: "text", text: "two" }]),
    ].join("\n");
    expect(editLastClaudeReply({ transcript: split, text: "x" })).toBeUndefined();
    expect(editLastClaudeReply({ transcript: `${transcript}{broken`, text: "x" })).toBeUndefined();
  });
});
