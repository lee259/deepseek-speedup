# Security and local data

Please report suspected vulnerabilities privately using the repository's **Security → Report a vulnerability** feature when available. If it is unavailable, open a public issue asking for a private contact channel without posting sensitive details. Include the plugin, Claude Code, OS and Node versions, a minimal synthetic reproduction and the observed impact.

Do not upload API keys, settings files, session IDs, real transcripts, internal paths, proprietary code or raw Hook logs. Use a disposable project and synthetic data for reproductions.

The plugin runs local Node commands with the user's permissions. It reads tool arguments, responses and Claude Code transcripts and keeps session state in the OS temporary directory. Preferences are stored in `~/.deepseek-speedup/config.json`. Optional diagnostic logs contain identifiers, timing and event categories. They do not rotate automatically. Use a private directory for logs. The host and model provider retain their own data policies.

The guard is a performance aid, not a permission boundary. Failure to acquire the session lock skips the guard. Review code and test changes before use. Benchmark runners may call an external model and incur charges. They are excluded from the plugin payload.
