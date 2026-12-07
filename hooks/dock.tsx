// Agent Dock: splits each request among helpers, picks each model by mode,
// and shows them as a table in a pane. All $ calls live in this file;
// pure logic is in dock-logic.ts.
//
// Style: terminal brutalism + editorial minimalism. Terminal ink, one accent,
// hard rules, numbered uppercase labels, no rounded borders or gradients.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, RenderChildren, Timer } from 'claude-code'

import type { DockHelper, DockLang, DockMode, DockRun, DockUsage } from '../types'
import {
  ACCENT,
  AGENT_TOOLS,
  CODEX_BG_TIMEOUT_MS,
  CODEX_TIMEOUT_MS,
  codexNotice,
  CODEX_TOOL,
  codexArgv,
  codexModelLabel,
  codexSandbox,
  parseCodexLine,
  modesFor,
  MSG_STOPPED,
  PANE,
  PANE_COLUMNS,
  PANE_TITLE,
  PLUGIN,
  PROGRESS_TOOL,
  PRESETS,
  RED,
  addQueued,
  addUsage,
  atATime,
  badge,
  capMessage,
  claimSlot,
  clock,
  confirmText,
  countByStatus,
  defaultSettings,
  emptyRun,
  findHelper,
  finishHelper,
  formatTokens,
  helperElapsed,
  isLive,
  meter,
  missionBar,
  meterCells,
  modeSpec,
  needsConfirm,
  ordinal,
  overallPercent,
  parseMode,
  parseSize,
  reportHelper,
  resolveModel,
  restoreMode,
  restoreSize,
  setHelper,
  settle,
  splitInstruction,
  startRunKeeping,
  taskName,
  teamCap,
  summary,
  teamLine,
  tierMark,
  BADGES,
  BADGE_ORDER,
  tierMix,
  tierOf,
  tierTokens,
  toUsage,
  totalTokens,
} from './dock-logic'
import { langFromLocale, parseLang, restoreLang, t } from './i18n'
import { idleScreen, missionScreen, ruleScreen } from './terminal-svg'

const TRACK = '#3A3A3A'
const DONE_FILL = '#8A8A8A'

const STORE_SIZE = 'dockSize'
const STORE_MODE = 'dock.mode'
const STORE_LANG = 'dock.lang'
const TICK_MS = 1000
const QUEUE_POLL_MS = 1000
const DATA_DIR = '.claude/agent-dock'
const LABEL_COLUMNS = 11

const settingsAtom = atom({ plugin: 'agent-dock', key: 'settings' } as const, defaultSettings())
const runAtom = atom({ plugin: 'agent-dock', key: 'run' } as const, emptyRun())
const tickAtom = atom({ plugin: 'agent-dock', key: 'tick' } as const, 0)

type $ = EngineInterface

// Module variables: reset on every reload (session.start refills them).
let ticker: Timer | null = null
let slots = atATime(undefined, undefined)
/** Path to the Codex CLI if installed; null = the tool is not offered. */
let codexBin: string | null = null
/** Background Codex: its id → how to abort it. They survive a new request. */
const bgCodex = new Map<string, AbortController>()

async function findCodex($: $): Promise<string | null> {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? ''
  const candidates = ['codex', `${home}/.local/bin/codex`, '/opt/homebrew/bin/codex', '/usr/local/bin/codex', 'codex.cmd']
  for (const bin of candidates) {
    try {
      const r = await $.process.run([bin, '--version'], { timeoutMs: 5000 })
      if (r.exitCode === 0) return bin
    } catch {
      // Not at this path: try the next one.
    }
  }
  return null
}

type CodexOutcome = { ok: boolean; text: string }

/** Runs a Codex task and moves its row; the result is its last message. */
async function runCodex($: $, id: string, prompt: string, argv: string[], signal: AbortSignal, timeoutMs = CODEX_TIMEOUT_MS): Promise<CodexOutcome> {
  const stream = $.process.spawn({ argv, input: prompt })
  const it = stream[Symbol.asyncIterator]()
  let buffer = ''
  let message = ''
  let error = ''
  let steps = 0
  let timedOut = false
  const stop = () => void it.return?.(undefined as never)
  const timer = $.clock.after(timeoutMs, () => {
    timedOut = true
    stop()
  })
  signal.addEventListener('abort', stop, { once: true })

  const handle = async (line: string) => {
    const ev = parseCodexLine(line)
    if (ev === null) return
    if (ev.kind === 'message') message = ev.text
    else if (ev.kind === 'error') error = ev.text
    else if (ev.kind === 'usage') {
      const usage = ev.usage
      await setRun($, r => setHelper(r, id, { usage }))
    } else {
      steps++
      const percent = Math.min(90, steps * 10)
      await setRun($, r => setHelper(r, id, { percent, hasReported: true }))
    }
  }

  let code: number | null = null
  try {
    for (;;) {
      const step = await it.next()
      if (step.done) {
        code = (step.value as { code?: number | null } | undefined)?.code ?? null
        break
      }
      if (step.value.stream !== 'stdout') continue
      buffer += step.value.text
      let nl = buffer.indexOf('\n')
      while (nl >= 0) {
        await handle(buffer.slice(0, nl))
        buffer = buffer.slice(nl + 1)
        nl = buffer.indexOf('\n')
      }
    }
    if (buffer.trim() !== '') await handle(buffer)
  } catch (err) {
    error ||= err instanceof Error ? err.message : String(err)
  } finally {
    timer.cancel()
    signal.removeEventListener('abort', stop)
  }

  if (timedOut) return { ok: false, text: `Codex did not finish in ${Math.round(timeoutMs / 60000)} minutes and was stopped.` }
  if (signal.aborted) return { ok: false, text: MSG_STOPPED }
  if (message !== '' && (code === 0 || code === null)) return { ok: true, text: message }
  return { ok: false, text: `Codex failed${code !== null ? ` (exit ${code})` : ''}: ${error || message || 'no detail'}` }
}
let nowFile: string | null = null
let lastWrittenCount = -1
/** True from when the pane is drawn until it closes: the tick only animates if visible. */
let isPaneDrawn = false
/** Tokens from helpers that finished before their row knew its agentId. */
const pendingUsage = new Map<string, DockUsage>()

