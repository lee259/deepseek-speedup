import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";

// Exercise the optional reminders without inheriting the developer's settings.
export const reminderHome = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-reminders-"));
after(() => fs.rmSync(reminderHome, { recursive: true, force: true }));
fs.mkdirSync(path.join(reminderHome, ".deepseek-speedup"));
fs.writeFileSync(
  path.join(reminderHome, ".deepseek-speedup/config.json"),
  JSON.stringify({
    checkpoint_enabled: true,
    failure_enabled: true,
  }),
);
