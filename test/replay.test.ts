import test from "node:test";
import assert from "node:assert/strict";
import { replay } from "../benchmarks/replay.ts";

function pair(id: number, pattern: string, content: string, error = false, model = "deepseek-flash") {
  return [
    JSON.stringify({
      type: "assistant",
      message: {
        id: String(id),
        model,
        content: [{ type: "tool_use", id: String(id), name: "Grep", input: { pattern } }],
      },
    }),
    JSON.stringify({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: String(id), content, is_error: error }] },
    }),
  ];
}

test("future results never affect a pre-call alert", () => {
  const rows = Array.from({ length: 5 }, (_, i) => pair(i, String(i), "value" + i)).flat();
  const r = replay(rows, /value4/);
  assert.equal(r.strategies.fixed.beforeEvidence, 1);
  assert.equal(r.strategies.repeat.alerts, 0);
  assert.equal(r.strategies.progress.alerts, 0);
  assert.equal(r.strategies.off.alerts, 0);
});

test("repeat and progress policies fire on a known loop, not on failed or duplicate events", () => {
  const rows = Array.from({ length: 6 }, (_, i) => pair(i, "same", "same")).flat();
  const r = replay(
    [
      ...rows,
      ...rows,
      ...pair(7, "different", "marker", true),
      ...pair(8, "other", "marker", false, "<synthetic>"),
      "{partial",
    ],
    /marker/,
  );
  assert.equal(r.reads, 7);
  assert.equal(r.failed, 1);
  assert.equal(r.malformed, 1);
  assert.equal(r.strategies.progress.alerts, 1);
  assert.equal(r.strategies.repeat.alerts, 1);
  assert.equal(r.strategies.fixed.beforeEvidence, null);
  assert.equal(r.evidenceReturned, false);
});

test("different queries returning identical results trigger only the result-based candidate", () => {
  const r = replay(Array.from({ length: 6 }, (_, i) => pair(i, String(i), "duplicate")).flat());
  assert.equal(r.strategies.progress.alerts, 1);
  assert.equal(r.strategies.repeat.alerts, 0);
});