/** Waits without external processes (previously /bin/sleep, which does not exist on Windows). */
function pause($: $, ms: number): Promise<void> {
  return new Promise(resolve => {
    $.clock.after(ms, () => resolve())
  })
}

/** Session folder (session.start), to know whether Codex runs inside a repo. */
let sessionCwd: string | null = null

/** true if the session folder is inside a git repo; undefined if unknown. */
async function isGitRepo($: $): Promise<boolean | undefined> {
  if (!sessionCwd) return undefined
  let dir = sessionCwd
  for (let i = 0; i < 64; i++) {
    try {
      if (await $.fs.exists(`${dir}/.git`)) return true
    } catch {
      return undefined
    }
    const parent = dir.replace(/[\\/]+[^\\/]*$/, '')
    if (parent === dir || parent === '') return false
    dir = parent
  }
  return false
}

/**
 * Our own queue, shared by Agent and Codex: the engine rejects instead of queuing, so
 * the row waits here for a free slot. false = stopped before starting.
 */
async function waitForSlot($: $, id: string, signal: AbortSignal): Promise<boolean> {
  for (;;) {
    if (signal.aborted) return false
    const t = await $.clock.now()
    await setRun($, r => claimSlot(r, id, slots, t))
    const mine = (await read($, runAtom)).helpers.find(hp => hp.id === id)
    if (!mine || mine.status !== 'queued') return true
    await pause($, QUEUE_POLL_MS)
  }
}

/** Stops all background Codex runs: Esc or session end. Cutting the stream kills the process. */
function stopBackgroundCodex(): void {
  for (const ctl of bgCodex.values()) ctl.abort()
  bgCodex.clear()
}

// ── Clock, status bar and file for the status line ───────────────────

async function syncClock($: $) {
  const run = await read($, runAtom)
  if (isLive(run)) {
    ticker ??= $.clock.every(TICK_MS, () => void onTick($).catch(() => undefined))
  } else if (ticker !== null) {
    ticker.cancel()
    ticker = null
  }
}

/** The tick only animates the pane: does nothing if it is not being drawn. */
async function onTick($: $) {
  if (isPaneDrawn) await update($, tickAtom, n => n + 1)
}

async function isDockOpen($: $): Promise<boolean> {
  try {
    return (await $.ui.panes()).some(p => p.id === PANE)
  } catch {
    return false
  }
}

async function refreshStatus($: $) {
  const run = await read($, runAtom)
  const { lang } = await read($, settingsAtom)
  const isOpen = await isDockOpen($)
  if (!isOpen && run.phase === 'running') {
    $.ui.status(`■ ${badge(run, lang)}`)
  } else if (!isOpen && run.phase === 'done') {
    const now = await $.clock.now()
    $.ui.status(`■ ${summary(run, now, lang)}`)
  } else {
    $.ui.status(undefined)
  }
  await writeNowFile($, countByStatus(run).working)
}

async function writeNowFile($: $, count: number) {
  if (nowFile === null || count === lastWrittenCount) return
  lastWrittenCount = count
  try {
    const now = await $.clock.now()
    await $.fs.write(nowFile, `${JSON.stringify({ agents: count, updatedAt: now })}\n`)
  } catch {
    // The status line is optional: if it cannot be written, the dock keeps going.
  }
}

async function setRun($: $, fn: (run: DockRun) => DockRun) {
  await update($, runAtom, fn)
  await syncClock($)
  await refreshStatus($)
}

// ── Open and collapse ──────────────────────────────────────────────────────────

async function openDock($: $) {
  const opened = await $.ui.open({ id: PANE, title: PANE_TITLE, columns: PANE_COLUMNS })
  if (!opened.isPlaced) $.ui.toast(t((await read($, settingsAtom)).lang).narrow, { timeoutMs: 5000 })
  await refreshStatus($)
}

async function toggleDock($: $) {
  if (await isDockOpen($)) {
    await $.ui.close({ id: PANE })
    await refreshStatus($)
  } else {
    await openDock($)
  }
}

