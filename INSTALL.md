# DeepSeek Speedup 0.4.0

需要 Node.js ≥ 22.18 和已配置 DeepSeek Flash 的 Claude Code。插件不提供模型或密钥，无需安装开发依赖或构建。

Requires Node.js ≥ 22.18 and Claude Code configured for DeepSeek Flash. Bring your own model access. No package manager or build is needed.

## 本地安装 / Local install

解压到固定目录，进入包含 `plugin/` 和 `.claude-plugin/` 的根目录，在终端运行下面一条命令。请保留目录。注意路径末尾的斜杠。

Extract to a permanent folder. In the root containing both `plugin/` and `.claude-plugin/`, run this command in your terminal. Keep the folder and include the trailing slash.

```sh
claude plugin install deepseek-speedup --marketplace ./
```

重启 Claude Code，在新会话里运行 `/deepseek-speedup:config --effective` 查看规则。终端执行 `claude plugin list` 可确认安装和启用状态。

Restart Claude Code and run `/deepseek-speedup:config --effective` in a new session to inspect the rules. Check installation and activation in the terminal with `claude plugin list`.

若 CLI 不支持 `--marketplace`，在同一目录分两步安装。若已注册该市场，只执行第二条。

If your CLI lacks `--marketplace`, use these two commands in the same folder. Skip the first if this marketplace is already registered.

```sh
claude plugin marketplace add ./
claude plugin install deepseek-speedup@deepseek-speedup --scope user
```

## 从 Git 安装 / Git install

可在任意目录运行。若已从本地安装，请先按下方卸载步骤移除插件和同名旧市场，再切换来源。

Run from any directory. When switching from a local install, remove both the plugin and its old marketplace first using the commands below.

```sh
claude plugin install deepseek-speedup --marketplace lee259/deepseek-speedup
```

旧版 CLI / Older CLI versions

```sh
claude plugin marketplace add lee259/deepseek-speedup
claude plugin install deepseek-speedup@deepseek-speedup --scope user
```

## 更新 / Update

Git 安装运行下面两条命令。本地安装先更新原目录中的文件。完成后重启 Claude Code。

For Git installs, run both commands below. For local installs, update the files in the original folder. Restart Claude Code afterwards.

```sh
claude plugin marketplace update deepseek-speedup
claude plugin update deepseek-speedup@deepseek-speedup
```

## 停用与卸载 / Disable or uninstall

在会话中运行 `/deepseek-speedup:config --disable` 停用干预。要卸载，在终端执行第一条。若不再需要该市场，再执行第二条。

Disable interventions with `/deepseek-speedup:config --disable` in a session. To uninstall, run the first command in your terminal. The second also removes the marketplace registration.

```sh
claude plugin uninstall deepseek-speedup@deepseek-speedup --scope user
claude plugin marketplace remove deepseek-speedup
```

本地配置和诊断日志另存于用户目录。Preferences and diagnostic logs are stored separately. [安全与隐私 / Security and privacy](SECURITY.md)
