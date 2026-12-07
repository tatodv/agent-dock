# Changelog

## 1.4.3

First public release.

- Graphic terminal screen (SVG) for the desktop app, VS Code and mobile: big progress gauge, status counters, model badges and one lane per helper. It shrinks to fit narrow panels.
- Modes AUTO, ÓPTIMO, AHORRO, HAIKU and MISMO; the model is applied in `agent.spawn`.
- Team cap from 1 to 100 helpers per request, with its own queue past the engine's concurrency limit.
- Codex helper tool: foreground or background, `read-only`, `workspace-write` or `danger-full-access`, optional git worktree. Real Codex token counts in the dock.
- Real per-helper and per-model token totals.
