import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import test, { type TestContext } from "node:test";
import { loadState, statePathFor, withSession } from "../src/core/state.ts";

function session(t: TestContext) {
  const id = randomUUID();
  t.after(() => fs.rmSync(statePathFor(id), { force: true }));
  return id;
}

test("retry a rename collision even if the winner already released the lock", (t) => {
  const id = session(t);
  const lock = statePathFor(id) + ".lock";
  const rename = fs.renameSync;
  let collided = false;
  t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (to === lock && !collided) {
      collided = true;
      throw Object.assign(new Error("competing rename"), { code: "ENOTEMPTY" });
    }
    return rename(from, to);
  });
  assert.equal(
    withSession(id, () => 42),
    42,
  );
  assert.ok(collided);
});

test(
  "12 processes preserve every update across a slow holder and repeated contention",
  { timeout: 30000 },
  async (t) => {
    const id = session(t);
    const workers = 12;
    const rounds = 25;
    const source = `
    import { withSession } from "./src/core/state.ts";
    const [id, worker, rounds] = process.argv.slice(1);
    process.stdin.once("data", () => {
      for (let i = 0; i < Number(rounds); i++) {
        withSession(id, state => {
          state.ro_streak++;
          state.seen[worker + ":" + i] = "ok";
        });
      }
    });
    console.log("ready");
  `;
    const children = Array.from({ length: workers }, (_, i) =>
      spawn(process.execPath, ["--input-type=module", "-e", source, id, String(i), String(rounds)], {
        stdio: ["pipe", "pipe", "inherit"],
      }),
    );
    t.after(() => {
      for (const child of children) if (child.exitCode === null) child.kill();
    });
    const exits = children.map((child) => once(child, "close"));
    await Promise.all(children.map((child) => once(child.stdout, "data")));
    withSession(id, () => {
      for (const child of children) child.stdin.end("start");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 180);
    });
    for (const [code] of await Promise.all(exits)) assert.equal(code, 0);
    const state = loadState(id);
    assert.equal(state.ro_streak, workers * rounds);
    for (let w = 0; w < workers; w++) {
      for (let i = 0; i < rounds; i++) assert.equal(state.seen[w + ":" + i], "ok");
    }
    assert.ok(!fs.existsSync(statePathFor(id) + ".lock"));
  },
);
