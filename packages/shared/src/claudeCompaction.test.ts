import { describe, expect, it } from "vite-plus/test";

import { compressUndoTarget } from "./claudeCompaction.ts";

describe("compressUndoTarget", () => {
  const run = (
    ordinal: number,
    overrides: Partial<Parameters<typeof compressUndoTarget>[0]["runs"][number]> = {},
  ) => ({
    id: `run-${ordinal}`,
    ordinal,
    status: "completed",
    startedAt: "2026-11-26T11:00:00.000Z",
    providerThreadId: "provider-thread-1",
    ...overrides,
  });
  const fresh = { id: "provider-thread-2", nativeThreadRef: null };
  const started = { id: "provider-thread-2", nativeThreadRef: { nativeId: "native-2" } };
  const compressRun = run(2, { compress: true, providerThreadId: "provider-thread-2" });

  it.each([
    ["the latest completed compress run", [run(1), compressRun], [fresh], "run-2"],
    ["after a send started the fresh session", [run(1), compressRun], [started], null],
    ["a later run", [run(1), compressRun, run(3)], [fresh], null],
    [
      "a later run cancelled before it started",
      [run(1), compressRun, run(3, { status: "cancelled", startedAt: null })],
      [fresh],
      "run-2",
    ],
    [
      "a later run queued",
      [run(1), compressRun, run(3, { status: "queued", startedAt: null })],
      [fresh],
      null,
    ],
    [
      "a compress run still preparing",
      [run(1), { ...compressRun, status: "preparing", startedAt: null }],
      [fresh],
      null,
    ],
    ["a plain completed run", [run(1)], [fresh], null],
  ] as const)("%s", (_name, runs, providerThreads, expected) => {
    expect(compressUndoTarget({ runs, providerThreads })).toBe(expected);
  });
});