// ── Settings ─────────────────────────────────────────────────────────────────

async function applySize($: $, size: number) {
  await update($, settingsAtom, s => ({ ...s, size, pendingSize: null, isCustomOpen: false }))
  try {
    await $.store.set(STORE_SIZE, size)
  } catch {
    // No store: applies to this session only.
  }
}

/** Pick a size from the pane: > 20 asks for confirmation first. */
async function chooseSize($: $, size: number) {
  if (needsConfirm(size)) {
    await update($, settingsAtom, s => ({ ...s, pendingSize: size, isCustomOpen: false }))
  } else {
    await applySize($, size)
  }
}

async function setLang($: $, lang: DockLang) {
  await update($, settingsAtom, s => ({ ...s, lang }))
  try {
    await $.store.set(STORE_LANG, lang)
  } catch {
    // No store: applies to this session only.
  }
  await refreshStatus($)
}

/** Language saved with /dock en|es; otherwise the system one (LANG, LC_ALL, LC_MESSAGES); otherwise English. */
async function detectLang($: $): Promise<DockLang> {
  try {
    const saved = restoreLang(await $.store.get(STORE_LANG))
    if (saved !== null) return saved
  } catch {
    // No store: fall back to the system locale.
  }
  try {
    const locale = (await $.env.get('LC_ALL')) || (await $.env.get('LC_MESSAGES')) || (await $.env.get('LANG'))
    return langFromLocale(locale)
  } catch {
    return 'en'
  }
}

async function setMode($: $, mode: DockMode) {
  await update($, settingsAtom, s => ({ ...s, mode }))
  try {
    await $.store.set(STORE_MODE, mode)
  } catch {
    // No store: applies to this session only.
  }
}

// ── Hooks ───────────────────────────────────────────────────────────────────

