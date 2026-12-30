# Generic Harness Adapter（中性 JSON 协议）

任何 Agent Harness 都可以通过 stdin/stdout JSON 接入 deepseek-speedup，无需了解 Claude Code 的 hook 协议：

```bash
echo '{"hook":"PreToolUse","session_id":"s1","model":"deepseek-flash","tool_name":"read_file","tool_input":{"file_path":"src/a.ts"}}' \
  | node src/adapters/generic/hook_entry.ts
```

## 输入字段（stdin JSON）

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `hook` | 是 | `SessionStart` / `PreToolUse` / `PostToolUse` / `PostToolUseFailure` |
| `session_id` | 是 | 缺失时不启用 |
| `model` | 否 | 当前模型；缺失时依次回退 `transcript_model` → session state → 环境变量 `DEEPSEEK_SPEEDUP_MODEL` / `DEEPSEEK_MODEL` / `MODEL` |
| `transcript_model` | 否 | 由 Harness 从自己的对话日志中解析出的最新模型（用于 `/model` 切换场景） |
| `tool_name` | Pre/PostToolUse 必填 | 工具名；只读/Shell 工具名可在 `~/.deepseek-speedup/config.json` 的 `readonly_tools`、`bash_tools` 中配置 |
| `tool_input` | Pre/PostToolUse 必填 | 工具参数；路径字段支持 `file_path` / `path` / `notebook_path`，Shell 命令支持 `command` / `cmd` / `script` |
| `cwd` | 否 | 工作目录（相对路径归一化用） |
| `tool_use_id` | 推荐 | 前后事件传同一唯一 ID。缺失时按工具与参数配对，相同参数并发调用可能合并 |
| `tool_response` | PostToolUse 可选 | 用于识别 Shell 错误并生成失败指纹 |
| `turns` | PostToolUse 可选 | 当前会话累计 API 轮数，用于断点提醒 |

## 输出字段（stdout JSON）

```json
{ "active": true, "decision": "block", "reason": "...", "context": "..." }
```

- `active`：是否命中 DeepSeek Flash 且插件启用（fail-closed：模型未知时为 `false`）
- `decision` / `reason`：仅 PreToolUse，`block` 时应阻止该工具调用并把 `reason` 反馈给模型
- `context`：需要注入模型上下文的提示（收敛提示、振荡提醒、断点提醒、SessionStart 执行效率约束）

## 对接生命周期

每次调用传入当前模型和唯一的 tool_use_id。成功时发 PostToolUse，失败时发 PostToolUseFailure 并传 error，中断可加 is_interrupt。前后事件保持相同工具名、工作目录与输入。只有 Read、read_file、read 的成功读取可触发一次重复拦截，其他只读工具参与提醒。新适配器调用 src/core/session.ts 的 dispatch，并为会话 ID 添加独立前缀。
