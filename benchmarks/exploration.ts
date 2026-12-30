import { isReadonlyCall } from "./shell.ts";
// Local transcript analysis. Only emit numeric features; never include prompts, paths or tool bodies.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG, normalizeToolInput, shouldActivateModel } from "../src/index.ts";
import { uriEvidence } from "./replay.ts";

const prefixes = new Set(["grep", "rg", "sed", "find", "cat", "ls", "head", "tail"]);
// Local-only proxy for data dependence. Match source basenames, not entire commands.
function filenames(text: string) {
  return new Set(
    text.match(/[\w.-]+\.(?:[cm]?[jt]sx?|vue|svelte|css|s[ac]ss|less|html|py|go|rs|java|kt|swift)\b/gi) ?? [],
  );
}
type Call = {
  inputs?: Set<string>;
  outputs?: Set<string>;
  shell?: string;
  time: number;
  name: string;
  file?: string;
  read: boolean;
  success?: boolean;
  evidence?: boolean;
  returned?: number;
};
type Batch = {
  calls: Call[];
  text: boolean;
  output?: number;
  thinking?: number;
  cache?: number;
  end: number;
};
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
function usage(batches: Batch[], key: "output" | "thinking" | "cache") {
  return batches.every((b) => typeof b[key] === "number") ? sum(batches.map((b) => b[key]!)) : null;
}

