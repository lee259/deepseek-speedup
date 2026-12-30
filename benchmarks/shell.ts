// Historical replay only. Live hooks never infer side effects from shell syntax.
import path from "node:path";
import type { JsonObject, SpeedupConfig } from "../src/core/types.ts";
import { isReadonlyTool, isShellTool, shellCommandOf } from "../src/core/readonly.ts";
// 保守的只读命令白名单：任一命令段不在白名单、含重定向/命令替换/后台执行都会判为写操作
const READONLY_COMMANDS = new Set(
  (
    "ls pwd cat head tail less more wc stat file " +
    "du df tree nl cut tr sort uniq grep egrep " +
    "fgrep rg ag ack find fd which whereis type echo " +
    "printf date uname whoami id hostname env printenv basename dirname " +
    "realpath readlink diff cmp comm jq md5 md5sum shasum sha1sum " +
    "sha256sum xxd od hexdump column rev true false test cd"
  ).split(" "),
);

const GIT_READONLY_SUBCOMMANDS = new Set(
  (
    "status diff log show rev-parse ls-files blame grep cat-file describe " +
    "shortlog reflog branch tag remote stash config worktree ls-tree name-rev " +
    "merge-base diff-tree diff-files cherry count-objects rev-list for-each-ref"
  ).split(" "),
);

function stripEnvAssignments(tokens: string[]): string[] {
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
  return tokens.slice(i);
}

function shellSplit(input: string): string[] | null {
  const tokens: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === "\\" && i + 1 < input.length) {
        cur += input[++i];
      } else {
        cur += ch;
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = "";
        hasToken = false;
      }
    } else if (ch === "\\" && i + 1 < input.length) {
      cur += input[++i];
      hasToken = true;
    } else {
      cur += ch;
      hasToken = true;
    }
  }
  if (quote) return null;
  if (hasToken) tokens.push(cur);
  return tokens;
}

/** Count positional (non-option) arguments; values consumed by options are skipped. */
function positionalArgs(args: string[], valueFlags: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("-")) {
      if (valueFlags.includes(a)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

function gitIsReadonly(args: string[]): boolean {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) {
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(args[i])) {
      i += 2;
      continue;
    }
    i++;
  }
  if (i >= args.length) return false;
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (!GIT_READONLY_SUBCOMMANDS.has(sub)) return false;
  // `git diff --output=file` / `git log --output file` write to disk
  if (rest.some((a) => a === "--output" || a.startsWith("--output="))) return false;
  if (sub === "branch") {
    if (
      rest.some((a) =>
        [
          "-d",
          "-D",
          "-m",
          "-M",
          "-c",
          "-C",
          "-f",
          "--force",
          "--delete",
          "--move",
          "--copy",
          "-u",
          "--set-upstream-to",
          "--unset-upstream",
          "--edit-description",
        ].includes(a),
      )
    ) {
      return false;
    }
    // `git branch foo` creates a branch; only no-positional (or -l/--list) forms are read-only
    const positional = positionalArgs(rest, [
      "--contains",
      "--no-contains",
      "--merged",
      "--no-merged",
      "--points-at",
      "--sort",
      "--format",
    ]);
    const listing = rest.some((a) => ["-l", "--list"].includes(a));
    if (positional.length > 0 && !listing) return false;
  }
  if (sub === "tag") {
    const listing = rest.length === 0 || rest.some((a) => ["-l", "--list"].includes(a));
    if (!listing) return false;
    if (
      rest.some((a) =>
        ["-d", "-a", "-s", "-m", "-f", "--delete", "--annotate", "--sign", "--message", "--force"].includes(
          a,
        ),
      )
    ) {
      return false;
    }
  }
  if (sub === "config") {
    if (!rest.some((a) => ["--get", "--get-all", "--get-regexp", "--list", "-l"].includes(a))) {
      return false;
    }
  }
  if (sub === "reflog") {
    // `git reflog` / `git reflog show` read; `expire` / `delete` mutate
    if (rest.length > 0 && !["show"].includes(rest[0]) && !rest[0].startsWith("-")) return false;
  }
  if (sub === "stash" && !(rest.length > 0 && ["list", "show"].includes(rest[0]))) return false;
  if (sub === "remote" && rest.length > 0 && !["-v", "--verbose", "show", "get-url"].includes(rest[0])) {
    return false;
  }
  if (sub === "worktree" && !(rest.length > 0 && rest[0] === "list")) return false;
  return true;
}

