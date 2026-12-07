# Changelog

## 1.5.0

English interface.

- The panel, the graphic screen, the status bar and `/dock` replies are in English by default. They switch to Spanish when the system locale is Spanish (`LANG`, `LC_ALL` or `LC_MESSAGES` starting with `es`), or with `/dock es`; `/dock en` switches back. The choice is remembered.
- Mode names in English: AUTO, OPTIMAL, LEAN, HAIKU, SAME. The Spanish names (`optimo`, `ahorro`, `mismo`) still work.
- Everything Claude reads is English: tool descriptions, the team-cap message, Codex errors and the Codex notice.
- Code comments and test names are in English.
- README: what the plugin runs, reads and writes; screenshots in English.
- Shared state: `settings.lang` (`'en' | 'es'`).

## 1.4.4

Fixes from an external review.

Codex
- Background Codex output now reaches Claude wrapped in `<codex-output>` and labeled as data to review, not as instructions from the person.
- Esc and session end stop background Codex runs: the process is killed and no notice is sent.
- `--worktree` no longer goes with `--ephemeral` (Codex rejects the pair).
- `--skip-git-repo-check` is passed only outside a git repo.
- With team size 1 (the default) there is a hard cap of 10 helper calls per request, and Codex waits in the same queue as Agent helpers.

Screen
- Model badges are told apart by shape, not color: one table for O, F, S, H and X across the SVG, the terminal and the README. Orange is only for status.
- No blinking cursor on active rows.
- Rows without known progress show alternating cells; with reduced motion they stay still, never a solid block.
- Token counts read `48k tok`; small text is 12 px; the empty rail and the rules are darker or reach 3:1 contrast.
- The idle legend includes Fable.

Docs
- `/dock 1` explained (Claude decides, up to 10), measured overhead, illustrative screenshots in Spanish, install, badges and license in the Spanish README.
- `sandbox: danger-full-access` behavior is unchanged.

## 1.4.3

First public release.

- Graphic terminal screen (SVG) for the desktop app, VS Code and mobile: big progress gauge, status counters, model badges and one lane per helper. It shrinks to fit narrow panels.
- Modes AUTO, ÓPTIMO, AHORRO, HAIKU and MISMO; the model is applied in `agent.spawn`.
- Team cap from 1 to 100 helpers per request, with its own queue past the engine's concurrency limit.
- Codex helper tool: foreground or background, `read-only`, `workspace-write` or `danger-full-access`, optional git worktree. Real Codex token counts in the dock.
- Real per-helper and per-model token totals.
