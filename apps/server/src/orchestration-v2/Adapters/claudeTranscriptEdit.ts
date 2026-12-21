import { field } from "../unknownField.ts";

// Edits Claude Code's undocumented session transcript. Anything this does not recognize makes it
// give up, so a format change fails the edit instead of corrupting the session.

const CHAIN_TYPES: ReadonlySet<unknown> = new Set(["user", "assistant", "attachment", "system"]);

interface ParsedLine {
  readonly index: number;
  readonly entry: object;
}

const contentOf = (entry: object) => field(field(entry, "message"), "content");

const textBlockIndexes = (entry: object): ReadonlyArray<number> => {
  const content = contentOf(entry);
  if (!Array.isArray(content)) return [];
  return content.flatMap((block, index) => (field(block, "type") === "text" ? [index] : []));
};

// A tool result or an injected meta note continues the turn; anything else the user sent starts one.
const isPrompt = (entry: object) => {
  if (field(entry, "type") !== "user" || field(entry, "isMeta") === true) return false;
  const content = contentOf(entry);
  if (typeof content === "string") return true;
  return Array.isArray(content) && content.some((block) => field(block, "type") !== "tool_result");
};

/**
 * Replaces the text of the last reply in the turn that ends at `head` (the transcript's newest
 * main-chain entry when absent). Returns the rewritten transcript, or undefined when the reply
 * cannot be located unambiguously.
 */
export function editLastClaudeReply(input: {
  readonly transcript: string;
  readonly text: string;
  readonly head?: string | undefined;
}): string | undefined {
  const lines = input.transcript.split("\n");
  const chain = new Map<string, ParsedLine>();
  let newest: string | undefined;
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return undefined;
    }
    if (typeof entry !== "object" || entry === null) return undefined;
    const uuid = field(entry, "uuid");
    if (
      typeof uuid !== "string" ||
      !CHAIN_TYPES.has(field(entry, "type")) ||
      field(entry, "isSidechain") === true
    ) {
      continue;
    }
    chain.set(uuid, { index, entry });
    newest = uuid;
  }

  let replyId: unknown;
  const replyLines: Array<ParsedLine> = [];
  const visited = new Set<string>();
  for (let uuid = input.head ?? newest; uuid !== undefined && !visited.has(uuid);) {
    visited.add(uuid);
    const current = chain.get(uuid);
    if (current === undefined) return undefined;
    if (isPrompt(current.entry)) break;
    if (field(current.entry, "type") === "assistant") {
      const messageId = field(field(current.entry, "message"), "id");
      if (replyId !== undefined && messageId !== replyId) break;
      if (replyId !== undefined || textBlockIndexes(current.entry).length > 0) {
        replyId = messageId;
        replyLines.push(current);
      }
    }
    const parent = field(current.entry, "parentUuid");
    uuid = typeof parent === "string" ? parent : undefined;
  }

  const textLines = replyLines.filter((line) => textBlockIndexes(line.entry).length > 0);
  const [target] = textLines;
  if (textLines.length !== 1 || target === undefined) return undefined;
  const [blockIndex] = textBlockIndexes(target.entry);
  if (blockIndex === undefined || textBlockIndexes(target.entry).length !== 1) return undefined;

  const message = field(target.entry, "message") as object;
  const content = contentOf(target.entry) as ReadonlyArray<unknown>;
  const edited = {
    ...target.entry,
    message: {
      ...message,
      content: content.map((block, index) =>
        index === blockIndex ? { ...(block as object), text: input.text } : block,
      ),
    },
  };
  return lines
    .map((line, index) => (index === target.index ? JSON.stringify(edited) : line))
    .join("\n");
}
