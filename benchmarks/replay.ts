import { isReadonlyCall } from "./shell.ts";
import { observeProgress } from "./progress.ts";
import type { Progress } from "./progress.ts";
import type { JsonObject } from "../src/core/types.ts";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG, shouldActivateModel, normalizeToolInput, makeSig } from "../src/index.ts";

export const uriEvidence = /EXAMPLE_URI = true/;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
type Block = {
  type: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};
type Event = {
  toolUseResult?: unknown;
  type: string;
  cwd?: string;
  message?: { model?: string; id?: string; content?: Block[] | string };
};
const strategies = ["fixed", "repeat", "progress", "adaptive", "off"] as const;
type Strategy = (typeof strategies)[number];

export type CompletedRead = {
  epoch: number;
  tool: string;
  input: JsonObject;
  response: unknown;
  request: number;
  priorResults: number;
  fixed: boolean;
  adaptive: boolean;
};

export function replay(lines: Iterable<string>, evidence?: RegExp, onRead?: (event: CompletedRead) => void) {
  const ids = new Set<string>(),
    flash = new Set<string>(),
    calls = new Set<string>();
  const state: { progress?: Progress } = {};
  const pending = new Map<
    string,
    {
      key: string;
      epoch: number;
      tool: string;
      input: JsonObject;
      cwd?: string;
      repeated: boolean;
      request: number;
      priorResults: number;
      fixed: boolean;
    }
  >();
  let epoch = 0,
    streak = 0,
    reads = 0,
    failed = 0,
    successful = 0,
    malformed = 0;
  let recent: { key: string; result: string; duplicate: boolean }[] = [];
  const counters = Object.fromEntries(
    strategies.map((k) => [k, { alerts: 0, beforeEvidence: 0, onRepeatedInput: 0 }]),
  ) as Record<Strategy, { alerts: number; beforeEvidence: number; onRepeatedInput: number }>;
  let evidenceReturned = false;
  const last = { fixed: 0, repeat: 0, progress: 0, adaptive: 0, off: 0 };
  function reset() {
    epoch++;
    streak = 0;
    recent = [];
    pending.clear();
    delete state.progress;
  }
  for (const line of lines) {
    if (!line.trim()) continue;
    let event: Event;
    try {
      event = JSON.parse(line);
    } catch {
      malformed++;
      continue;
    }
    const m = event?.message;
    if (!m) continue;
    const blocks = Array.isArray(m.content) ? m.content : [];
    if (event.type === "assistant") {
      if (m.id) ids.add(m.id);
      if (!shouldActivateModel(m.model ?? "", DEFAULT_CONFIG)) {
        if (blocks.some((b) => b.type === "tool_use")) reset();
        continue;
      }
      if (m.id) flash.add(m.id);
      for (const b of blocks) {
        if (b.type !== "tool_use" || !b.id || !b.name || calls.has(b.id)) continue;
        calls.add(b.id);
        const input = normalizeToolInput(b.input, event.cwd ?? "/");
        if (!isReadonlyCall(b.name, input, DEFAULT_CONFIG)) {
          reset();
          continue;
        }
        const key = digest(JSON.stringify([event.cwd, makeSig(b.name, input)]));
        reads++;
        streak++;
        // Only completed results preceding this request may influence an alert.
        const repeated = recent.some((v) => v.key === key);
        pending.set(b.id, {
          key,
          epoch,
          tool: b.name,
          input,
          cwd: event.cwd,
          repeated,
          request: reads,
          priorResults: successful,
          fixed: streak % 5 === 0,
        });
        const window = recent.slice(-5);
        const stalled = window.length === 5 && window.filter((v) => v.duplicate).length >= 3;
        const fire = {
          fixed: streak % 5 === 0,
          repeat: repeated,
          progress: stalled,
          adaptive: false,
          off: false,
        };
        for (const k of strategies) {
          if (!fire[k] || (k !== "fixed" && last[k] && reads - last[k] < 5)) continue;
          last[k] = reads;
          counters[k].alerts++;
          if (repeated) counters[k].onRepeatedInput++;
          if (evidence && !evidenceReturned) counters[k].beforeEvidence++;
        }
      }
    } else if (event.type === "user") {
      for (const b of blocks) {
        if (b.type !== "tool_result" || !b.tool_use_id) continue;
        const entry = pending.get(b.tool_use_id);
        if (!entry || entry.epoch !== epoch) continue;
        pending.delete(b.tool_use_id);
        if (b.is_error) {
          failed++;
          continue;
        }
        if (b.content == null) continue;
        const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
        if (evidence) {
          evidence.lastIndex = 0;
          if (evidence.test(text)) evidenceReturned = true;
        }
        const response = blocks.length === 1 ? (event.toolUseResult ?? b.content) : b.content;
        const adaptive = observeProgress(state, entry.tool, entry.input, response, entry.cwd);
        onRead?.({ ...entry, response, adaptive });
        if (adaptive) {
          counters.adaptive.alerts++;
          if (entry.repeated) counters.adaptive.onRepeatedInput++;
          if (evidence && !evidenceReturned) counters.adaptive.beforeEvidence++;
        }
        const result = digest(text);
        const duplicate = recent.some((v) => v.result === result);
        recent.push({ key: entry.key, result, duplicate });
        if (recent.length > 10) recent.shift();
        successful++;
      }
    }
  }
  return {
    messages: ids.size,
    flash: flash.size,
    calls: calls.size,
    reads,
    successful,
    failed,
    unmatched: reads - successful - failed,
    malformed,
    evidenceReturned: evidence ? evidenceReturned : null,
    strategies: Object.fromEntries(
      strategies.map((k) => [
        k,
        { ...counters[k], beforeEvidence: evidenceReturned ? counters[k].beforeEvidence : null },
      ]),
    ),
  };
}

if (
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const evidence = args[0] === "--uri" ? uriEvidence : undefined;
  if (evidence) args.shift();
  if (!args.length) throw Error("Usage: node benchmarks/replay.ts [--uri] session.jsonl ...");
  console.log(
    JSON.stringify(
      args.map((f) => replay(fs.readFileSync(f, "utf8").split("\n"), evidence)),
      null,
      2,
    ),
  );
}
