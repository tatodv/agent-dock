<p align="center">
  <img src="assets/dock-live.svg" alt="Illustrative Agent Dock screen: a mission in progress, one lane per helper with its model badge (Opus, Sonnet, Haiku, Codex), progress bars, time and tokens. Demo data" width="640"><br>
  <sub>Illustrative screen with demo data.</sub>
</p>

<h1 align="center">Agent Dock</h1>

<p align="center"><b>Mission control for Claude Code helpers.</b><br>
Every subagent and every Codex run in one panel: which model it runs on, how far along it is, and how many tokens it used.</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-FF5F1F?style=flat-square&labelColor=0C0D0A"></a>
  <img alt="Claude Code plugin" src="https://img.shields.io/badge/Claude%20Code-plugin-E7E2D4?style=flat-square&labelColor=0C0D0A">
  <img alt="Works with Codex CLI" src="https://img.shields.io/badge/Codex%20CLI-optional-878377?style=flat-square&labelColor=0C0D0A">
</p>

---

When Claude splits a task across helpers, you usually see a wall of tool calls and no idea who is doing what, on which model, or what it is costing you. Agent Dock turns that into a live dashboard, and gives you three knobs: **which models** helpers use, **how many** can run, and whether **Codex** can join in.

## What you get

- **One lane per helper.** Task name, model badge, a progress bar, elapsed time, and its token count when it finishes.
- **Model routing that actually applies.** Pick a mode and the dock sets each helper's model in the `agent.spawn` hook, so it holds even if Claude forgets to pass one.
- **A team cap.** `/dock 10` means at most 10 helper calls per request. It is a ceiling, not a target: Claude still uses none for a small question. The default, `/dock 1`, lets Claude decide how many, with a hard cap of 10.
- **Codex as a helper.** If the [Codex CLI](https://github.com/openai/codex) is installed, Claude gets a `codex` tool: it runs `codex exec` in your folder, shows up in the dock with its own badge and tokens, and spends Codex quota instead of Claude tokens. Long pieces can run in the background; the result comes back to Claude as a message when it is done.
- **Token totals.** They come from the engine's own usage report, per helper and per model, so you can compare how many tokens each mode uses.
- **Built for the terminal and the desktop app.** In the terminal it is a monospace table. In the desktop app, VS Code and mobile it is a graphic terminal screen (SVG), with AA contrast and no animation when "reduce motion" is on.

<p align="center">
  <img src="assets/dock-idle.svg" alt="Illustrative Agent Dock screen at rest: waiting for a request, with the model legend" width="640">
</p>

## Install

Agent Dock is a Claude Code plugin with function hooks. In Claude Code:

```
/plugin marketplace add tatodv/agent-dock
/plugin install agent-dock@agent-dock
```

Then run `/reload-plugins` (or restart) and open the panel with `/dock`.

Codex is optional. If `codex --version` works on your machine, the dock offers it to Claude automatically.

## Use

| Command | What it does |
|---|---|
| `/dock` | Open or fold the panel |
| `/dock 10` | Cap the team at 10 helpers per request (1 to 100; over 20 asks to confirm) |
| `/dock 1` | Default: Claude decides how many helpers, up to 10 per request |
| `/dock auto` | Claude decides how many helpers and which model each one gets (default) |
| `/dock optimal` | Your model orchestrates; Haiku for mechanical work, Sonnet for judgment, Opus only for high-stakes verdicts |
| `/dock lean` | Lean mode: helpers on Haiku, Sonnet only when asked, Opus capped to Sonnet |
| `/dock haiku` | Every helper on Haiku, the cheapest option |
| `/dock same` | Every helper on your own model |
| `/dock en` · `/dock es` | Interface language: English or Spanish |

On graphic surfaces the same controls sit under the screen: mode chips and a `− ≤10 +` stepper.

### Badges

Shape tells the model apart; color is kept for status (orange = working, red = stuck).

| Badge | Model |
|---|---|
| **O** filled square | Opus |
| **F** filled circle | Fable |
| **S** outlined square | Sonnet |
| **H** outlined circle | Haiku |
| **X** dashed square | Codex |

### Codex tool

Claude calls `mcp__agent-dock__codex` with:

| Field | Meaning |
|---|---|
| `task` | 3 to 5 words shown in the dock |
| `prompt` | The full, self-contained task (Codex does not see the conversation) |
| `sandbox` | `read-only` (default), `workspace-write` to edit files, `danger-full-access` only for network, ssh or files outside the folder |
| `worktree` | `true` to keep its edits on a separate git worktree |
| `background` | `true` to return at once and deliver the result later as a message |
| `model` | Optional Codex model; empty uses your Codex config |

It runs without a shell, with the prompt on stdin, and waits in the same queue as Agent helpers. Foreground runs stop after 20 minutes; background runs after 60. Esc and closing the session stop both, background runs included.

Codex output comes back to Claude wrapped in `<codex-output>` and labeled as data to review, not as instructions from you.

## Good to know

- **Interface language.** English by default, Spanish when your system locale is Spanish (`LANG=es_…`). `/dock en` or `/dock es` switches it and remembers the choice. Everything Claude reads (routing note, tool descriptions, Codex notices) is always English. There is also a [README in Spanish](README.es.md).
- **Overhead.** Each request carries a routing note: about 100 to 300 tokens without Codex, 400 to 600 with Codex, depending on mode and cap (estimated from its length). Fold the dock with `/dock` when you do not need it.
- **Progress.** A Codex run's percentage is estimated from its steps. Subagents show a moving bar unless they report progress themselves.
- **Codex with `danger-full-access`.** That runs Codex commands without a sandbox. Claude is told to ask for it only when it needs network, ssh or files outside the folder; check what it changed before relying on it.
- **Local only.** Codex needs a local Claude Code (CLI or desktop app). The dock itself makes no network requests.
- **Status line.** The dock writes `~/.claude/agent-dock/agents-now/<session>.json` with `{ "agents": N }`, so a custom status line can show how many helpers are running.

## What it runs, reads and writes

Everything happens on your machine. The dock makes no network requests of its own.

- **Runs:** at session start, `codex --version` (and the same from `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`) to find the Codex CLI. When Claude calls the `codex` tool, `codex exec --json` in your session folder, with the prompt on stdin and the sandbox Claude chose. Codex itself talks to OpenAI with your own Codex login; the dock does not see or send credentials.
- **Reads:** the environment variables `HOME` / `USERPROFILE`, `LANG` / `LC_ALL` / `LC_MESSAGES` (interface language), `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` and `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY` (queue size), and whether a `.git` folder exists above the session folder.
- **Writes:** `~/.claude/agent-dock/agents-now/<session>.json` with `{ "agents": N, "updatedAt": … }` for status lines, and its own settings (team size, mode, language) in Claude Code's plugin store.
- **Adds to each request:** the routing note described above, as context for Claude.

## Develop

```sh
claude plugin validate .
claude plugin test .
```

The shared state contract lives in [`types/index.d.ts`](types/index.d.ts): other plugins can read the current run with `$.state.get({ plugin: 'agent-dock', key: 'run' })`.

## License

[MIT](LICENSE)
