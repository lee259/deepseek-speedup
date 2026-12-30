import fs from "node:fs";
import path from "node:path";
import type { JsonObject, SpeedupConfig } from "./types.ts";

const PATH_KEYS = ["file_path", "path", "notebook_path"] as const;

export function makeSig(toolName: string, toolInput: JsonObject): string {
  // Stable order for top-level tool arguments
  const sorted: JsonObject = Object.create(null);
  for (const key of Object.keys(toolInput).sort()) sorted[key] = toolInput[key];
  return `${toolName}:${JSON.stringify(sorted)}`;
}

/** Normalize path-like tool inputs to absolute paths so cache invalidation can match. */
export function normalizeToolInput(toolInput: unknown, cwd?: unknown): JsonObject {
  if (!toolInput || typeof toolInput !== "object" || Array.isArray(toolInput)) return {};
  const out: JsonObject = { ...(toolInput as JsonObject) };
  const base = typeof cwd === "string" && cwd ? cwd : process.cwd();
  for (const k of PATH_KEYS) {
    const v = out[k];
    if (typeof v === "string" && v.trim()) {
      out[k] = path.isAbsolute(v) ? path.normalize(v) : path.normalize(path.join(base, v));
    }
  }
  return out;
}

export function extractFilePath(toolInput: JsonObject): string {
  for (const k of PATH_KEYS) {
    const v = toolInput[k];
    if (typeof v === "string" && v.trim()) return path.resolve(v);
  }
  return "";
}

function toolNameList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  return value.filter((v): v is string => typeof v === "string" && v.length > 0);
}

export function isShellTool(toolName: string, cfg: SpeedupConfig): boolean {
  return toolNameList(cfg.bash_tools, ["Bash"]).includes(toolName);
}

export function isReadonlyTool(toolName: string, cfg: SpeedupConfig): boolean {
  return toolNameList(cfg.readonly_tools, ["Read", "Glob", "Grep"]).includes(toolName);
}

/** Extract the shell command string from tool input (supports common parameter names). */
export function shellCommandOf(toolInput: JsonObject): unknown {
  for (const key of ["command", "cmd", "script"]) {
    if (typeof toolInput[key] === "string") return toolInput[key];
  }
  return "";
}

export function readVersion(tool: string, input: JsonObject): string | undefined {
  if (!["Read", "read", "read_file"].includes(tool)) return;
  try {
    const stat = fs.statSync(extractFilePath(input), { bigint: true });
    if (stat.isFile()) return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  } catch {
    /* unreadable or missing files must be retryable */
  }
}