function summarize(batches: Batch[], start: number) {
  const last = batches.at(-1);
  if (!last?.text || last.calls.length) return;
  const tools = batches.filter((b) => b.calls.length);
  const writes = (c: Call) => c.success && ["Edit", "Write"].includes(c.name) && c.file;
  const code = (c: Call) =>
    !!writes(c) &&
    /\.(?:[cm]?[jt]sx?|vue|svelte|css|s[ac]ss|less|html|py|go|rs|java|kt|swift)$/i.test(c.file!);
  const first = batches.findIndex((b) => b.calls.some(code));
  const pre = first < 0 ? batches : batches.slice(0, first);
  const preReads = pre.flatMap((b) => b.calls).filter((c) => c.read);
  const files = new Set(
    preReads
      .filter((c) => c.name === "Read" && c.success && c.file && (first < 0 || c.returned! < first + 1))
      .map((c) => c.file),
  );
  const edited = new Set(
    tools
      .flatMap((b) => b.calls)
      .filter(code)
      .map((c) => c.file),
  );
  const readOnly = pre.filter((b) => b.calls.length && b.calls.every((c) => c.read));
  const targetRead = pre.findIndex((b) =>
    b.calls.some((c) => c.name === "Read" && c.success && edited.has(c.file) && c.returned! <= first),
  );
  const byType: Record<string, Batch[]> = {
    readonly: [],
    shell: [],
    otherWrite: [],
    external: [],
    other: [],
    mixed: [],
  };
  for (const batch of pre) {
    const kinds = new Set(
      batch.calls.map((c) =>
        c.read
          ? "readonly"
          : c.name === "Bash"
            ? "shell"
            : ["Edit", "Write"].includes(c.name)
              ? "otherWrite"
              : c.name.startsWith("mcp__")
                ? "external"
                : "other",
      ),
    );
    byType[kinds.size > 1 ? "mixed" : ([...kinds][0] ?? "other")].push(batch);
  }
  const shellTypes: Record<string, Batch[]> = {};
  for (const batch of byType.shell) {
    const categories = new Set(batch.calls.map((c) => c.shell!));
    const key = categories.size === 1 ? [...categories][0] : "mixed";
    shellTypes[key] ??= [];
    shellTypes[key].push(batch);
  }
  const candidates = byType.shell.filter((b) => b.calls.every((c) => prefixes.has(c.shell!)));
  const adjacent = pre
    .map((b, i) => ({ b, i }))
    .filter(
      ({ b, i }) =>
        i > 0 &&
        b.calls.length === 1 &&
        pre[i - 1].calls.length === 1 &&
        [b, pre[i - 1]].every(
          (t) => t.calls[0].name === "Bash" && !t.calls[0].read && prefixes.has(t.calls[0].shell!),
        ),
    );
  const comparable = adjacent.filter(({ b, i }) => {
    const prev = pre[i - 1].calls[0];
    return prev.success && prev.returned === i && prev.outputs && b.calls[0].inputs?.size;
  });
  const links = comparable.filter(({ b, i }) => {
    const prev = pre[i - 1].calls[0];
    return [...b.calls[0].inputs!].some((name) => prev.outputs!.has(name) && !prev.inputs?.has(name));
  });
  const firstMs = first >= 0 ? batches[first].calls.find(code)!.time - start : null;
  const evidence = tools
    .flatMap((b) => b.calls)
    .filter((c) => c.evidence)
    .map((c) => c.returned!);
  const at = evidence.length ? Math.min(...evidence) : null;
  return {
    comparable: comparable.length,
    possibleLinks: links.length,
    prefixBatches: candidates.length,
    prefixThinking: usage(candidates, "thinking"),
    prefixSingles: candidates.filter((b) => b.calls.length === 1).length,
    adjacent: adjacent.length,
    shellBreakdown:
      first < 0
        ? null
        : Object.fromEntries(
            Object.entries(shellTypes).map(([k, list]) => [
              k,
              { batches: list.length, thinking: usage(list, "thinking") },
            ]),
          ),
    preBreakdown:
      first < 0
        ? null
        : Object.fromEntries(
            Object.entries(byType).map(([k, list]) => [
              k,
              { batches: list.length, thinking: usage(list, "thinking") },
            ]),
          ),
    messages: batches.length,
    tools: sum(tools.map((b) => b.calls.length)),
    toolBatches: tools.length,
    multi: tools.filter((b) => b.calls.length > 1).length,
    beforeWrite: first < 0 ? null : first,
    readCalls: preReads.length,
    readFiles: files.size,
    edited: edited.size,
    overlap: [...files].filter((f) => edited.has(f)).length,
    output: usage(batches, "output"),
    thinking: usage(batches, "thinking"),
    cache: usage(batches, "cache"),
    readOnlyBatches: readOnly.length,
    readOnlyMulti: readOnly.filter((b) => b.calls.length > 1).length,
    readOnlyThinking: usage(readOnly, "thinking"),
    firstTarget: targetRead < 0 ? null : targetRead + 1,
    preSpanMs: firstMs !== null && firstMs > 0 ? firstMs : null,
    preThinking: first < 0 ? null : usage(pre, "thinking"),
    finalThinking: last.thinking ?? null,
    evidenceAt: at,
    afterEvidence: at === null ? null : batches.slice(at).filter((b) => b.calls.length).length,
    spanMs: last.end > start ? last.end - start : null,
  };
}
export function explore(lines: Iterable<string>) {
  const rows: NonNullable<ReturnType<typeof summarize>>[] = [];
  const groups = new Map<string, Batch>();
  const calls = new Map<string, Call>();
  let start = NaN,
    valid = false;
  function close() {
    const row = valid && summarize([...groups.values()], start);
    if (row) rows.push(row);
    groups.clear();
    calls.clear();
  }
  for (const line of lines) {
    if (!line.trim()) continue;
    let e: ReturnType<typeof JSON.parse>;
    try {
      e = JSON.parse(line);
    } catch {
      valid = false;
      continue;
    }
    const m = e?.message;
    if (!m) continue;
    const parts = Array.isArray(m.content) ? m.content : [];
    if (e.type === "user") {
      const results = parts.filter((b: { type: string }) => b?.type === "tool_result");
      if (
        !results.length &&
        !e.isMeta &&
        (typeof m.content === "string" || parts.some((b: { type: string }) => b.type === "text"))
      ) {
        close();
        valid = true;
        start = Date.parse(e.timestamp);
      }
      for (const b of results) {
        const c = calls.get(b.tool_use_id);
        if (!c || c.returned !== undefined) continue;
        c.returned = groups.size;
        c.success = !b.is_error && b.content != null;
        if (c.shell && prefixes.has(c.shell) && typeof b.content === "string")
          c.outputs = filenames(b.content);
        c.evidence =
          c.success &&
          c.read &&
          uriEvidence.test(typeof b.content === "string" ? b.content : JSON.stringify(b.content));
      }
    } else if (valid && e.type === "assistant") {
      if (!m.id || !shouldActivateModel(m.model ?? "", DEFAULT_CONFIG)) {
        valid = false;
        continue;
      }
      const batch: Batch = groups.get(m.id) ?? { calls: [], text: false, end: NaN };
      groups.set(m.id, batch);
      batch.end = Date.parse(e.timestamp);
      const u = m.usage;
      if (typeof u?.output_tokens === "number" && u.output_tokens >= (batch.output ?? 0)) {
        batch.output = u.output_tokens;
        batch.thinking = u.output_tokens_details?.thinking_tokens;
        batch.cache = u.cache_read_input_tokens;
      }
      for (const b of parts) {
        if (b.type === "text" && b.text?.trim()) batch.text = true;
        if (b.type !== "tool_use" || !b.id || calls.has(b.id)) continue;
        const args = normalizeToolInput(b.input, e.cwd);
        const c: Call = {
          time: batch.end,
          name: b.name,
          read: isReadonlyCall(b.name, args, DEFAULT_CONFIG),
          file: typeof args.file_path === "string" ? args.file_path : undefined,
        };
        if (c.name === "Bash") {
          // Descriptive prefix only. Never use this parsing for tool permissions.
          const head = String(args.command ?? "")
            .trim()
            .replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;|\n)\s*/, "")
            .split(/\s+/)[0];
          c.shell = [
            "git",
            "sed",
            "cat",
            "rg",
            "grep",
            "ls",
            "find",
            "cd",
            "node",
            "python3",
            "pnpm",
            "npm",
            "bun",
            "sh",
            "bash",
            "curl",
            "head",
            "tail",
            "echo",
            "sf",
            "jq",
          ].includes(head)
            ? head
            : "other";
        }
        if (c.shell && prefixes.has(c.shell)) c.inputs = filenames(String(args.command ?? ""));
        calls.set(b.id, c);
        batch.calls.push(c);
      }
    }
  }
  close();
  return rows;
}

