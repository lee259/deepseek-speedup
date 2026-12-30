import { spawnSync } from "node:child_process";
const run = spawnSync(process.execPath, ["--test", "test/claude-code.test.ts"], {
  env: { ...process.env, SPEEDUP_TEST_SOURCE: "1" },
  stdio: "inherit",
});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
