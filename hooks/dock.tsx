// Agent Dock: reparte cada pedido entre ayudantes, elige el modelo de cada uno
// según el modo y los muestra como una tabla en un panel. Toda llamada a $ vive
// en este archivo; la lógica pura está en dock-logic.ts.
//
// Estilo: brutalismo de terminal + minimalismo editorial. Tinta del terminal,
// un solo acento, reglas duras, etiquetas en mayúscula numeradas, sin bordes
// redondeados ni degradés.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, RenderChildren, Timer } from 'claude-code'

import type { DockHelper, DockMode, DockRun, DockUsage } from '../types'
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
  MODES,
  MSG_BAD_COMMAND,
  MSG_BAD_CUSTOM,
  MSG_NARROW,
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
import { idleScreen, missionScreen, ruleScreen } from './terminal-svg'

const TRACK = '#3A3A3A'
const DONE_FILL = '#8A8A8A'

const STORE_SIZE = 'dockSize'
const STORE_MODE = 'dock.mode'
const TICK_MS = 1000
const QUEUE_POLL_MS = 1000
const DATA_DIR = '.claude/agent-dock'
const LABEL_COLUMNS = 11

const settingsAtom = atom({ plugin: 'agent-dock', key: 'settings' } as const, defaultSettings())
const runAtom = atom({ plugin: 'agent-dock', key: 'run' } as const, emptyRun())
const tickAtom = atom({ plugin: 'agent-dock', key: 'tick' } as const, 0)

type $ = EngineInterface

// Variables del módulo: se reinician en cada recarga (session.start las vuelve a llenar).
let ticker: Timer | null = null
let slots = atATime(undefined, undefined)
/** Ruta de la CLI de Codex si está instalada; null = la herramienta no se ofrece. */
let codexBin: string | null = null
/** Codex en segundo plano: su id → cómo cortarlo. Sobreviven a un pedido nuevo. */
const bgCodex = new Map<string, AbortController>()

async function findCodex($: $): Promise<string | null> {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? ''
  const candidates = ['codex', `${home}/.local/bin/codex`, '/opt/homebrew/bin/codex', '/usr/local/bin/codex', 'codex.cmd']
  for (const bin of candidates) {
    try {
      const r = await $.process.run([bin, '--version'], { timeoutMs: 5000 })
      if (r.exitCode === 0) return bin
    } catch {
      // No está en esa ruta: probá la siguiente.
    }
  }
  return null
}

type CodexOutcome = { ok: boolean; text: string }

/** Corre una tarea de Codex y va moviendo su fila; el resultado es su último mensaje. */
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

  if (timedOut) return { ok: false, text: `Codex no terminó en ${Math.round(timeoutMs / 60000)} minutos y se cortó.` }
  if (signal.aborted) return { ok: false, text: MSG_STOPPED }
  if (message !== '' && (code === 0 || code === null)) return { ok: true, text: message }
  return { ok: false, text: `Codex falló${code !== null ? ` (salida ${code})` : ''}: ${error || message || 'sin detalle'}` }
}
let nowFile: string | null = null
let lastWrittenCount = -1
/** True desde que el panel se dibuja hasta que se cierra: el tic solo anima si se ve. */
let isPaneDrawn = false
/** Tokens de ayudantes que terminaron antes de que su fila supiera su agentId. */
const pendingUsage = new Map<string, DockUsage>()

/** Espera sin procesos externos (antes: /bin/sleep, que no existe en Windows). */
function pause($: $, ms: number): Promise<void> {
  return new Promise(resolve => {
    $.clock.after(ms, () => resolve())
  })
}

/** Carpeta de la sesión (session.start), para saber si Codex corre dentro de un repo. */
let sessionCwd: string | null = null

/** true si la carpeta de la sesión está dentro de un repo de git; undefined si no se sabe. */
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
 * Cola propia, la misma para Agent y Codex: el motor rechaza en vez de encolar, así
 * que la fila espera acá un lugar libre. false = se detuvo antes de arrancar.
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

/** Detiene todos los Codex en segundo plano: Esc o fin de sesión. Cortar el stream mata el proceso. */
function stopBackgroundCodex(): void {
  for (const ctl of bgCodex.values()) ctl.abort()
  bgCodex.clear()
}

// ── Reloj, barra de estado y archivo para el status line ───────────────────

async function syncClock($: $) {
  const run = await read($, runAtom)
  if (isLive(run)) {
    ticker ??= $.clock.every(TICK_MS, () => void onTick($).catch(() => undefined))
  } else if (ticker !== null) {
    ticker.cancel()
    ticker = null
  }
}

