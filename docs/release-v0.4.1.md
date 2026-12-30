# DeepSeek Speedup v0.4.1

修复同一会话并发执行 Hook 时可能漏计只读探索的问题。classic 提示、提醒阈值和配置保持不变。

- 当其他进程抢先获得锁并很快释放时，当前进程仍会重试。
- 释放锁时先原子移走整个锁目录，再清理自己的文件，避免暴露空锁目录。
- 竞争时错开重试，等待预算从约 100 毫秒延长至约 750 毫秒。持续占锁超过预算时，本次 Hook 仍会跳过，避免拖住会话。
- 新增重命名冲突回归测试，以及 12 个进程共 300 次写入的压力测试。逐项检查每次更新，保留原有的 12 个并发 Hook 断言。

## 从 GitHub 更新

```sh
claude plugin marketplace update deepseek-speedup
claude plugin update deepseek-speedup@deepseek-speedup
```

重启 Claude Code，通过 `claude plugin list` 确认版本为 0.4.1。

## 首次安装

```sh
claude plugin install deepseek-speedup --marketplace lee259/deepseek-speedup
```

也可以下载附件中的 ZIP，按 [安装指南](https://github.com/lee259/deepseek-speedup/blob/v0.4.1/INSTALL.md) 操作。