/** Per-command guards: a whitelisted binary can still mutate when given side-effecting flags/args. */
function commandIsReadonly(head: string, args: string[]): boolean {
  switch (head) {
    case "find":
      // -exec/-ok run arbitrary commands; -delete/-fprint* write
      if (
        args.some((a) =>
          [
            "-delete",
            "-exec",
            "-execdir",
            "-ok",
            "-okdir",
            "-fprint",
            "-fprint0",
            "-fprintf",
            "-fls",
          ].includes(a),
        )
      ) {
        return false;
      }
      return true;
    case "fd":
      if (args.some((a) => ["-x", "-X", "--exec", "--exec-batch"].includes(a))) return false;
      return true;
    case "sort": {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "-o" || a === "--output" || a === "--compress-program") return false;
        if (a.startsWith("--output=") || a.startsWith("--compress-program=")) return false;
        if (/^-[^-]*o/.test(a)) return false; // -oFILE / -uoFILE
      }
      return true;
    }
    case "tree":
      // `tree -o file` writes output to a file
      if (args.some((a) => a === "-o" || a.startsWith("--output"))) return false;
      return true;
    case "date":
      if (args.some((a) => a === "-s" || a === "--set" || a.startsWith("--set="))) return false;
      return true;
    case "hostname":
      // `hostname newname` sets the hostname
      return positionalArgs(args, []).length === 0;
    case "rg":
      if (args.some((a) => a === "--pre" || a.startsWith("--pre="))) return false;
      return true;
    case "uniq":
      // `uniq in out` writes `out`
      return (
        positionalArgs(args, ["-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"]).length <= 1
      );
    case "xxd":
      // `xxd in out` writes `out`
      return positionalArgs(args, ["-c", "-g", "-l", "-s", "-o", "-n"]).length <= 1;
    default:
      return true;
  }
}

/** Conservative check whether a Bash command is read-only (no state mutation). */
export function isReadonlyBash(command: unknown): boolean {
  if (typeof command !== "string") return false;
  const cmd = command.trim();
  if (!cmd) return false;
  if ([">", "<(", "$(", "`"].some((tok) => cmd.includes(tok))) return false;
  if (/(?<![&>])&(?![&>])/.test(cmd)) return false;
  const segments = cmd
    .split(/\s*(?:&&|\|\||;|\||\n)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return false;
  for (const seg of segments) {
    const parsed = shellSplit(seg);
    if (!parsed) return false;
    const tokens = stripEnvAssignments(parsed);
    if (tokens.length === 0) continue;
    const head = path.basename(tokens[0]);
    if (head === "git") {
      if (!gitIsReadonly(tokens.slice(1))) return false;
    } else if (!READONLY_COMMANDS.has(head)) {
      return false;
    } else if (!commandIsReadonly(head, tokens.slice(1))) {
      return false;
    }
  }
  return true;
}

/** Classify a tool call as read-only (file/search tools or read-only shell commands). */
export function isReadonlyCall(toolName: string, toolInput: JsonObject, cfg: SpeedupConfig): boolean {
  if (isReadonlyTool(toolName, cfg)) return true;
  if (isShellTool(toolName, cfg)) return isReadonlyBash(shellCommandOf(toolInput));
  return false;
}

// Parse command boundaries outside quotes.
function commandSegments(command: string) {
  const segments: string[][] = [];
  let quote = "",
    start = 0;
  for (let i = 0; i <= command.length; i++) {
    const ch = command[i];
    if (ch === "\\" && quote !== "'") {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (!ch || "|;&\n".includes(ch)) {
      const tokens = shellSplit(command.slice(start, i));
      if (tokens?.length) segments.push(stripEnvAssignments(tokens));
      start = i + 1;
    }
  }
  return segments;
}

// Only compare standalone searches, never combined stdout from unrelated commands.
export function simpleSearch(command: string): boolean {
  const parts = commandSegments(command.trim());
  return parts.length === 1 && /^(?:[ef]?grep|rg|ag|ack|fd|find)$/.test(path.basename(parts[0][0] ?? ""));
}
