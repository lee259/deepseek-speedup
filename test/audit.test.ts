import assert from "node:assert/strict";
import test from "node:test";
import { audit, adjacentRetries } from "../benchmarks/audit.ts";

function pair(id: string, name = "Read", startLine = 1, content = "a\nb\nc") {
  return [
    JSON.stringify({
      type: "assistant",
      message: {
        model: "deepseek-flash",
        content: [
          { type: "tool_use", id, name, input: { file_path: "/private/example", offset: startLine } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      toolUseResult: { file: { startLine, content } },
      message: { content: [{ type: "tool_result", tool_use_id: id, content }] },
    }),
  ];
}

test("contained lines count only when available before the request and unchanged", () => {
  const a = pair("a"),
    b = pair("b", "Read", 2, "b\nc");
  assert.equal(audit([...a, ...b]).covered, 1);
  assert.equal(audit([a[0], b[0], a[1], b[1]]).covered, 0);
  assert.equal(audit([...a, ...pair("w", "Edit"), ...b]).covered, 0);
  assert.equal(audit([...a, ...pair("c", "Read", 2, "changed")]).covered, 0);
  assert.ok(!JSON.stringify(audit([...a, ...b])).includes("/private"));
});

test("parallel requests, duplicated records and a new user turn do not count as retries", () => {
  const a = pair("a"),
    b = pair("b");
  assert.equal(adjacentRetries([...a, ...b]).otherSuccess, 1);
  assert.equal(adjacentRetries([...a, ...a]).otherSuccess, 0);
  assert.equal(adjacentRetries([a[0], b[0], a[1], b[1]]).otherSuccess, 0);
  assert.equal(
    adjacentRetries([...a, JSON.stringify({ type: "user", message: { content: "again" } }), ...b])
      .otherSuccess,
    0,
  );
});

test("waiting is distinct from rereading or repeating failures", () => {
  const r = adjacentRetries([...pair("a", "thread_wait"), ...pair("b", "thread_wait")]);
  assert.equal(r.wait, 1);
  assert.equal(r.otherSuccess, 0);
});

test("different empty searches can trigger adaptive without identical inputs", () => {
  const rows = Array.from({ length: 5 }, (_, i) => {
    const [request, response] = pair(String(i), "Grep", i);
    return [
      request,
      JSON.stringify({ ...JSON.parse(response), toolUseResult: { numFiles: 0, filenames: [] } }),
    ];
  }).flat();
  assert.equal(audit(rows).adaptive, 1);
  assert.equal(audit(rows).empty, 5);
  assert.equal(adjacentRetries(rows).otherSuccess, 0);
});
