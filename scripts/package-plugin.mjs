import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "./check-plugin.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const name = `${pkg.name}-${pkg.version}.zip`;
const dist = path.join(root, "dist");
fs.mkdirSync(dist, { recursive: true });
const staged = fs.mkdtempSync(path.join(dist, "build-"));
try {
  const files = [
    ".claude-plugin/marketplace.json",
    "LICENSE",
    "SECURITY.md",
    "INSTALL.md",
    ...fs
      .readdirSync(path.join(root, "plugin"), { recursive: true })
      .map((f) => path.join("plugin", f))
      .filter((f) => fs.lstatSync(path.join(root, f)).isFile()),
  ];
  for (const file of files) if (!fs.lstatSync(path.join(root, file)).isFile()) throw Error(file);
  const output = path.join(staged, name);
  execFileSync("zip", ["-q", "-X", output, ...files.sort()], { cwd: root, env: { PATH: process.env.PATH } });
  const hash = createHash("sha256").update(fs.readFileSync(output)).digest("hex");
  fs.renameSync(output, path.join(dist, name));
  fs.writeFileSync(path.join(dist, name + ".sha256"), `${hash}  ${name}\n`);
  console.log(name, hash);
} finally {
  fs.rmSync(staged, { recursive: true, force: true });
}
