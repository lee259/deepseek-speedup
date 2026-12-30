import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// One aggregate text report. Never persist paths, IDs, session details or tool inputs.
export function dailyCache(days: string[], log?: string) {
  const file = path.join(os.homedir(), ".deepseek-speedup", "stats", "daily.json");
  const hash = createHash("sha256").update(
    JSON.stringify(["v1", days, process.env.TZ, Intl.DateTimeFormat().resolvedOptions().timeZone, log]),
  );
  function include(name: string, stat: fs.Stats) {
    hash.update(JSON.stringify([name, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]));
  }
  if (log) {
    try {
      const stat = fs.statSync(log);
      if (!stat.isFile()) return;
      const dest = fs.statSync(file, { throwIfNoEntry: false });
      if (dest && dest.dev === stat.dev && dest.ino === stat.ino) return;
      include(log, stat);
    } catch {
      return;
    }
  }
  return {
    include,
    run(compute: () => string) {
      const key = hash.digest("hex");
      const checksum = (body: string) => createHash("sha256").update(key).update(body).digest("hex");
      try {
        const [sum, body] = JSON.parse(fs.readFileSync(file, "utf8"));
        if (
          typeof body === "string" &&
          !/[\p{Cc}\p{Cf}]/u.test(body.replaceAll("\n", "")) &&
          checksum(body) === sum
        )
          return body;
      } catch {
        /* Missing or invalid cache. */
      }
      const body = compute();
      const tmp = file + "." + randomUUID();
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(tmp, JSON.stringify([checksum(body), body]), { flag: "wx", mode: 0o600 });
        fs.renameSync(tmp, file);
      } catch {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* Read-only homes are supported. */
        }
      }
      return body;
    },
  };
}
