# Contributing

Use Node.js 22.18+ and pnpm 10.34.5 (pinned in `package.json`). From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm run format
pnpm run build:hook
pnpm run check
```

Edit TypeScript under `src/`. Commit the generated files in `plugin/hooks/` and `plugin/bin/` with any source changes that affect them. The standalone installer has no third-party runtime dependencies. Keep the inventory in [check-plugin.mjs](scripts/check-plugin.mjs) small and review each new file.

For performance changes, name the everyday request and the unnecessary work you expect to avoid. Keep the user's goal and acceptance criteria fixed. Include a realistic short prompt and count verification and rework time. Report missed requirements and critical errors separately. A higher benchmark score or fewer tool calls alone does not justify changing defaults.

Add a regression test for any behavior change. Keep prompts and thresholds unchanged in maintenance fixes. For strategy experiments include the baseline, tool permissions, failure cases, timeouts, and the paired time for tasks solved by both versions. Never submit real session logs. See [benchmark notes](benchmarks/README.md).

`pnpm run check` performs strict TypeScript checks, linting, formatting, bundle verification, a standalone smoke test and both test modes. It does not call a model. With Claude Code installed, run `pnpm run check:install` to validate both manifests, register the local marketplace and verify a clean installation under a temporary home.

Before submitting, describe the problem, changed behavior and checks run. For private reports see [SECURITY.md](SECURITY.md).