if (
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [root, list] = process.argv.slice(2);
  if (!root) throw Error("Usage: node benchmarks/exploration.ts <projects-dir> [ordered-case-paths.txt]");
  const parse = (file: string) => explore(fs.readFileSync(file, "utf8").split("\n"));
  const development: ReturnType<typeof explore> = [];
  let sessions = 0;
  for (const f of fs.globSync("*/*.jsonl", { cwd: root }).sort()) {
    const edits = parse(path.join(root, f)).filter((r) => r.edited);
    if (edits.length) sessions++;
    development.push(...edits);
  }
  const cases = list
    ? fs
        .readFileSync(list, "utf8")
        .trim()
        .split(/\r?\n/)
        .map((f) => {
          const rows = parse(f);
          if (rows.length !== 1)
            throw Error("Expected one completed Flash response per case, got " + rows.length);
          return rows[0];
        })
    : [];
  const totals = (rows: typeof development) => {
    const total = (get: (r: (typeof rows)[number]) => number | null) => {
      const values = rows.map(get);
      return values.every((v): v is number => v !== null) ? sum(values) : null;
    };
    const median = (values: number[]) => {
      values.sort((a, b) => a - b);
      const mid = Math.floor(values.length / 2);
      return !values.length ? null : (values[mid] + values[values.length - 1 - mid]) / 2;
    };
    return {
      count: rows.length,
      medianBeforeWrite: median(rows.map((r) => r.beforeWrite!)),
      medianFirstWriteMs: median(rows.flatMap((r) => r.preSpanMs ?? [])),
      medianTargetGap: median(rows.flatMap((r) => (r.firstTarget ? [r.beforeWrite! - r.firstTarget] : []))),
      beforeWrite: total((r) => r.beforeWrite),
      readCalls: total((r) => r.readCalls),
      readFiles: total((r) => r.readFiles),
      edited: total((r) => r.edited),
      overlap: total((r) => r.overlap),
      withOverlap: rows.filter((r) => r.overlap).length,
      thinking: total((r) => r.thinking),
      preThinking: total((r) => r.preThinking),
      readOnlyBatches: total((r) => r.readOnlyBatches),
      readOnlyMulti: total((r) => r.readOnlyMulti),
      readOnlyThinking: total((r) => r.readOnlyThinking),
      shell: total((r) => r.preBreakdown!.shell.batches),
      shellThinking: total((r) => r.preBreakdown!.shell.thinking),
      prefixBatches: total((r) => r.prefixBatches),
      prefixThinking: total((r) => r.prefixThinking),
      prefixSingles: total((r) => r.prefixSingles),
      adjacent: total((r) => r.adjacent),
      comparable: total((r) => r.comparable),
      possibleLinks: total((r) => r.possibleLinks),
      withAdjacent: rows.filter((r) => r.adjacent).length,
    };
  };
  console.log(
    JSON.stringify(
      {
        sessions,
        development: totals(development),
        fivePlus: totals(development.filter((r) => r.readCalls >= 5)),
        cases: cases.map(
          ({ output, thinking, messages, toolBatches, multi, readFiles, evidenceAt, afterEvidence }) => ({
            output,
            thinking,
            messages,
            toolBatches,
            multi,
            readFiles,
            evidenceAt,
            afterEvidence,
          }),
        ),
      },
      null,
      2,
    ),
  );
}
