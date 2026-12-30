// Offline only. Emit counts and local ordinals, never file names, queries or tool output.
import { createHash } from "node:crypto";
import { DEFAULT_CONFIG, makeSig, shouldActivateModel } from "../src/index.ts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { replay, type CompletedRead } from "./replay.ts";

type FileResult = {
  file?: { content?: unknown; startLine?: number };
  numFiles?: number;
  numLines?: number;
  content?: string;
  filenames?: string[];
};

export function audit(lines: Iterable<string>) {
  const windows: { request: number; fixed: boolean; adaptive: boolean; signals: string[] }[] = [];
  let structuredReads = 0;
  let epoch = -1,
    completed = 0,
    covered = 0,
    empty = 0;
  const history: { path: string; start: number; lines: string[]; position: number }[] = [];
  const recent: string[] = [];
  const result = replay(lines, undefined, (e: CompletedRead) => {
    if (epoch !== e.epoch) {
      recent.length = history.length = 0;
      epoch = e.epoch;
    }
    const r = e.response as FileResult;
    let signal = "+";
    if (
      e.tool === "Read" &&
      typeof e.input.file_path === "string" &&
      typeof r.file?.content === "string" &&
      r.file.content
    ) {
      structuredReads++;
      const start = Number(r.file.startLine ?? e.input.offset ?? 1);
      const text = r.file.content.replace(/\n$/, "").split("\n");
      // Require a prior return before this request, not just before this response.
      if (
        history.some(
          (h) =>
            h.position <= e.priorResults &&
            h.path === e.input.file_path &&
            start >= h.start &&
            text.every((line, i) => h.lines[start - h.start + i] === line),
        )
      ) {
        signal = "R";
        covered++;
      }
      history.push({ path: e.input.file_path, start, lines: text, position: completed + 1 });
    }
    if (
      ["Grep", "Glob"].includes(e.tool) &&
      ((r.numFiles === 0 && !r.numLines && !r.content && !r.filenames?.length) ||
        (typeof e.response === "string" && /^No (matches|files) found\.?$/i.test(e.response.trim())))
    ) {
      signal = "E";
      empty++;
    }
    recent.push(signal);
    if (recent.length > 5) recent.shift();
    if (e.adaptive || signal === "R" || (signal === "E" && recent.filter((s) => s === "E").length >= 3))
      windows.push({ request: e.request, fixed: e.fixed, adaptive: e.adaptive, signals: [...recent] });
    completed++;
  });
  return {
    flash: result.flash,
    reads: result.reads,
    successful: result.successful,
    failed: result.failed,
    unmatched: result.unmatched,
    fixed: result.strategies.fixed.alerts,
    adaptive: result.strategies.adaptive.alerts,
    structuredReads,
    covered,
    empty,
    windows,
  };
}

// A separate diagnostic, not an activation rule. Only count sequential retries
// after the previous response and without an intervening user instruction.
export function adjacentRetries(lines: Iterable<string>) {
  const counts = { permission: 0, otherFailure: 0, wait: 0, browser: 0, otherSuccess: 0 };
  const seen = new Set<string>();
  const digest = (v: string) => createHash("sha256").update(v).digest("hex");
  let prev: { id: string; key: string; tool: string; prior?: string; result?: string } | undefined;
  for (const line of lines) {
    if (!line.trim()) continue;
    let e: ReturnType<typeof JSON.parse>;
    try {
      e = JSON.parse(line);
    } catch {
      prev = undefined;
      continue;
    }
    if (!e || !["assistant", "user"].includes(e.type)) continue;
    const blocks = e.message?.content;
    if (e.type === "user" && (!Array.isArray(blocks) || !blocks.some((b) => b?.type === "tool_result"))) {
      prev = undefined;
      continue;
    }
    if (!Array.isArray(blocks)) continue;
    for (const b of blocks) {
      if (e.type === "assistant" && b?.type === "tool_use" && b.id && !seen.has(b.id)) {
        seen.add(b.id);
        if (!shouldActivateModel(e.message.model ?? "", DEFAULT_CONFIG)) {
          prev = undefined;
          continue;
        }
        const args = { ...b.input };
        if (b.name === "Bash") delete args.description;
        const key = digest(JSON.stringify([e.cwd, makeSig(b.name, args)]));
        const prior: string | undefined = prev?.key === key ? prev?.result : undefined;
        prev = { id: b.id, key, tool: b.name, prior };
      } else if (
        prev &&
        e.type === "user" &&
        b?.type === "tool_result" &&
        b.tool_use_id === prev.id &&
        !prev.result &&
        b.content != null
      ) {
        const text = JSON.stringify(b.content);
        prev.result = digest(JSON.stringify([!!b.is_error, text]));
        if (prev.result !== prev.prior) continue;
        if (b.is_error) {
          if (/requires approval|requested permissions/i.test(text)) counts.permission++;
          else counts.otherFailure++;
        } else if (/_wait$/.test(prev.tool)) counts.wait++;
        else if (/__browser_/.test(prev.tool)) counts.browser++;
        else counts.otherSuccess++;
      }
    }
  }
  return counts;
}

if (
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = process.argv[2];
  if (!root) throw Error("Usage: node benchmarks/audit.ts <projects-directory>");
  for (const [group, glob] of [
    ["main", "*/*.jsonl"],
    ["nested", "*/**/*.jsonl"],
  ]) {
    const files = fs
      .globSync(glob, { cwd: root })
      .filter((f) => group === "main" || f.split(path.sep).length > 2)
      .sort();
    for (const [index, f] of files.entries()) {
      const lines = fs.readFileSync(path.join(root, f), "utf8").split("\n");
      const r = audit(lines);
      if (r.flash) console.log(JSON.stringify({ group, index, ...r, retries: adjacentRetries(lines) }));
    }
  }
}
