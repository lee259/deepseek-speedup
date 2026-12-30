export const CLAUDE_MODEL_ENV_KEYS = ["ANTHROPIC_MODEL", "CLAUDE_MODEL"] as const;

export function detectModelFromEnv(): string {
  for (const key of CLAUDE_MODEL_ENV_KEYS) {
    const val = (process.env[key] ?? "").trim();
    if (val) return val;
  }
  return "";
}
