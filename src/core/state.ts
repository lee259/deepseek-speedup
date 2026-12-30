import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SessionState } from "./types.ts";

export function statePathFor(sessionId: string): string {
  const safeSid = createHash("sha256").update(sessionId).digest("hex");
  return path.join(os.tmpdir(), `deepseek_speedup_${safeSid}.json`);
}

export function emptyState(): SessionState {
  return { seen: {}, ro_streak: 0, blocked: 0, nudged: 0 };
}

export function loadState(sessionId: string): SessionState {
  const p = statePathFor(sessionId);
  if (fs.existsSync(p)) {
    try {
      const data = JSON.parse(fs.readFileSync(p, "utf8"));
      if (data && typeof data === "object" && !Array.isArray(data)) {
        return { ...emptyState(), ...data };
      }
    } catch {
      // ignore malformed state
    }
  }
  return emptyState();
}

export function saveState(sessionId: string, state: SessionState): void {
  const target = statePathFor(sessionId);
  const temp = target + "." + randomUUID();
  fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
  fs.renameSync(temp, target);
}

// Remove only the marker we inspected. A competing owner's nonempty directory
// cannot be removed by rmdir. Never reclaim a live lock based on age alone.
function recover(lock: string): boolean {
  try {
    const files = fs.readdirSync(lock);
    if (files.length === 0) {
      // Legacy lock or a process that died before publishing its marker.
      if (Date.now() - fs.statSync(lock).mtimeMs < 5000) return false;
    } else {
      const owner = /^(\d+)-[0-9a-f-]{36}$/.exec(files[0]);
      if (files.length !== 1 || !owner) return false;
      try {
        process.kill(Number(owner[1]), 0);
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false;
      }
      fs.unlinkSync(path.join(lock, files[0]));
    }
    fs.rmdirSync(lock);
    return true;
  } catch {
    return false;
  }
}

function acquire(lock: string): string | undefined {
  // Publish a populated directory atomically so recovery never sees a new
  // owner as an empty legacy lock. Only the creator removes its own marker.
  const token = process.pid + "-" + randomUUID();
  const staging = lock + "." + token;
  // Leave headroom for the host's 3s hook timeout even under contention.
  const deadline = performance.now() + 750;
  try {
    fs.mkdirSync(staging, { mode: 0o700 });
    fs.writeFileSync(path.join(staging, token), "", { flag: "wx", mode: 0o600 });
    const wait = new Int32Array(new SharedArrayBuffer(4));
    do {
      if (!fs.existsSync(lock) || recover(lock)) {
        try {
          fs.renameSync(staging, lock);
          return token;
        } catch (error) {
          // The winner may already have released the lock. Its current
          // existence tells us nothing about why rename failed.
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "ENOTEMPTY" && code !== "EEXIST") return;
        }
      }
      Atomics.wait(wait, 0, 0, 1 + Math.floor(Math.random() * 5));
    } while (performance.now() < deadline);
  } catch {
    // Read-only temp directories must not prevent the host from running.
  } finally {
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
  }
}

export function withSession<T>(sid: string, run: (state: SessionState) => T): T | undefined {
  const lock = statePathFor(sid) + ".lock";
  const token = acquire(lock);
  if (!token) return;
  try {
    const state = loadState(sid);
    const before = JSON.stringify(state);
    const result = run(state);
    if (JSON.stringify(state) !== before) saveState(sid, state);
    return result;
  } finally {
    // Never leave an empty directory at the shared lock path: another
    // rename could replace it before rmdir and leave us deleting a new lock.
    const released = lock + "." + token;
    fs.renameSync(lock, released);
    fs.unlinkSync(path.join(released, token));
    fs.rmdirSync(released);
  }
}
