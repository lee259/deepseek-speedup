import test from "node:test";
import assert from "node:assert/strict";
import { explore } from "../benchmarks/exploration.ts";

const user = JSON.stringify({ type: "user", message: { content: "task" } });
function message(id: string, name?: string, file = "a.ts", model = "deepseek-flash") {
  const block = name
    ? {
        type: "tool_use",
        name,
        id: name + file,
        input: { file_path: file, command: "cd src && sed -n 1p a.ts" },
      }
    : { type: "text", text: "done" };
  return JSON.stringify({
    type: "assistant",
    cwd: "/private",
    message: {
      id,
      model,
      content: [block],
      usage: { output_tokens: 7, output_tokens_details: { thinking_tokens: 3 } },
    },
  });
}
const result = (id: string, fail = false) =>
  JSON.stringify({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: id, content: "EXAMPLE_URI = true", is_error: fail }],
    },
  });
test("group split messages, count successful target reads and ignore duplicate calls", () => {
  const read = message("1", "Read");
  const [r] = explore([
    user,
    read,
    read,
    message("1", "Read", "b.ts"),
    result("Reada.ts"),
    result("Readb.ts"),
    message("2", "Edit"),
    result("Edita.ts"),
    message("3"),
  ]);
  assert.equal(r.multi, 1);
  assert.equal(r.tools, 3);
  assert.equal(r.thinking, 9);
  assert.equal(r.preThinking, 3);
  assert.equal(r.readFiles, 2);
  assert.equal(r.overlap, 1);
  assert.equal(r.evidenceAt, 1);
  assert.equal(r.afterEvidence, 1);
  assert.ok(!JSON.stringify(r).includes("a.ts"));
});
test("failed edits, non-source writes and late reads are excluded", () => {
  const [r] = explore([
    user,
    message("1", "Write", "d.md"),
    result("Writed.md"),
    message("2", "Edit"),
    result("Edita.ts", true),
    message("3", "Read"),
    message("4", "Write"),
    result("Reada.ts"),
    result("Writea.ts"),
    message("5"),
  ]);
  assert.equal(r.beforeWrite, 3);
  assert.equal(r.edited, 1);
  assert.equal(r.overlap, 0);
});
test("filter mixed models, unfinished work and missing usage", () => {
  const final = JSON.stringify({
    type: "assistant",
    message: { id: "2", model: "deepseek-flash", content: [{ type: "text", text: "end" }] },
  });
  const rows = explore([
    user,
    message("1", "Read", "x", "other"),
    final,
    user,
    message("1", "Read"),
    user,
    final,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].thinking, null);
});
test("adjacent shell prefixes indicate candidates only", () => {
  const [r] = explore([
    user,
    message("1", "Bash"),
    result("Basha.ts").replace("EXAMPLE_URI = true", "found b.ts"),
    message("2", "Bash", "b.ts").replace("1p a.ts", "1p b.ts"),
    message("3", "Edit"),
    result("Edita.ts"),
    message("4"),
  ]);
  assert.equal(r.adjacent, 1);
  assert.equal(r.comparable, 1);
  assert.equal(r.possibleLinks, 1);
  assert.equal(r.prefixThinking, 6);
});
test("unrelated output does not establish evidence", () => {
  const [r] = explore([
    user,
    message("1", "Read"),
    result("Reada.ts").replace("EXAMPLE_URI = true", "unrelated"),
    message("2", "Edit"),
    result("Edita.ts"),
    message("3"),
  ]);
  assert.equal(r.evidenceAt, null);
});
