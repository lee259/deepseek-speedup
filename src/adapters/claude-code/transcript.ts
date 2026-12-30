import fs from "node:fs";
import type { JsonObject, SessionState } from "../../core/types.ts";

/** Read the tail of a file and return the parsed JSON lines (skipping a possibly truncated first line). */
function* readTailEvents(filePath: string, tailBytes: number): Generator<JsonObject> {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) return;
  } catch {
    return;
  }
  const offset = Math.max(0, stat.size - tailBytes);
  let data: string;
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(stat.size - offset);
      fs.readSync(fd, buf, 0, buf.length, offset);
      data = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return;
  }
  let lines = data.split("\n");
  if (offset > 0 && lines.length > 0) {
    // First line may be truncated
    lines = lines.slice(1);
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) continue;
    try {
      const ev = JSON.parse(line);
      if (ev && typeof ev === "object" && !Array.isArray(ev)) yield ev;
    } catch {
      // ignore malformed line
    }
  }
}

export function detectModelFromTranscript(transcriptPath: unknown): string {
  if (typeof transcriptPath !== "string" || !transcriptPath) return "";
  for (const ev of readTailEvents(transcriptPath, 256 * 1024)) {
    if (ev.type !== "assistant" || !ev.message || typeof ev.message !== "object") continue;
    const model = (ev.message as JsonObject).model;
    if (typeof model === "string" && model.trim()) return model.trim();
  }
  return "";
}

/** Incrementally count distinct assistant API turns from the Claude Code transcript jsonl. */
export function updateTranscriptTurns(transcriptPath: unknown, state: SessionState): number {
  state.turn_ids ??= [];
  const ids = state.turn_ids;
  if (typeof transcriptPath !== "string" || !transcriptPath) return ids.length;
  let size: number;
  try {
    size = fs.statSync(transcriptPath).size;
  } catch {
    return ids.length;
  }
  let offset = Number(state.transcript_offset ?? 0);
  if (size < offset) {
    offset = 0;
    state.turn_ids = [];
  }
  if (size === offset) return (state.turn_ids ?? []).length;
  let chunk: Buffer;
  try {
    const fd = fs.openSync(transcriptPath, "r");
    try {
      chunk = Buffer.alloc(size - offset);
      fs.readSync(fd, chunk, 0, chunk.length, offset);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return (state.turn_ids ?? []).length;
  }
  const lastNl = chunk.lastIndexOf(0x0a);
  if (lastNl === -1) return (state.turn_ids ?? []).length;
  const consumed = chunk.subarray(0, lastNl + 1);
  state.transcript_offset = offset + consumed.length;
  state.turn_ids ??= [];
  const currentIds = state.turn_ids;
  const seen = new Set(currentIds);
  for (const raw of consumed.toString("utf8").split("\n")) {
    if (!raw.trim()) continue;
    let ev: JsonObject;
    try {
      ev = JSON.parse(raw);
    } catch {
      continue;
    }
    if (ev.type === "assistant" && ev.message && typeof ev.message === "object") {
      const mid = (ev.message as JsonObject).id;
      if (typeof mid === "string" && mid && !seen.has(mid)) {
        seen.add(mid);
        currentIds.push(mid);
      }
    }
  }
  return currentIds.length;
}
