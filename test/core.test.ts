import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CONFIG } from "../src/core/config.ts";
import { isFlashModel, resolveModel, shouldActivateModel } from "../src/core/model.ts";
import { isReadonlyBash, isReadonlyCall } from "../benchmarks/shell.ts";

test("isReadonlyBash classification", () => {
  const readonly = [
    "ls -la",
    "git status",
    "git -C repo diff -- src/",
    "cat a.ts | grep foo",
    "git log --oneline -5 && git show HEAD --stat",
    "FOO=1 rg pattern src",
    "find src -name '*.ts' -print",
    "fd -e ts src",
    "sort -n file.txt",
    "git branch",
    "git branch -a",
    "git branch --list 'feat/*'",
    "git tag",
    "git tag -l 'v*'",
    "git reflog show",
    "uniq file.txt",
  ];
  const mutating = [
    "pnpm test",
    "npx vitest run",
    "git commit -m 'x'",
    "git branch -D old",
    "git branch new-branch",
    "git branch -f main HEAD~1",
    "git tag v1.0.0",
    "git tag -a v1 -m msg",
    "git diff --output=patch.diff",
    "git reflog expire --all",
    "git config user.name foo",
    "echo hi > a.txt",
    "rm -rf dist",
    "sed -i 's/a/b/' file",
    "sed -n '1,20p' file",
    "cat a.ts && touch b.ts",
    "git diff &",
    "ls $(pwd)",
    "find src -delete",
    "find src -exec rm {} \\;",
    "find . -fprint out.txt",
    "fd -x rm",
    "fd --exec rm",
    "sort -o out.txt in.txt",
    "sort --output=out.txt in.txt",
    "tree -o out.txt",
    "date -s '2026-01-01'",
    "hostname evil",
    "rg --pre sh pattern",
    "uniq in.txt out.txt",
    "xxd in.bin out.bin",
  ];
  for (const cmd of readonly) assert.equal(isReadonlyBash(cmd), true, cmd);
  for (const cmd of mutating) assert.equal(isReadonlyBash(cmd), false, cmd);
});

test("flash-only model matching and fail-closed activation", () => {
  const cfg = DEFAULT_CONFIG;
  assert.equal(isFlashModel("provider/deepseek-flash[1m]", cfg), true);
  assert.equal(isFlashModel("openrouter/deepseek/deepseek-v4.1-flash-1214", cfg), true);
  for (const m of [
    "deepseek-v4-pro",
    "deepseek-r1",
    "deepseek-reasoner",
    "gemini-3.8-flash",
    "claude-opus-5-6",
  ]) {
    assert.equal(isFlashModel(m, cfg), false, m);
  }
  assert.equal(shouldActivateModel("", cfg), false);
  assert.equal(shouldActivateModel("deepseek-flash", cfg), true);
  assert.equal(shouldActivateModel("deepseek-flash", { ...cfg, enabled: false }), false);
  assert.equal(shouldActivateModel("claude-opus-5-6", { ...cfg, apply_to_all_models: true }), false);
});

test("resolveModel priority: event > transcript > state > env", () => {
  assert.equal(
    resolveModel({
      event: "event-flash",
      transcript: "t",
      state: { model: "s", seen: {}, ro_streak: 0, blocked: 0, nudged: 0 },
      env: "e",
    }),
    "event-flash",
  );
  assert.equal(
    resolveModel({
      transcript: "t",
      state: { model: "s", seen: {}, ro_streak: 0, blocked: 0, nudged: 0 },
      env: "e",
    }),
    "t",
  );
  assert.equal(
    resolveModel({ state: { model: "s", seen: {}, ro_streak: 0, blocked: 0, nudged: 0 }, env: "e" }),
    "s",
  );
  assert.equal(resolveModel({ env: "e" }), "e");
  assert.equal(resolveModel({}), "");
});

test("readonly tool classification is configurable per harness", () => {
  const cfg = DEFAULT_CONFIG;
  assert.equal(isReadonlyCall("Read", { file_path: "a.ts" }, cfg), true);
  assert.equal(isReadonlyCall("read_file", { file_path: "a.ts" }, cfg), true);
  assert.equal(isReadonlyCall("Bash", { command: "git status" }, cfg), true);
  assert.equal(isReadonlyCall("Bash", { command: "pnpm test" }, cfg), false);
  assert.equal(isReadonlyCall("bash", { command: "ls" }, cfg), true);
  assert.equal(isReadonlyCall("Edit", { file_path: "a.ts" }, cfg), false);

  const custom = { ...cfg, readonly_tools: ["view"], bash_tools: ["run_shell"] };
  assert.equal(isReadonlyCall("view", { path: "a.ts" }, custom), true);
  assert.equal(isReadonlyCall("Read", { file_path: "a.ts" }, custom), false);
  assert.equal(isReadonlyCall("run_shell", { cmd: "ls -la" }, custom), true);
  assert.equal(isReadonlyCall("run_shell", { cmd: "rm -rf dist" }, custom), false);
});

test("only a supported model id may activate", () => {
  const cfg = { ...DEFAULT_CONFIG, apply_to_all_models: true, require_flash: false };
  assert.ok(shouldActivateModel("provider/deepseek-v4-flash", cfg));
  for (const id of ["", "not-deepseek-flash", "deepseek-flash/gpt", "deepseek-flash-pro", "gemini-flash"])
    assert.equal(shouldActivateModel(id, cfg), false);
});

test("domain keywords do not trigger coaching or persist evidence flags", async () => {
  const { handlePostToolUse, emptyState } = await import("../src/index.ts");
  const state = emptyState();
  const post = (toolResponse: unknown, failed = false) =>
    handlePostToolUse({
      config: DEFAULT_CONFIG,
      state,
      toolName: "Read",
      toolInput: { file_path: "example.ts" },
      toolResponse,
      failed,
    }).contexts;
  assert.deepEqual(post({ file: { content: "renderMarkdown(privateExample)" } }), []);
  assert.deepEqual(post("openUrl(href)", true), []);
  assert.deepEqual(post({ content: "openUrl(href)" }), []);
  assert.deepEqual(post("DOMPurify href"), []);
  assert.doesNotMatch(
    JSON.stringify(state),
    /privateExample|openUrl|saw_renderer|saw_link|link_evidence_sent/,
  );
});
