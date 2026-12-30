import test from "node:test";
import assert from "node:assert/strict";
import { observeProgress, type Progress } from "../benchmarks/progress.ts";
import { replay } from "../benchmarks/replay.ts";

// Historical comparison only. The plugin no longer observes search results.
function fixture() {
  const state: { progress?: Progress; nudged: number } = { nudged: 0 };
  let id = 0;
  function call(
    response: unknown,
    toolName = "Grep",
    toolInput: Record<string, unknown> = { pattern: String(id++) },
  ) {
    if (observeProgress(state, toolName, toolInput, response)) {
      state.nudged++;
      return [true];
    }
    return [];
  }
  return { call, state };
}

test("distinct results, including reads of different files, stay quiet", () => {
  const { call, state } = fixture();
  for (let i = 0; i < 15; i++) {
    assert.deepEqual(call({ file: { content: "private line" } }, "Read", { file_path: "private" + i }), []);
  }
  assert.equal(state.progress?.recent.length, 10);
  assert.ok(!JSON.stringify(state).includes("private"));
});

test("empty searches trigger once per cooldown, on completed samples", () => {
  const { call, state } = fixture();
  const miss = { filenames: [], numFiles: 0 };
  for (let i = 0; i < 4; i++) call(miss);
  assert.equal(state.nudged, 0);
  assert.deepEqual(call(miss), [true]);
  for (let i = 0; i < 4; i++) assert.deepEqual(call(miss), []);
  assert.deepEqual(call(miss), [true]);
  call({}, "Edit");
  assert.equal(state.progress, undefined);
  assert.deepEqual(call(miss), []);
});

test("80% search overlap and repeated A B C results are detected; fresh evidence stays quiet", () => {
  const { call } = fixture();
  for (let i = 0; i < 4; i++) call({ filenames: ["a", "b", "c", "d", String(i)] });
  assert.deepEqual(call({ filenames: ["new"] }), []);
  assert.deepEqual(call({ filenames: ["a", "b", "c", "d", "other"] }), [true]);
  const loop = fixture();
  for (const value of "ABCABC") loop.call(value);
  assert.equal(loop.state.nudged, 1);
});

test("line ranges overlap only for the same file and matching text", () => {
  const { call, state } = fixture();
  for (let offset = 1; offset <= 5; offset++) {
    call(
      { file: { startLine: offset, content: Array.from({ length: 5 }, (_, i) => offset + i).join("\n") } },
      "Read",
      { file_path: "a", offset },
    );
  }
  assert.equal(state.nudged, 1);
});

test("replay checks evidence before issuing a post-result nudge", () => {
  const rows = Array.from({ length: 5 }, (_, i) => [
    JSON.stringify({
      type: "assistant",
      message: {
        model: "deepseek-flash",
        content: [{ type: "tool_use", id: String(i), name: "Grep", input: { pattern: String(i) } }],
      },
    }),
    JSON.stringify({
      type: "user",
      toolUseResult: { filenames: ["a", "b", "c", "d", String(i)] },
      message: {
        content: [{ type: "tool_result", tool_use_id: String(i), content: i === 4 ? "marker" : "old" }],
      },
    }),
  ]).flat();
  const r = replay(rows, /marker/);
  assert.equal(r.strategies.adaptive.alerts, 1);
  assert.equal(r.strategies.adaptive.beforeEvidence, 0);
});