/** El tic solo anima el panel: si no se está dibujando no hace nada. */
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
  const isOpen = await isDockOpen($)
  if (!isOpen && run.phase === 'running') {
    $.ui.status(`■ ${badge(run)}`)
  } else if (!isOpen && run.phase === 'done') {
    const now = await $.clock.now()
    $.ui.status(`■ ${summary(run, now)}`)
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
    // El status line es opcional: si no se puede escribir, el dock sigue.
  }
}

async function setRun($: $, fn: (run: DockRun) => DockRun) {
  await update($, runAtom, fn)
  await syncClock($)
  await refreshStatus($)
}

// ── Abrir y plegar ──────────────────────────────────────────────────────────

async function openDock($: $) {
  const opened = await $.ui.open({ id: PANE, title: PANE_TITLE, columns: PANE_COLUMNS })
  if (!opened.isPlaced) $.ui.toast(MSG_NARROW, { timeoutMs: 5000 })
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

// ── Ajustes ─────────────────────────────────────────────────────────────────

async function applySize($: $, size: number) {
  await update($, settingsAtom, s => ({ ...s, size, pendingSize: null, isCustomOpen: false }))
  try {
    await $.store.set(STORE_SIZE, size)
  } catch {
    // Sin store: vale para esta sesión.
  }
}

/** Elegir un tamaño desde el panel: > 20 pide confirmación primero. */
async function chooseSize($: $, size: number) {
  if (needsConfirm(size)) {
    await update($, settingsAtom, s => ({ ...s, pendingSize: size, isCustomOpen: false }))
  } else {
    await applySize($, size)
  }
}

async function setMode($: $, mode: DockMode) {
  await update($, settingsAtom, s => ({ ...s, mode }))
  try {
    await $.store.set(STORE_MODE, mode)
  } catch {
    // Sin store: vale para esta sesión.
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
      // Sin store: valores de fábrica (equipo 1, modo Óptimo).
    }
    // Un $.state de la versión anterior no tiene `mode`: lo normaliza.
    await update($, settingsAtom, s => ({ ...s, mode: restoreMode(s.mode) }))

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
        'Agent Dock: solo para ayudantes (subagentes). Reportá tu avance una vez, a mitad de camino: task = tu tarea en 3 a 5 palabras, percent de 0 a 100. El 100 lo marca el dock al terminar.',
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
          'Agent Dock: delega una pieza a Codex (OpenAI) en esta carpeta, en paralelo con los ayudantes de Agent; aparece en el dock con sus tokens. Usalo en lugar de `codex exec` por Bash. prompt completo y autosuficiente (Codex no ve esta conversación). sandbox "read-only" (de fábrica), "workspace-write" si tiene que editar archivos, "danger-full-access" solo si necesita red, ssh o salir de la carpeta. worktree: true para que edite en un worktree de git aparte. background: true para piezas largas: vuelve enseguida y el resultado llega después como mensaje. Si no, devuelve el último mensaje de Codex.',
        inputSchema: {
          type: 'object',
          properties: {
            task: { type: 'string', description: '3 a 5 palabras: lo que se ve en el dock' },
            prompt: { type: 'string', description: 'La tarea completa para Codex' },
            sandbox: { type: 'string', enum: ['read-only', 'workspace-write', 'danger-full-access'] },
            background: { type: 'boolean', description: 'true = no esperar: el resultado llega como mensaje al terminar' },
            worktree: { type: 'boolean', description: 'true = trabaja en un worktree de git aparte' },
            model: { type: 'string', description: 'Modelo de Codex; vacío = el de su config' },
          },
          required: ['task', 'prompt'],
        },
      })
    }

    await $.command.register({
      name: 'dock',
      description: 'Agent Dock: abre o pliega el panel · /dock 10 fija el tope · /dock auto|optimo|ahorro|haiku|mismo fija el modo',
      argumentHint: '[1-100 | auto | optimo | ahorro | haiku | mismo]',
      immediate: true,
    })

    await syncClock($)
    await refreshStatus($)
    return next(e)
  })

  on('command.run', { command: 'dock' }, ($, e) => {
    try {
      const arg = e.args.trim()
      if (arg === '') {
        void toggleDock($).catch(() => $.ui.toast(MSG_NARROW, { timeoutMs: 5000 }))
        return { text: 'Agent Dock: abierto o plegado.' }
      }

      const mode = parseMode(arg)
      if (mode !== null) {
        void setMode($, mode).catch(() => undefined)
        return { text: `Modo: ${modeSpec(mode).label}. ${modeSpec(mode).blurb}.` }
      }

      const size = parseSize(arg)
      if (size === null) return { text: MSG_BAD_COMMAND }

      void (async () => {
        await chooseSize($, size)
        if (needsConfirm(size) && !(await isDockOpen($))) await openDock($)
      })().catch(() => undefined)
      return { text: needsConfirm(size) ? confirmText(size) : `Equipo: hasta ${size}.` }
    } catch {
      return { text: MSG_BAD_COMMAND }
    }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    isPaneDrawn = false
    await refreshStatus($)
    return closed
  })

  // Cada pedido: arranca la misión y le dice a Claude cómo repartir y con qué modelos.
  on('prompt.submit', async ($, e, next) => {
    const text = e.text.trim()
    const isOurs = e.origin?.kind === 'plugin' && 'name' in e.origin && e.origin.name === PLUGIN
    if (text === '' || text.startsWith('/') || isOurs || e.turnId !== undefined) return next(e)

    const { size, mode } = await read($, settingsAtom)
    const now = await $.clock.now()
    await setRun($, r => startRunKeeping(r, text, new Set(bgCodex.keys()), now))
    return next({ ...e, context: [...(e.context ?? []), splitInstruction(size, mode, codexBin !== null)] })
  })

  // Filas en cola apenas Claude escribe las llamadas a Agent.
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

    // La herramienta propia: mueve la fila del ayudante y responde acá mismo.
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
      return { result: `Progreso anotado: ${percent}%.` }
    }

    if ((e.tool as string) === CODEX_TOOL) {
      if (agentId !== null) return { deny: 'Codex se lanza solo desde el hilo principal.' }
      if (codexBin === null) return { deny: 'Codex no está instalado en este equipo.' }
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
          // Detenido con Esc o al cerrar la sesión: no despierta a Claude.
          if (ctl.signal.aborted) return
          await $.prompt.submit({ text: codexNotice(task, out) })
        })().catch(() => undefined)
        return {
          result: `Codex arrancó en segundo plano: «${task}». Se ve en el dock; cuando termine, su resultado te llega como mensaje. Seguí con lo demás: no lo esperes con sleep ni lo sondees.`,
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

    // ── Una llamada a Agent del hilo principal ──
    const id = e.tool_use_id
    const { size } = await read($, settingsAtom)
    const now = await $.clock.now()

    // Chequeo y reserva del cupo en un solo paso: llamadas paralelas no pasan el tope.
    // Rechazada, su fila (encolada por session.append) se cierra para no quedar en cola.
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

    // try/finally: si la llamada lanza, la fila igual libera su lugar en la cola.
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

  // El modelo de cada ayudante se decide acá, con el modelo del padre a mano.
  on('agent.spawn', async ($, e, next) => {
    if (e.fork || e.resume !== undefined || e.isTeammate) return next(e)
    const { mode } = await read($, settingsAtom)
    const model = resolveModel(mode, e.model, e.parentModel, e.subagentType, e.workflow !== undefined)
    const started = await next(model === e.model ? e : { ...e, model })
    if ('model' in started && typeof started.model === 'string' && e.tool_use_id) {
      const agentId = started.agentId
      // Un ayudante rápido pudo haber terminado antes de que llegara su id: su uso espera acá.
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
    // Fin de un turno de ayudante: suma los tokens reales que gastó.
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

    // Fin del turno principal: cierra la misión. Sin empujón: el tamaño es un tope, no una meta.
    // Una fila que sigue en cola acá no va a arrancar nunca (su llamada fue rechazada antes).
    // Esc detiene también los Codex en segundo plano: no quedan procesos sueltos.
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

  // Fin de la sesión: ningún Codex en segundo plano sobrevive a su sesión.
  on('session.end', async ($, e, next) => {
    stopBackgroundCodex()
    return next(e)
  })

  // ── El panel ──────────────────────────────────────────────────────────────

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
    // Solo la terminal tiene celdas de ancho fijo: en Desktop, VS Code y móvil los
    // caracteres de bloque salen más anchos y pisan la columna de al lado.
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
    const spec = modeSpec(settings.mode)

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

    /** Fila editorial: rótulo numerado a la izquierda, contenido a la derecha. */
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

    /** Chip seleccionable: invertido cuando está activo, tenue cuando no. */
    const chip = (key: string, label: string, isOn: boolean, onPress: () => unknown, hotkey?: string) => (
      <Button key={key} label={label} plain hotkey={hotkey} onPress={onPress}>
        <Text inverse={isOn} bold={isOn} dimColor={!isOn}>{` ${label} `}</Text>
      </Button>
    )

    // ── Cabecera ──
    const status = live ? (
      <Text color={ACCENT} bold>
        {`${tick % 2 === 0 ? '■' : '□'} EN VIVO  ${clock(now - (run.startedAt ?? now))}`}
      </Text>
    ) : run.phase === 'done' ? (
      <Text bold>■ LISTO</Text>
    ) : (
      <Text dimColor>□ EN ESPERA</Text>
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
      'MODO',
      [
        <Box key="mode-chips" flexDirection="row" flexWrap="wrap" columnGap={1}>
          {MODES.map(m => chip(`mode-${m.id}`, m.label, settings.mode === m.id, () => setMode($, m.id), m.hotkey))}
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
      'EQUIPO',
      [
        <Box key="size-chips" flexDirection="row" flexWrap="wrap" columnGap={1}>
          {PRESETS.map(n => chip(`size-${n}`, String(n), settings.size === n, () => chooseSize($, n)))}
          {chip('size-custom', isPreset ? 'OTRO' : `OTRO ${settings.size}`, !isPreset, () =>
            update($, settingsAtom, s => ({ ...s, isCustomOpen: !s.isCustomOpen })),
          )}
        </Box>,
        <Text key="size-line" dimColor wrap="truncate-end">
          {teamLine(settings.size, slots)}
        </Text>,
      ],
    )

    const custom =
      settings.isCustomOpen && Input !== null ? (
        <Box key="custom" flexDirection="row" marginLeft={isGraphic ? 0 : LABEL_COLUMNS}>
          <Input
            key="custom-size"
            label="¿Cuántos ayudantes como máximo?"
            placeholder="1 a 100"
            submitLabel="Fijar"
            autoFocus
            onSubmit={(value: string) => {
              const n = parseSize(value)
              if (n === null) {
                $.ui.toast(MSG_BAD_CUSTOM, { timeoutMs: 3000 })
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
            {`EQUIPO GRANDE · ${pending}`}
          </Text>
          <Text dimColor>Gasta el plan rápido. ¿Seguimos?</Text>
          <Box flexDirection="row" columnGap={2}>
            <Button key="confirm-yes" label={`Sí, ${pending}`} variant="primary" onPress={() => applySize($, pending)} />
            <Button key="confirm-no" label="Cancelar" onPress={() => update($, settingsAtom, s => ({ ...s, pendingSize: null }))} />
          </Box>
        </Box>
      ) : null

    const header = [masthead, heavy('rule-top'), modeRow, sizeRow, custom, confirm, heavy('rule-mid')]

    // ── Desktop, VS Code y móvil: controles compactos y la misión como pantalla de terminal ──
    // La pantalla SVG ya lleva marca, modo y estado: arriba solo quedan los chips, sin
    // atajos ni texto de ayuda, y el tope del equipo como un paso − / +.
    if (isGraphic && Svg !== null) {
      const at = PRESETS.findIndex(n => n >= settings.size)
      const idx = at === -1 ? PRESETS.length - 1 : at
      const exact = PRESETS[idx] === settings.size
      const down: number | null = idx > 0 ? (PRESETS[exact ? idx - 1 : Math.max(0, idx - 1)] ?? null) : null
      const up: number | null = idx < PRESETS.length - 1 ? (PRESETS[exact ? idx + 1 : idx] ?? null) : null
      const controls = (
        <Box key="controls" flexDirection="row" flexWrap="wrap" justifyContent="space-between" alignItems="center" width={W} columnGap={1} marginTop={1}>
          <Box key="modes" flexDirection="row" flexShrink={1}>
            {MODES.map(m => chip(`mode-${m.id}`, m.label, settings.mode === m.id, () => setMode($, m.id)))}
          </Box>
          <Box key="team" flexDirection="row" flexShrink={0}>
            <Button key="team-down" label="Menos ayudantes" plain onPress={() => (down !== null ? chooseSize($, down) : undefined)}>
              <Text dimColor={down === null}>{' − '}</Text>
            </Button>
            <Text bold>{`≤${settings.size}`}</Text>
            <Button key="team-up" label="Más ayudantes" plain onPress={() => (up !== null ? chooseSize($, up) : undefined)}>
              <Text dimColor={up === null}>{' + '}</Text>
            </Button>
            {chip('size-custom', '#', settings.isCustomOpen, () => update($, settingsAtom, s => ({ ...s, isCustomOpen: !s.isCustomOpen })))}
          </Box>
        </Box>
      )
      const screen =
        run.phase === 'idle' || run.helpers.length === 0
          ? idleScreen({ cols: W, modeLabel: spec.label, cap: settings.size, hasCodex: codexBin !== null })
          : missionScreen(run, { cols: W, now, modeLabel: spec.label, live })
      return (
        <Box flexDirection="column" width={W}>
          <Svg key="screen" source={screen.source} alt={screen.alt} height={screen.height} isInteractive />
          {controls}
          {custom}
          {confirm}
        </Box>
      )
    }

    // ── En reposo ──
    if (run.phase === 'idle' || run.helpers.length === 0) {
      return (
        <Box flexDirection="column" width={W}>
          {header}
          <Text> </Text>
          <Text bold>Sin misión en curso.</Text>
          <Text dimColor wrap="wrap">
            {`Mandá un pedido. ${teamLine(settings.size, slots)}; modo ${spec.label}.`}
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

    // ── Misión ──
    const pct = overallPercent(run)
    const elapsed = clock((run.finishedAt ?? now) - (run.startedAt ?? now))
    const bar = missionBar(run, W)
    const mix = tierMix(run)
    const tok = tierTokens(run)

    const missionRow = (
      <Box key="mission" flexDirection="row" justifyContent="space-between" width={W}>
        <Box flexShrink={1} overflow="hidden">
          <Text wrap="truncate-end">
            <Text dimColor>MISIÓN  </Text>
            <Text bold>{run.job || 'Tu pedido'}</Text>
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
        <Text color={counts.working > 0 ? ACCENT : undefined} bold={counts.working > 0}>{`${counts.working} TRABAJANDO`}</Text>
        <Text dimColor>{`${counts.queued} EN COLA`}</Text>
        <Text>{`${counts.done} HECHOS`}</Text>
        <Text color={counts.stuck > 0 ? RED : undefined} dimColor={counts.stuck === 0}>{`${counts.stuck} TRABADOS`}</Text>
        {mix !== '' ? <Text dimColor>{`MODELOS ${mix}`}</Text> : null}
      </Box>
    )

    const done =
      run.phase === 'done' ? (
        <Box key="summary" flexDirection="row" width={W}>
          <Text inverse bold>
            {' LISTO '}
          </Text>
          <Box flexShrink={1} overflow="hidden">
            <Text wrap="truncate-end">{` ${summary(run, now)}`}</Text>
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
            {`TOKENS ${formatTokens(tok.total)}   ${tok.line}`}
          </Text>
        ) : null}
        {done}
        {light('rule-table')}
        {table(run.helpers)}
      </Box>
    )

    // ── Tabla de ayudantes ──
    function table(list: readonly DockHelper[]) {
      const meterW = Math.max(6, Math.min(16, Math.floor(W / 6)))
      const cols = { n: 4, mark: 3, meter: meterW + 1, pct: 6, tok: 7, time: 7 }
      const head = (
        <Box key="thead" flexDirection="row" width={W}>
          <Box width={cols.n} flexShrink={0}>
            <Text dimColor>#</Text>
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            <Text dimColor>TAREA</Text>
          </Box>
          <Box width={cols.mark} flexShrink={0}>
            <Text dimColor>M</Text>
          </Box>
          <Box width={cols.meter} flexShrink={0}>
            <Text dimColor>PROGRESO</Text>
          </Box>
          <Box width={cols.pct + cols.tok} flexShrink={0} justifyContent="flex-end">
            <Text dimColor>TOK</Text>
          </Box>
          <Box width={cols.time} flexShrink={0} justifyContent="flex-end">
            <Text dimColor>TIEMPO</Text>
          </Box>
        </Box>
      )

      const rows = list.map((hp, i) => {
        const m = meter(hp, meterW, tick)
        const tier = tierOf(hp.model)
        const isQueued = hp.status === 'queued'
        const isStuck = hp.status === 'stuck'
        const label =
          hp.status === 'done' ? '100%' : isStuck ? 'ERR' : hp.hasReported ? `${hp.percent}%` : isQueued ? 'cola' : '…'
        const meterColor = isStuck ? RED : hp.status === 'working' ? ACCENT : undefined
        return (
          <Box key={`row-${hp.id}`} flexDirection="row" width={W}>
            <Box width={cols.n} flexShrink={0}>
              <Text dimColor>{ordinal(i)}</Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} overflow="hidden">
              <Text wrap="truncate-end" bold={hp.status === 'working'} dimColor={isQueued} color={isStuck ? RED : undefined}>
                {hp.task}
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
