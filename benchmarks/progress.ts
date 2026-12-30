import { simpleSearch } from "./shell.ts";
import { createHash } from "node:crypto";
import { shellCommandOf } from "../src/core/readonly.ts";
import type { JsonObject } from "../src/core/types.ts";

const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 20);
type Sample = { scope: string; parts: string[]; weak: boolean };
export type Progress = { recent: Sample[]; since: number };

export function searchOutput(response: unknown): string | undefined {
  const r = (response ?? {}) as JsonObject;
  const text = typeof response === "string" ? response : r.stdout;
  if (
    r.interrupted ||
    r.truncated ||
    r.stderr ||
    r.isImage ||
    r.persistedOutputPath ||
    typeof text !== "string" ||
    text.length > 65536 ||
    !text.trim()
  )
    return;
  return text;
}

function summarize(tool: string, args: JsonObject, response: unknown, cwd: string) {
  const r = (response ?? {}) as JsonObject;
  const command = String(shellCommandOf(args));
  if (command) {
    const stdout = searchOutput(response);
    if (!stdout || !simpleSearch(command)) return;
    return { scope: hash(JSON.stringify([cwd, tool, command])), parts: [hash(stdout)] };
  }
  const search = /^(grep|glob)$/i.test(tool);
  const file = r.file as JsonObject | undefined;
  const scope = hash(JSON.stringify([cwd, tool, args.file_path ?? args.path, args.output_mode]));
  let rows: string[];
  if (search && Array.isArray(r.filenames) && !r.content && r.mode !== "content") {
    if (r.truncated || r.filenames.length > 128) return;
    if (!r.filenames.length && (r.numFiles !== 0 || r.totalMatches || r.totalFiles)) return;
    rows = r.filenames.filter((v): v is string => typeof v === "string");
  } else {
    const text = file?.content ?? r.content ?? response;
    if (typeof text !== "string" || text.length > 65536) return;
    if (search && (!text.trim() || /^No (?:matches|files) found\.?$/i.test(text.trim()))) {
      if (r.numLines || r.numFiles || r.totalLines) return;
      rows = [];
    } else {
      if (!text.trim()) return;
      const start = Number(file?.startLine ?? args.offset ?? 1);
      rows = text
        .split(/\r?\n/)
        .map((line, i) => (!search && line.trim() ? String(start + i) + ":" + line : line))
        .filter((line) => line.trim());
    }
  }
  // Compare only complete small sets. Large results still support exact matches.
  const parts = rows.length > 128 ? [hash(JSON.stringify(rows))] : [...new Set(rows.map(hash))];
  return { scope, parts };
}

/** Observe completed results only. No raw queries, paths or tool output in state. */
export function observeProgress(
  state: { progress?: Progress },
  tool: string,
  args: JsonObject,
  response: unknown,
  cwd = "",
  interval = 5,
): boolean {
  const sample = summarize(tool, args, response, cwd);
  if (!sample) {
    delete state.progress;
    return false;
  }
  state.progress ??= { recent: [], since: 0 };
  const p = state.progress;
  const known = new Set(p.recent.filter((s) => s.scope === sample.scope).flatMap((s) => s.parts));
  const weak = sample.parts.filter((part) => known.has(part)).length >= sample.parts.length * 0.8;
  p.recent.push({ ...sample, weak });
  if (p.recent.length > 10) p.recent.shift();
  p.since++;
  if (
    !weak ||
    p.since < interval ||
    p.recent.length < 5 ||
    p.recent.slice(-5).filter((s) => s.weak).length < 3
  )
    return false;
  p.since = 0;
  return true;
}
