import { signature } from "./signature.ts";
import { readVersion } from "./readonly.ts";
import type { JsonObject, SessionState } from "./types.ts";
import type { Policy } from "./policy.ts";

// Directory mtimes cannot prove that all search results are unchanged.
// Only a regular file read can supply a reliable version for blocking.
export function readIdentity(tool: string, args: JsonObject, callId: string | undefined, policy: Policy) {
  const sig = signature(tool, args);
  const version = policy.duplicate === "off" ? undefined : readVersion(tool, args);
  return { sig, version, key: callId || sig };
}

type Identity = ReturnType<typeof readIdentity>;

export function checkDuplicate(state: SessionState, id: Identity, mode: Policy["duplicate"]) {
  if (!id.version || state.seen[id.sig] !== id.version || mode === "off") return;
  state.blocked++;
  return "相同只读操作已执行过且文件未变更，请不要重复读取，直接基于已有上下文推进下一步。";
}

export function trackRead(state: SessionState, { key, sig, version }: Identity) {
  state.pending ??= {};
  const pending = state.pending;
  pending[key] = sig + (version ?? "");
  const keys = Object.keys(pending);
  if (keys.length > 128) delete pending[keys[0]];
}

export function finishRead(state: SessionState, { key, sig, version }: Identity, success: boolean) {
  const matched = state.pending?.[key] === sig + (version ?? "");
  if (state.pending) delete state.pending[key];
  if (!success) delete state.seen[sig];
  else if (matched && version) state.seen[sig] = version;
  return matched && success;
}