export function registerDock(on: On): void {
  on('session.start', async ($, e, next) => {
    sessionCwd = typeof e.cwd === 'string' && e.cwd !== '' ? e.cwd : null
    try {
      const size = restoreSize(await $.store.get(STORE_SIZE))
      const mode = restoreMode(await $.store.get(STORE_MODE))
      await update($, settingsAtom, s => ({ ...s, size, mode, pendingSize: null, isCustomOpen: false }))
    } catch {
      // No store: factory defaults (team 1, Optimal mode).
    }
    // A $.state from the previous version has no `mode`: normalizes it.
    await update($, settingsAtom, s => ({ ...s, mode: restoreMode(s.mode) }))
    const lang = await detectLang($)
    await update($, settingsAtom, s => ({ ...s, lang }))

    try {
      slots = atATime(await $.env.get('CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS'), await $.env.get('CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY'))
    } catch {
      slots = atATime(undefined, undefined)
    }

    try {
      const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
      const id = await $.session.id()
      nowFile = home ? `${home}/${DATA_DIR}/agents-now/${id}.json` : null
      lastWrittenCount = -1
    } catch {
      nowFile = null
    }

    await $.tool.register({
      name: 'progress',
      description:
        'Agent Dock: for helpers (subagents) only. Report your progress once, halfway through: task = your task in 3 to 5 words, percent from 0 to 100. The dock marks 100 when you finish.',
      inputSchema: {
        type: 'object',
        properties: { task: { type: 'string' }, percent: { type: 'number', minimum: 0, maximum: 100 } },
        required: ['task', 'percent'],
      },
    })

    codexBin = await findCodex($).catch(() => null)
    if (codexBin !== null) {
      await $.tool.register({
        name: 'codex',
        description:
          'Agent Dock: hand a piece to Codex (OpenAI) in this folder, in parallel with Agent helpers; it shows in the dock with its tokens. Use it instead of `codex exec` through Bash. prompt must be complete and self-contained (Codex does not see this conversation). sandbox "read-only" (default), "workspace-write" if it must edit files, "danger-full-access" only if it needs network, ssh or files outside the folder. worktree: true to edit on a separate git worktree. background: true for long pieces: it returns at once and the result arrives later as a message. Otherwise it returns Codex\'s last message.',
        inputSchema: {
          type: 'object',
          properties: {
            task: { type: 'string', description: '3 to 5 words: what the dock shows' },
            prompt: { type: 'string', description: 'The full task for Codex' },
            sandbox: { type: 'string', enum: ['read-only', 'workspace-write', 'danger-full-access'] },
            background: { type: 'boolean', description: 'true = do not wait: the result arrives as a message when it finishes' },
            worktree: { type: 'boolean', description: 'true = work on a separate git worktree' },
            model: { type: 'string', description: 'Codex model; empty = the one in its config' },
          },
          required: ['task', 'prompt'],
        },
      })
    }

    await $.command.register({
      name: 'dock',
      description: t(lang).commandDescription,
      argumentHint: t(lang).argumentHint,
      immediate: true,
    })

    await syncClock($)
    await refreshStatus($)
    return next(e)
  })

  on('command.run', { command: 'dock' }, async ($, e) => {
    const lang = (await read($, settingsAtom).catch(() => null))?.lang ?? 'en'
    const s = t(lang)
    try {
      const arg = e.args.trim()
      if (arg === '') {
        void toggleDock($).catch(() => $.ui.toast(s.narrow, { timeoutMs: 5000 }))
        return { text: s.toggled }
      }

      const nextLang = parseLang(arg)
      if (nextLang !== null) {
        void setLang($, nextLang).catch(() => undefined)
        return { text: t(nextLang).langSet }
      }

      const mode = parseMode(arg)
      if (mode !== null) {
        void setMode($, mode).catch(() => undefined)
        const spec = modeSpec(mode, lang)
        return { text: s.modeSet(spec.label, spec.blurb) }
      }

      const size = parseSize(arg)
      if (size === null) return { text: s.badCommand }

      void (async () => {
        await chooseSize($, size)
        if (needsConfirm(size) && !(await isDockOpen($))) await openDock($)
      })().catch(() => undefined)
      return { text: needsConfirm(size) ? confirmText(size, lang) : s.teamSet(size) }
    } catch {
      return { text: s.badCommand }
    }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    isPaneDrawn = false
    await refreshStatus($)
    return closed
  })

  // Each request: starts the mission and tells Claude how to split it and with which models.
  on('prompt.submit', async ($, e, next) => {
    const text = e.text.trim()
    const isOurs = e.origin?.kind === 'plugin' && 'name' in e.origin && e.origin.name === PLUGIN
    if (text === '' || text.startsWith('/') || isOurs || e.turnId !== undefined) return next(e)

    const { size, mode } = await read($, settingsAtom)
    const now = await $.clock.now()
    await setRun($, r => startRunKeeping(r, text, new Set(bgCodex.keys()), now))
    return next({ ...e, context: [...(e.context ?? []), splitInstruction(size, mode, codexBin !== null)] })
  })

  // Rows queued as soon as Claude writes the Agent calls.
  on('session.append', { door: 'response' }, async ($, e, next) => {
    if (e.agentId === undefined && e.message.role === 'assistant' && Array.isArray(e.message.content)) {
      const calls = (e.message.content as readonly { type?: string; id?: string; name?: string; input?: { description?: unknown; task?: unknown } }[]).filter(
        b => b.type === 'tool_use' && typeof b.id === 'string' && (AGENT_TOOLS.has(String(b.name)) || b.name === CODEX_TOOL),
      )
      if (calls.length > 0) {
        const now = await $.clock.now()
        await setRun($, run =>
          calls.reduce((r, b) => addQueued(r, b.id!, b.name === CODEX_TOOL ? b.input?.task : b.input?.description, now), run),
        )
      }
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const agentId = e.agentId ?? null

    // Our own tool: moves the helper's row and replies right here.
    if (e.tool === PROGRESS_TOOL) {
      const percent = Math.round(Math.min(100, Math.max(0, Number(input.percent) || 0)))
      const run = await read($, runAtom)
      let description: string | null = null
      if (agentId !== null && !run.helpers.some(hp => hp.agentId === agentId)) {
        try {
          description = (await $.agent.list()).find(a => a.id === agentId)?.description ?? null
        } catch {
          description = null
        }
      }
      const helper = findHelper(run, agentId, description, input.task)
      if (helper) await setRun($, r => reportHelper(r, helper.id, percent, agentId))
      return { result: `Progress noted: ${percent}%.` }
    }

    if ((e.tool as string) === CODEX_TOOL) {
      if (agentId !== null) return { deny: 'Codex can only be launched from the main thread.' }
      if (codexBin === null) return { deny: 'Codex is not installed on this machine.' }
      const bin = codexBin
      const id = e.tool_use_id
      const { size } = await read($, settingsAtom)
      const cap = teamCap(size)
      const now = await $.clock.now()
      let isOverCap = false
      await setRun($, run => {
        if (run.agentCalls >= cap) {
          isOverCap = true
          return run.helpers.some(h => h.id === id) ? finishHelper(run, id, true, now) : run
        }
        return { ...addQueued(run, id, input.task, now), agentCalls: run.agentCalls + 1 }
      })
      if (isOverCap) return { deny: capMessage(cap) }

      await setRun($, r => setHelper(r, id, { model: codexModelLabel(input.model) }))
      const argv = codexArgv(bin, {
        sandbox: codexSandbox(input.sandbox),
        model: input.model,
        worktree: input.worktree === true,
        inGitRepo: await isGitRepo($),
      })
      const prompt = String(input.prompt ?? '')

      if (input.background === true) {
        const task = taskName(input.task)
        const ctl = new AbortController()
        bgCodex.set(id, ctl)
        void (async () => {
          let out: CodexOutcome = { ok: false, text: MSG_STOPPED }
          try {
            if (await waitForSlot($, id, ctl.signal)) out = await runCodex($, id, prompt, argv, ctl.signal, CODEX_BG_TIMEOUT_MS)
          } catch (err) {
            out = { ok: false, text: err instanceof Error ? err.message : String(err) }
          } finally {
            bgCodex.delete(id)
            const end = await $.clock.now()
            await setRun($, r => finishHelper(r, id, !out.ok, end))
          }
          // Stopped with Esc or on session close: does not wake Claude.
          if (ctl.signal.aborted) return
          await $.prompt.submit({ text: codexNotice(task, out) })
        })().catch(() => undefined)
        return {
          result: `Codex started in the background: "${task || 'Codex'}". It shows in the dock; when it finishes, its result reaches you as a message. Keep working on the rest: do not wait for it with sleep or poll it.`,
        }
      }

      if (!(await waitForSlot($, id, next.signal))) {
        await setRun($, r => finishHelper(r, id, true, now))
        return { deny: MSG_STOPPED }
      }
      let failed = true
      try {
        const out = await runCodex($, id, prompt, argv, next.signal)
        failed = !out.ok
        return out.ok ? { result: out.text } : { deny: out.text }
      } finally {
        const end = await $.clock.now()
        await setRun($, r => finishHelper(r, id, failed, end))
      }
    }

    if (!AGENT_TOOLS.has(e.tool) || agentId !== null) return next(e)

    // ── An Agent call from the main thread ──
    const id = e.tool_use_id
    const { size } = await read($, settingsAtom)
    const now = await $.clock.now()

    // Check and reserve the quota in one step: parallel calls cannot exceed the cap.
    // If rejected, its row (queued by session.append) is closed so it does not stay queued.
    const cap = teamCap(size)
    let isOverCap = false
    await setRun($, run => {
      if (run.agentCalls >= cap) {
        isOverCap = true
        return run.helpers.some(h => h.id === id) ? finishHelper(run, id, true, now) : run
      }
      return { ...addQueued(run, id, input.description, now), agentCalls: run.agentCalls + 1 }
    })
    if (isOverCap) return { deny: capMessage(cap) }

    if (!(await waitForSlot($, id, next.signal))) {
      await setRun($, r => finishHelper(r, id, true, now))
      return { deny: MSG_STOPPED }
    }

    // try/finally: if the call throws, the row still frees its queue slot.
    let failed = true
    try {
      const ran = await next(e)
      failed = ran.deny !== undefined || ran.isError === true
      return ran
    } finally {
      const end = await $.clock.now()
      await setRun($, r => finishHelper(r, id, failed, end))
    }
  })

  // Each helper's model is decided here, with the parent's model at hand.
  on('agent.spawn', async ($, e, next) => {
    if (e.fork || e.resume !== undefined || e.isTeammate) return next(e)
    const { mode } = await read($, settingsAtom)
    const model = resolveModel(mode, e.model, e.parentModel, e.subagentType, e.workflow !== undefined)
    const started = await next(model === e.model ? e : { ...e, model })
    if ('model' in started && typeof started.model === 'string' && e.tool_use_id) {
      const agentId = started.agentId
      // A fast helper may have finished before its id arrived: its usage waits here.
      const early = agentId ? pendingUsage.get(agentId) : undefined
      if (agentId) pendingUsage.delete(agentId)
      await setRun($, r => {
        const row = r.helpers.find(h => h.id === e.tool_use_id)
        if (!row) return r
        return setHelper(r, row.id, {
          model: started.model,
          ...(agentId ? { agentId } : {}),
          ...(early ? { usage: addUsage(row.usage, early) } : {}),
        })
      })
    }
    return started
  })

  on('turn.complete', async ($, e, next) => {
    // End of a helper turn: adds the real tokens it spent.
    if (e.agentId !== undefined) {
      const usage = toUsage(e.usage)
      const agentId = e.agentId
      if (usage !== null) {
        const run = await read($, runAtom)
        if (run.helpers.some(h => h.agentId === agentId)) {
          await setRun($, r => ({ ...r, helpers: r.helpers.map(h => (h.agentId === agentId ? { ...h, usage: addUsage(h.usage, usage) } : h)) }))
        } else {
          pendingUsage.set(agentId, addUsage(pendingUsage.get(agentId) ?? null, usage))
        }
      }
      return next(e)
    }

    // End of the main turn: closes the mission. No push: size is a cap, not a goal.
    // A row still queued here will never start (its call was rejected earlier).
    // Esc also stops background Codex runs: no stray processes are left behind.
    if (e.isAborted) stopBackgroundCodex()
    const now = await $.clock.now()
    await setRun($, r =>
      settle(
        {
          ...r,
          helpers: r.helpers.map(hp => (hp.status === 'queued' && !bgCodex.has(hp.id) ? { ...hp, status: 'stuck' as const, finishedAt: now } : hp)),
        },
        now,
      ),
    )
    return next(e)
  })

  // Session end: no background Codex survives its session.
  on('session.end', async ($, e, next) => {
    stopBackgroundCodex()
    return next(e)
  })

  // ── The pane ──────────────────────────────────────────────────────────────

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    isPaneDrawn = true
    const elements = $.ui.resolve(e)
    const { Box, Text, Button } = elements
    const Input = 'Input' in elements ? elements.Input : null
    const Svg = 'Svg' in elements ? elements.Svg : null
    const settings = await read($, settingsAtom)
    const run = await read($, runAtom)
    const tick = await read($, tickAtom)
    const now = await $.clock.now()
    const W = Math.max(40, e.props.bodyColumns)
    // Only the terminal has fixed-width cells: in Desktop, VS Code and mobile, block
    // characters render wider and overlap the neighboring column.
    const isGraphic = e.surface !== 'terminal'
    const gbar = (key: string, width: number, parts: readonly { offset?: number; n: number; color: string }[]) => (
      <Box key={key} width={width} height={1} flexShrink={0} flexDirection="row" backgroundColor={TRACK}>
        {parts.filter(p => p.n > 0).map((p, i) => (
          <Box key={`${key}-${i}`} marginLeft={p.offset ?? 0} width={p.n} height={1} backgroundColor={p.color} />
        ))}
      </Box>
    )
    const counts = countByStatus(run)
    const live = isLive(run)
    const lang = settings.lang
    const s = t(lang)
    const spec = modeSpec(settings.mode, lang)
    const modes = modesFor(lang)

    const heavy = (key: string) => {
      if (isGraphic && Svg !== null) {
        const r = ruleScreen(W, true)
        return <Svg key={key} source={r.source} alt="" height={r.height} />
      }
      return <Text key={key}>{'━'.repeat(W)}</Text>
    }
    const light = (key: string) => {
      if (isGraphic && Svg !== null) {
        const r = ruleScreen(W, false)
        return <Svg key={key} source={r.source} alt="" height={r.height} />
      }
      return <Text key={key} dimColor>{'─'.repeat(W)}</Text>
    }

    /** Editorial row: numbered label on the left, content on the right. */
    const section = (key: string, num: string, label: string, body: RenderChildren) => (
      <Box key={key} flexDirection="row" width={W}>
        <Box width={LABEL_COLUMNS} flexShrink={0}>
          <Text dimColor>{`${num} ${label}`}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          {body}
        </Box>
      </Box>
    )

    /** Selectable chip: inverted when active, dim when not. */
    const chip = (key: string, label: string, isOn: boolean, onPress: () => unknown, hotkey?: string) => (
      <Button key={key} label={label} plain hotkey={hotkey} onPress={onPress}>
        <Text inverse={isOn} bold={isOn} dimColor={!isOn}>{` ${label} `}</Text>
      </Button>
    )

    // ── Header ──
    const status = live ? (
      <Text color={ACCENT} bold>
        {`${tick % 2 === 0 ? '■' : '□'} ${s.live}  ${clock(now - (run.startedAt ?? now))}`}
      </Text>
    ) : run.phase === 'done' ? (
      <Text bold>{`■ ${s.done}`}</Text>
    ) : (
      <Text dimColor>{`□ ${s.idle}`}</Text>
    )

    const masthead = (
      <Box key="masthead" flexDirection="row" justifyContent="space-between" width={W}>
        <Text wrap="truncate-end">
          <Text bold>AGENT DOCK</Text>
          <Text dimColor>{` / ${spec.label}`}</Text>
        </Text>
        {status}
      </Box>
    )

    const modeRow = section(
      'mode',
      '01',
      s.modeHead,
      [
        <Box key="mode-chips" flexDirection="row" flexWrap="wrap" columnGap={1}>
          {modes.map(m => chip(`mode-${m.id}`, m.label, settings.mode === m.id, () => setMode($, m.id), m.hotkey))}
        </Box>,
        <Text key="mode-blurb" dimColor wrap="truncate-end">
          {spec.blurb}
        </Text>,
      ],
    )

    const isPreset = PRESETS.includes(settings.size as never)
    const sizeRow = section(
      'size',
      '02',
      s.teamHead,
      [
        <Box key="size-chips" flexDirection="row" flexWrap="wrap" columnGap={1}>
          {PRESETS.map(n => chip(`size-${n}`, String(n), settings.size === n, () => chooseSize($, n)))}
          {chip('size-custom', isPreset ? s.customChip : `${s.customChip} ${settings.size}`, !isPreset, () =>
            update($, settingsAtom, s => ({ ...s, isCustomOpen: !s.isCustomOpen })),
          )}
        </Box>,
        <Text key="size-line" dimColor wrap="truncate-end">
          {teamLine(settings.size, slots, lang)}
        </Text>,
      ],
    )

    const custom =
      settings.isCustomOpen && Input !== null ? (
        <Box key="custom" flexDirection="row" marginLeft={isGraphic ? 0 : LABEL_COLUMNS}>
          <Input
            key="custom-size"
            label={s.customLabel}
            placeholder={s.customPlaceholder}
            submitLabel={s.customSubmit}
            autoFocus
            onSubmit={(value: string) => {
              const n = parseSize(value)
              if (n === null) {
                $.ui.toast(s.badCustom, { timeoutMs: 3000 })
                return
              }
              void chooseSize($, n)
            }}
          />
        </Box>
      ) : null

    const pending = settings.pendingSize
    const confirm =
      pending !== null ? (
        <Box key="confirm" borderStyle="single" borderColor={ACCENT} paddingX={1} flexDirection="column" width={W}>
          <Text color={ACCENT} bold>
            {s.bigTeam(pending)}
          </Text>
          <Text dimColor>{s.bigTeamNote}</Text>
          <Box flexDirection="row" columnGap={2}>
            <Button key="confirm-yes" label={s.confirmYes(pending)} variant="primary" onPress={() => applySize($, pending)} />
            <Button key="confirm-no" label={s.cancel} onPress={() => update($, settingsAtom, s => ({ ...s, pendingSize: null }))} />
          </Box>
        </Box>
      ) : null

    const header = [masthead, heavy('rule-top'), modeRow, sizeRow, custom, confirm, heavy('rule-mid')]

    // ── Desktop, VS Code and mobile: compact controls, mission as a terminal screen ──
    // The SVG screen already shows brand, mode and status: only the chips stay up top, without
    // hotkeys or help text, and the team cap as a − / + step.
    if (isGraphic && Svg !== null) {
      const at = PRESETS.findIndex(n => n >= settings.size)
      const idx = at === -1 ? PRESETS.length - 1 : at
      const exact = PRESETS[idx] === settings.size
      const down: number | null = idx > 0 ? (PRESETS[exact ? idx - 1 : Math.max(0, idx - 1)] ?? null) : null
      const up: number | null = idx < PRESETS.length - 1 ? (PRESETS[exact ? idx + 1 : idx] ?? null) : null
      const controls = (
        <Box key="controls" flexDirection="row" flexWrap="wrap" justifyContent="space-between" alignItems="center" width={W} columnGap={1} marginTop={1}>
          <Box key="modes" flexDirection="row" flexShrink={1}>
            {modes.map(m => chip(`mode-${m.id}`, m.label, settings.mode === m.id, () => setMode($, m.id)))}
          </Box>
          <Box key="team" flexDirection="row" flexShrink={0}>
            <Button key="team-down" label={s.fewer} plain onPress={() => (down !== null ? chooseSize($, down) : undefined)}>
              <Text dimColor={down === null}>{' − '}</Text>
            </Button>
            <Text bold>{`≤${settings.size}`}</Text>
            <Button key="team-up" label={s.more} plain onPress={() => (up !== null ? chooseSize($, up) : undefined)}>
              <Text dimColor={up === null}>{' + '}</Text>
            </Button>
            {chip('size-custom', '#', settings.isCustomOpen, () => update($, settingsAtom, s => ({ ...s, isCustomOpen: !s.isCustomOpen })))}
          </Box>
        </Box>
      )
      const screen =
        run.phase === 'idle' || run.helpers.length === 0
          ? idleScreen({ cols: W, modeLabel: spec.label, cap: settings.size, hasCodex: codexBin !== null, lang })
          : missionScreen(run, { cols: W, now, modeLabel: spec.label, live, lang })
      return (
        <Box flexDirection="column" width={W}>
          <Svg key="screen" source={screen.source} alt={screen.alt} height={screen.height} isInteractive />
          {controls}
          {custom}
          {confirm}
        </Box>
      )
    }

    // ── Idle ──
    if (run.phase === 'idle' || run.helpers.length === 0) {
      return (
        <Box flexDirection="column" width={W}>
          {header}
          <Text> </Text>
          <Text bold>{s.noMission}</Text>
          <Text dimColor wrap="wrap">
            {s.sendRequest(teamLine(settings.size, slots, lang), spec.label)}
          </Text>
          <Text> </Text>
          <Box flexDirection="row" flexWrap="wrap" columnGap={3} width={W}>
            {BADGE_ORDER.filter(t => t !== 'codex' || codexBin !== null).map(t => (
              <Text key={`legend-${t}`}>
                <Text {...BADGES[t].term}>{BADGES[t].mark}</Text>
                <Text dimColor>{` ${BADGES[t].name}`}</Text>
              </Text>
            ))}
          </Box>
        </Box>
      )
    }

    // ── Mission ──
    const pct = overallPercent(run)
    const elapsed = clock((run.finishedAt ?? now) - (run.startedAt ?? now))
    const bar = missionBar(run, W)
    const mix = tierMix(run)
    const tok = tierTokens(run)

    const missionRow = (
      <Box key="mission" flexDirection="row" justifyContent="space-between" width={W}>
        <Box flexShrink={1} overflow="hidden">
          <Text wrap="truncate-end">
            <Text dimColor>{`${s.mission}  `}</Text>
            <Text bold>{run.job || s.yourRequest}</Text>
          </Text>
        </Box>
        <Box flexShrink={0} marginLeft={2}>
          <Text>
            <Text bold>{`${pct}%`}</Text>
            <Text dimColor>{`  ${elapsed}`}</Text>
          </Text>
        </Box>
      </Box>
    )

    const missionBarRow = isGraphic ? (
      gbar('mission-bar', W, [
        { n: bar.done, color: DONE_FILL },
        { n: bar.working, color: ACCENT },
      ])
    ) : (
      <Text key="mission-bar">
        <Text>{'█'.repeat(bar.done)}</Text>
        <Text color={ACCENT}>{'▓'.repeat(bar.working)}</Text>
        <Text dimColor>{'░'.repeat(bar.rest)}</Text>
      </Text>
    )

    const countsRow = (
      <Box key="counts" flexDirection="row" flexWrap="wrap" columnGap={3} width={W}>
        <Text color={counts.working > 0 ? ACCENT : undefined} bold={counts.working > 0}>{`${counts.working} ${s.working}`}</Text>
        <Text dimColor>{`${counts.queued} ${s.queued}`}</Text>
        <Text>{`${counts.done} ${s.doneCount}`}</Text>
        <Text color={counts.stuck > 0 ? RED : undefined} dimColor={counts.stuck === 0}>{`${counts.stuck} ${s.stuck}`}</Text>
        {mix !== '' ? <Text dimColor>{`${s.models} ${mix}`}</Text> : null}
      </Box>
    )

    const done =
      run.phase === 'done' ? (
        <Box key="summary" flexDirection="row" width={W}>
          <Text inverse bold>
            {` ${s.done} `}
          </Text>
          <Box flexShrink={1} overflow="hidden">
            <Text wrap="truncate-end">{` ${summary(run, now, lang)}`}</Text>
          </Box>
        </Box>
      ) : null

    return (
      <Box flexDirection="column" width={W}>
        {header}
        {missionRow}
        {missionBarRow}
        {countsRow}
        {tok.total > 0 ? (
          <Text key="tokens" dimColor wrap="truncate-end">
            {`${s.tokens} ${formatTokens(tok.total)}   ${tok.line}`}
          </Text>
        ) : null}
        {done}
        {light('rule-table')}
        {table(run.helpers)}
      </Box>
    )

    // ── Helper table ──
    function table(list: readonly DockHelper[]) {
      const meterW = Math.max(6, Math.min(16, Math.floor(W / 6)))
      const cols = { n: 4, mark: 3, meter: meterW + 1, pct: 6, tok: 7, time: 7 }
      const head = (
        <Box key="thead" flexDirection="row" width={W}>
          <Box width={cols.n} flexShrink={0}>
            <Text dimColor>#</Text>
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            <Text dimColor>{s.colTask}</Text>
          </Box>
          <Box width={cols.mark} flexShrink={0}>
            <Text dimColor>M</Text>
          </Box>
          <Box width={cols.meter} flexShrink={0}>
            <Text dimColor>{s.colProgress}</Text>
          </Box>
          <Box width={cols.pct + cols.tok} flexShrink={0} justifyContent="flex-end">
            <Text dimColor>TOK</Text>
          </Box>
          <Box width={cols.time} flexShrink={0} justifyContent="flex-end">
            <Text dimColor>{s.colTime}</Text>
          </Box>
        </Box>
      )

      const rows = list.map((hp, i) => {
        const m = meter(hp, meterW, tick)
        const tier = tierOf(hp.model)
        const isQueued = hp.status === 'queued'
        const isStuck = hp.status === 'stuck'
        const label =
          hp.status === 'done' ? '100%' : isStuck ? 'ERR' : hp.hasReported ? `${hp.percent}%` : isQueued ? s.queuedShort : '…'
        const meterColor = isStuck ? RED : hp.status === 'working' ? ACCENT : undefined
        return (
          <Box key={`row-${hp.id}`} flexDirection="row" width={W}>
            <Box width={cols.n} flexShrink={0}>
              <Text dimColor>{ordinal(i)}</Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} overflow="hidden">
              <Text wrap="truncate-end" bold={hp.status === 'working'} dimColor={isQueued} color={isStuck ? RED : undefined}>
                {hp.task || s.helper}
              </Text>
            </Box>
            <Box width={cols.mark} flexShrink={0}>
              <Text {...(tier === null ? { dimColor: true } : BADGES[tier].term)}>{tierMark(tier)}</Text>
            </Box>
            <Box width={cols.meter} flexShrink={0}>
              {isGraphic ? (
                (() => {
                  const c = meterCells(hp, meterW, tick)
                  return gbar(`m-${hp.id}`, meterW, [{ offset: c.offset, n: c.fill, color: meterColor ?? DONE_FILL }])
                })()
              ) : (
                <Text>
                  <Text color={meterColor} dimColor={isQueued || m.sweep}>
                    {m.filled}
                  </Text>
                  <Text dimColor>{m.rest}</Text>
                </Text>
              )}
            </Box>
            <Box width={cols.pct} flexShrink={0} justifyContent="flex-end">
              <Text dimColor={isQueued} color={isStuck ? RED : undefined} bold={hp.status === 'done'}>
                {label}
              </Text>
            </Box>
            <Box width={cols.tok} flexShrink={0} justifyContent="flex-end">
              <Text dimColor={hp.usage === null}>{hp.usage === null ? '—' : formatTokens(totalTokens(hp.usage))}</Text>
            </Box>
            <Box width={cols.time} flexShrink={0} justifyContent="flex-end">
              <Text dimColor>{clock(helperElapsed(hp, now))}</Text>
            </Box>
          </Box>
        )
      })

      return (
        <Box key="table" flexDirection="column" width={W}>
          {head}
          {rows}
        </Box>
      )
    }
  })
}
