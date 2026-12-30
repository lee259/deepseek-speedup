import test from "node:test";
import assert from "node:assert/strict";
import { handlePreToolUse, DEFAULT_CONFIG, emptyState, handlePostToolUse } from "../src/index.ts";

test("Bash never enters read tracking, even with exploration off", () => {
  for (const exploration_enabled of [true, false] as const) {
    const state = emptyState();
    const config = { ...DEFAULT_CONFIG, exploration_enabled };
    const read = { config, state, toolName: "Read", toolInput: { file_path: import.meta.filename } };
    handlePreToolUse(read);
    handlePostToolUse(read);
    assert.equal(Object.keys(state.seen).length, 1);
    for (const command of ["ls", "grep -R x .", "find .", "git status"]) {
      const bash = { config, state, toolName: "Bash", toolInput: { command } };
      assert.deepEqual(handlePreToolUse(bash), { blocked: false });
      handlePostToolUse(bash);
      assert.deepEqual(state.seen, {});
      assert.equal(state.ro_streak, 0);
    }
  }
});

test("default checkpoint interval is 40 after first reminder", () => {
  const state = emptyState();
  assert.deepEqual(
    [11, 12, 20, 51, 52].map(
      (turns) =>
        handlePostToolUse({
          state,
          config: { ...DEFAULT_CONFIG, checkpoint_enabled: true },
          toolName: "Edit",
          toolInput: {},
          turns,
        }).contexts.length,
    ),
    [0, 1, 0, 0, 1],
  );
});

test("classic repeats matching failures independent of exploration, command and directory", () => {
  const state = emptyState();
  const fails = (command: string, cwd = "/a", interrupted = false) =>
    handlePostToolUse({
      state,
      config: { ...DEFAULT_CONFIG, exploration_enabled: false, failure_enabled: true },
      toolName: "Bash",
      cwd,
      toolInput: { command },
      toolResponse: "Error: private-error",
      failed: true,
      interrupted,
    }).contexts.length;
  assert.equal(fails("private-build"), 0);
  assert.equal(fails("private-test"), 1);
  assert.equal(fails("private-test", "/b"), 1);
  assert.doesNotMatch(JSON.stringify(state), /private-|\/b/);
  assert.equal(fails("private-test", "/b", true), 0);
  assert.equal(fails("private-test", "/b"), 0);
  assert.equal(fails("private-test", "/b"), 1);
});
