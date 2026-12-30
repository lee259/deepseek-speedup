import crypto from "node:crypto";
import { makeSig } from "./readonly.ts";
import type { JsonObject } from "./types.ts";

export function signature(tool: string, args: JsonObject): string {
  return crypto.createHash("sha256").update(makeSig(tool, args)).digest("hex");
}
