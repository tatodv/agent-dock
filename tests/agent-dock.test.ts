import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import {
  addQueued,
  duration,
  formatTokens,
  emptyRun,
  codexArgv,
  codexSandbox,
  codexModelLabel,
  findHelper,
  parseCodexLine,
  splitInstruction,
  tierMix,
  jobName,
  meterCells,
  taskName,
  parseMode,
  parseSize,
  reportHelper,
  resolveModel,
  restoreMode,
  restoreSize,
  setHelper,
  startRun,
} from '../hooks/dock-logic'

/** Espera real (el kit corre en un runtime que tiene setTimeout). */
const wait = (ms: number) => new Promise(resolve => (globalThis as { setTimeout?: (fn: () => void, ms: number) => unknown }).setTimeout!(() => resolve(undefined), ms))

const PLUGIN = 'agent-dock'
const PROGRESS = 'mcp__agent-dock__progress'
const PANE = 'agent-dock'
const PRESENTATION = { isFullscreen: true, columns: 160 } as const

const DOCK = {
  component: 'Pane',
  requestId: PANE,
  props: {
    title: 'Agent Dock',
    isFocused: false,
    bodyColumns: 76,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

/** El mundo debajo del plugin: paneles, barra de estado, prompts, herramientas y subagentes. */
function world(on: On, opts: { store?: Record<string, unknown>; env?: Record<string, string> } = {}) {
  const clock = mock.clock(on, { now: 1_000 })
  mock.store(on, opts.store ?? {})
  mock.env(on, { HOME: '/tmp/agent-dock-test', ...opts.env })
  const panes = new Set<string>()
  const state = { status: undefined as string | undefined, submitted: [] as string[], agents: new Map<string, () => void>(), spawned: [] as (string | undefined)[] }

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('session.id', () => ({ value: 'sess-1' }))
  on('fs.exists', () => ({ value: false }))
  on('ui.open', ($, e) => {
    panes.add(e.id)
    return { value: { isPlaced: true as const } }
  })
  on('ui.close', ($, e) => {
    panes.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [...panes].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })),
  }))
  on('ui.status', ($, e) => {
    state.status = e.text
    return { value: undefined }
  })
  on('fs.write', () => ({ value: undefined }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('prompt.submit', ($, e) => {
    state.submitted.push(e.text)
    return { text: e.text, context: e.context }
  })
  on('agent.spawn', ($, e) => {
    state.spawned.push(e.model)
    return { model: e.model ?? 'inherited', agentId: `ag-${state.spawned.length}` }
  })
  on('tool.call', ($, e) => {
    if (e.tool !== 'Agent') return { result: 'ok' }
    // Un ayudante "trabaja" hasta que el test lo suelta.
    return new Promise(resolve => {
      state.agents.set(e.tool_use_id, () => resolve({ result: [{ type: 'text', text: 'done' }] }))
    })
  })

  const settleAll = async () => {
    for (let i = 0; i < 5; i++) await clock.advance(1)
  }
  return { clock, panes, state, settleAll }
}

async function startSession($: any) {
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
}

async function dock($: any, args: string) {
  return $.command.run({ command: 'dock', args, origin: { kind: 'composer' }, presentation: PRESENTATION })
}

function ask(text: string) {
  return { text, wait: false, origin: { kind: 'composer' } } as const
}

function turnDone(reason: 'answer' | 'aborted' = 'answer') {
  return { answer: 'ok', durationMs: 10, isAborted: reason === 'aborted', turnId: 't1', reason } as const
}

function agentCall(id: string, description: string) {
  return { tool: 'Agent', tool_use_id: id, description, prompt: `Do: ${description}` } as const
}

function spawn(model: string | undefined, subagentType = 'general-purpose') {
  return {
    tool_use_id: 's1',
    prompt: 'x',
    description: 'Spawn test',
    subagentType,
    model,
    parentModel: 'claude-opus-5-5',
    background: false,
    fork: false,
  }
}

const contextOf = (r: { context?: readonly string[] }) => (r.context ?? []).join('\n')

describe('Agent Dock', () => {
  test('1. parseSize acepta solo enteros de 1 a 100', async () => {
    expect(parseSize('10')).toBe(10)
    expect(parseSize(' 25 ')).toBe(25)
    expect(parseSize('0')).toBeNull()
    expect(parseSize('101')).toBeNull()
    expect(parseSize('abc')).toBeNull()
    expect(parseSize('2.5')).toBeNull()
  })

  test('2. un tamaño guardado de 50 vuelve como 1; el pedido lleva solo el enrutado', async ($, on) => {
    expect(restoreSize(50)).toBe(1)
    expect(restoreSize(10)).toBe(10)

    world(on, { store: { dockSize: 50 } })
    await startSession($)
    const text = contextOf(await $.prompt.submit(ask('Research bakery pricing')))
    expect(text).toContain('mode AUTO')
    expect(text).not.toContain('team up to')
  })

  test('2b. un 10 guardado sigue siendo 10 en la sesión nueva', async ($, on) => {
    world(on, { store: { dockSize: 10 } })
    await startSession($)
    expect(contextOf(await $.prompt.submit(ask('Research bakery pricing')))).toContain('team up to 10')
  })

  test('3. a tamaño 5 el pedido lleva tope, enrutado Óptimo y progreso', async ($, on) => {
    world(on, { store: { dockSize: 5 } })
    await startSession($)
    const text = contextOf(await $.prompt.submit(ask('Research bakery pricing in Austin')))
    expect(text).toContain('team up to 5')
    expect(text).toContain('ceiling, not a target')
    expect(text).toContain('"haiku" for mechanical work')
    expect(text).toContain('"opus" only for an independent high-stakes verdict')
    expect(text).toContain('3 to 5 word description')
    expect(text).not.toContain('progress')
    expect(text).toContain('combine their results')
  })

  test('3b. a tamaño 1 en modo Ahorro va el enrutado Lean, sin tope', async ($, on) => {
    world(on, { store: { dockSize: 1, 'dock.mode': 'lean' } })
    await startSession($)
    const text = contextOf(await $.prompt.submit(ask('Research bakery pricing')))
    expect(text).toContain('Models (Lean)')
    expect(text).not.toContain('ceiling')
  })

  test('4. a tamaño 5, la sexta llamada a Agent se rechaza', async ($, on) => {
    const w = world(on, { store: { dockSize: 5 } })
    await startSession($)
    await $.prompt.submit(ask('Check six stores'))

    const pending = [1, 2, 3, 4, 5].map(i => $.tool.call(agentCall(`a${i}`, `Price check: Store ${i}`)))
    await w.settleAll()
    const sixth = await $.tool.call(agentCall('a6', 'Price check: Store 6'))
    expect(sixth.deny).toBe('Equipo de 5: este pedido ya tiene 5 ayudantes. Terminá con los que tenés.')

    for (const release of w.state.agents.values()) release()
    for (const p of pending) expect((await p).deny).toBeUndefined()
  })

  test('5. un pedido que usó 3 de 10 no recibe ningún empujón', async ($, on) => {
    const w = world(on, { store: { dockSize: 10 } })
    await startSession($)
    await $.prompt.submit(ask('Research bakery pricing'))

    const pending = [1, 2, 3].map(i => $.tool.call(agentCall(`n${i}`, `Price check: Store ${i}`)))
    await w.settleAll()
    for (const release of w.state.agents.values()) release()
    await Promise.all(pending)

    const before = w.state.submitted.length
    await $.turn.complete(turnDone())
    await w.settleAll()
    expect(w.state.submitted.slice(before)).toEqual([])
  })

  test('6. tres llamadas: en cola → trabajando → hechas; un progreso de 60 se ve en su fila', async ($, on) => {
    const w = world(on, { store: { dockSize: 3 } })
    await startSession($)
    await $.prompt.submit(ask('Research bakery pricing'))

    const blocks = [
      { type: 'tool_use', id: 'c1', name: 'Agent', input: { description: 'Price check: Panera', prompt: 'x' } },
      { type: 'tool_use', id: 'c2', name: 'Agent', input: { description: 'Price check: Crumbl', prompt: 'x' } },
      { type: 'tool_use', id: 'c3', name: 'Agent', input: { description: 'Price check: Tiff', prompt: 'x' } },
    ]
    // El kit no guarda filas al fondo: el hook del dock corre igual antes de eso.
    try {
      await $.session.append({
        message: { type: 'assistant', role: 'assistant', content: blocks },
        door: 'response',
        origin: { kind: 'model', model: 'test' },
        uuid: 'u1',
      } as never)
    } catch {
      // Sin almacén de filas en el test.
    }

    const queued = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    expect(await queued.find({ type: 'Text', text: 'Price check: Panera' })).toBeDefined()
    expect(await queued.find({ type: 'Text', text: /3 EN COLA/ })).toBeDefined()
    await queued.unmount()

    const pending = blocks.map(b => $.tool.call(agentCall(b.id, b.input.description)))
    await w.settleAll()
    await $.tool.call({ tool: PROGRESS, task: 'Price check: Panera', percent: 60 })

    const working = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    expect(await working.find({ type: 'Text', text: /3 TRABAJANDO/ })).toBeDefined()
    expect(await working.find({ type: 'Text', text: '60%' })).toBeDefined()
    await working.unmount()

    // En Desktop las barras son cajas de color: ningún caracteres de bloque que pise la columna de al lado.
    const desk = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', ...DOCK })
    const deskTexts = (await desk.findAll({ type: 'Text' })).map(t => String(t.text))
    expect(deskTexts.some(t => /[█▓░━─]/.test(t))).toBe(false)
    // La misión es una pantalla de terminal: SVG monoespaciado, con texto alternativo.
    const svgs = await desk.findAll({ type: 'Svg' })
    const screen = svgs.find(n => String(n.props.alt ?? '') !== '')
    expect(screen).toBeDefined()
    expect(String(screen!.props.source)).toContain('monospace')
    expect(String(screen!.props.source)).toContain('Price check: Panera')
    expect(String(screen!.props.alt)).toMatch(/3 trabajando/)
    await desk.unmount()

    for (const release of w.state.agents.values()) release()
    await Promise.all(pending)

    const done = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    expect(await done.find({ type: 'Text', text: /3 HECHOS/ })).toBeDefined()
    await done.unmount()

    // El camino del ayudante real: su agentId se une a la fila por la descripción.
    let run = addQueued(startRun('x'), 'h1', 'Price check: Panera', 0)
    const found = findHelper(run, 'agent-9', 'Price check: Panera', 'whatever')
    expect(found?.id).toBe('h1')
    run = reportHelper(run, 'h1', 60, 'agent-9')
    expect(findHelper(run, 'agent-9', null, null)?.percent).toBe(60)
    expect(emptyRun().helpers).toEqual([])
  })

  test('7. todos terminados muestran "3 ayudantes terminaron <job> en …"', async ($, on) => {
    const w = world(on, { store: { dockSize: 3 } })
    await startSession($)
    await $.prompt.submit(ask('Research bakery pricing, then compare'))

    const pending = [1, 2, 3].map(i => $.tool.call(agentCall(`d${i}`, `Price check: Store ${i}`)))
    await w.settleAll()
    // 14 s y no minutos: la banda de Clean View anima a 4 Hz y cada tic simulado cuesta.
    await w.clock.advance(14_000)
    for (const release of w.state.agents.values()) release()
    await Promise.all(pending)

    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    expect(await ui.find({ type: 'Text', text: /3 ayudantes terminaron Research bakery pricing en 1\ds/ })).toBeDefined()
    await ui.unmount()
    expect(duration(134_000)).toBe('2m 14s')
    expect(duration(3_780_000)).toBe('1h 3m')
  })

  test('8. /dock pliega el panel a la insignia, lo reabre y fija el modo', async ($, on) => {
    const w = world(on, { store: { dockSize: 3 } })
    await startSession($)
    await $.prompt.submit(ask('Research bakery pricing'))
    const pending = [1, 2].map(i => $.tool.call(agentCall(`f${i}`, `Price check: Store ${i}`)))
    await w.settleAll()

    expect((await dock($, '')).text).toBe('Agent Dock: abierto o plegado.')
    await w.settleAll()
    expect(w.panes.has(PANE)).toBe(true)
    expect(w.state.status).toBeUndefined()

    await dock($, '')
    await w.settleAll()
    expect(w.panes.has(PANE)).toBe(false)
    expect(w.state.status).toBe('■ 2 trabajando · 0 en cola · 0 hechos')

    await dock($, '')
    await w.settleAll()
    expect(w.panes.has(PANE)).toBe(true)

    expect((await dock($, 'abc')).text).toContain('Uso: /dock')
    expect((await dock($, '50')).text).toBe('Confirmá el equipo de 50 en el Agent Dock.')
    expect((await dock($, 'haiku')).text).toContain('Modo: HAIKU')
    await w.settleAll()
    expect(contextOf(await $.prompt.submit(ask('Another request')))).toContain('Models (Haiku)')

    for (const release of w.state.agents.values()) release()
    await Promise.all(pending)
  })

  test('9. pasado el límite del motor, los que sobran esperan en cola y arrancan al liberarse un lugar', async ($, on) => {
    const w = world(on, {
      store: { dockSize: 5 },
      env: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3', CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY: '3' },
    })
    await startSession($)
    await $.prompt.submit(ask('Check five stores'))

    const pending = [1, 2, 3, 4, 5].map(i => $.tool.call(agentCall(`q${i}`, `Price check: Store ${i}`)))
    // La cola espera con $.clock.after: el reloj de prueba la hace avanzar.
    for (let i = 0; i < 20 && w.state.agents.size < 3; i++) {
      await w.clock.advance(1_000)
      await wait(2)
    }

    expect(w.state.status).toBe('■ 3 trabajando · 2 en cola · 0 hechos')
    expect(w.state.agents.size).toBe(3)

    w.state.agents.get('q1')!()
    for (let i = 0; i < 20 && w.state.agents.size < 4; i++) {
      await w.clock.advance(1_000)
      await wait(2)
    }
    expect(w.state.agents.size).toBe(4)

    for (let round = 0; round < 6; round++) {
      for (const release of w.state.agents.values()) release()
      await w.clock.advance(1_000)
      await wait(2)
    }
    for (const p of pending) expect((await p).deny).toBeUndefined()
  })

  test('10. resolveModel: cada modo elige el modelo correcto', async () => {
    const parent = 'claude-opus-5-5'
    // Óptimo: respeta lo pedido; sin pedido, Sonnet para los que heredan.
    expect(resolveModel('smart', 'haiku', parent, 'general-purpose', false)).toBe('haiku')
    expect(resolveModel('smart', 'opus', parent, 'general-purpose', false)).toBe('opus')
    expect(resolveModel('smart', undefined, parent, 'general-purpose', false)).toBe('sonnet')
    expect(resolveModel('smart', undefined, parent, 'explorer', false)).toBeUndefined()
    // Ahorro: Haiku por defecto, Opus baja a Sonnet.
    expect(resolveModel('lean', undefined, parent, 'general-purpose', false)).toBe('haiku')
    expect(resolveModel('lean', 'opus', parent, 'general-purpose', false)).toBe('sonnet')
    expect(resolveModel('lean', 'sonnet', parent, 'general-purpose', false)).toBe('sonnet')
    expect(resolveModel('lean', undefined, parent, 'judge', false)).toBe('sonnet')
    // Haiku y Mismo: todo igual.
    expect(resolveModel('fast', 'opus', parent, 'general-purpose', false)).toBe('haiku')
    expect(resolveModel('same', 'haiku', parent, 'general-purpose', false)).toBe(parent)
    // Un workflow que ya eligió no se toca.
    expect(resolveModel('fast', 'opus', parent, 'general-purpose', true)).toBe('opus')

    expect(parseMode('Óptimo')).toBe('smart')
    expect(parseMode('AHORRO')).toBe('lean')
    expect(parseMode('nada')).toBeNull()
    expect(restoreMode('fast')).toBe('fast')
    expect(restoreMode(undefined)).toBe('auto')
    expect(parseMode('auto')).toBe('auto')
    expect(resolveModel('auto', 'haiku', 'opus', 'general-purpose', false)).toBe('haiku')
    expect(resolveModel('auto', undefined, 'opus', 'general-purpose', false)).toBe('sonnet')

    let run = addQueued(addQueued(startRun('x'), 'a', 'A', 0), 'b', 'B', 0)
    run = setHelper(setHelper(run, 'a', { model: 'claude-opus-5-5' }), 'b', { model: 'haiku' })
    expect(tierMix(run)).toBe('O×1  H×1')
  })

  test('11. agent.spawn aplica el modo al subagente', async ($, on) => {
    const w = world(on, { store: { 'dock.mode': 'fast' } })
    await startSession($)
    const fast = await $.agent.spawn(spawn('opus') as never)
    expect(fast.model).toBe('haiku')

    await dock($, 'mismo')
    await w.settleAll()
    await $.agent.spawn(spawn('haiku') as never)

    await dock($, 'optimo')
    await w.settleAll()
    await $.agent.spawn(spawn(undefined) as never)
    await $.agent.spawn(spawn(undefined, 'explorer') as never)

    expect(w.state.spawned).toEqual(['haiku', 'claude-opus-5-5', 'sonnet', undefined])
  })

  test('12. al terminar un ayudante, el panel muestra sus tokens reales y el total por modelo', async ($, on) => {
    const w = world(on, { store: { dockSize: 3 } })
    await startSession($)
    await $.prompt.submit(ask('Audit the API'))

    const pending = $.tool.call(agentCall('u1', 'Map API routes'))
    await w.settleAll()
    await $.agent.spawn({ ...spawn('haiku'), tool_use_id: 'u1' } as never)
    await $.turn.complete({
      answer: 'done',
      durationMs: 10,
      isAborted: false,
      turnId: 't-sub',
      reason: 'answer',
      agentId: 'ag-1',
      usage: { model: 'claude-haiku-5-5', input_tokens: 1_200, output_tokens: 3_800, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 3_000 },
    } as never)
    w.state.agents.get('u1')!()
    await pending

    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    expect(await ui.find({ type: 'Text', text: '48k' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /TOKENS 48k\s+H 48k/ })).toBeDefined()
    await ui.unmount()

    // Un segundo turno del mismo ayudante (reanudado) suma, no pisa.
    await $.turn.complete({
      answer: 'more',
      durationMs: 10,
      isAborted: false,
      turnId: 't-sub-2',
      reason: 'answer',
      agentId: 'ag-1',
      usage: { model: 'claude-haiku-5-5', input_tokens: 2_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as never)
    const again = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    expect(await again.find({ type: 'Text', text: '50k' })).toBeDefined()
    await again.unmount()

    expect(formatTokens(950)).toBe('950')
    expect(formatTokens(1_240_000)).toBe('1.2M')
    expect(formatTokens(2_000_000)).toBe('2M')
  })

  test('13. una llamada rechazada por tope no deja su fila en cola: el pedido cierra', async ($, on) => {
    const w = world(on, { store: { dockSize: 2 } })
    await startSession($)
    await $.prompt.submit(ask('Three pieces'))
    const blocks = ['x1', 'x2', 'x3'].map(id => ({ type: 'tool_use', id, name: 'Agent', input: { description: `Piece ${id}`, prompt: 'x' } }))
    try {
      await $.session.append({ message: { type: 'assistant', role: 'assistant', content: blocks }, door: 'response', origin: { kind: 'model', model: 'test' }, uuid: 'u2' } as never)
    } catch {
      // Sin almacén de filas en el test.
    }

    const pending = blocks.slice(0, 2).map(b => $.tool.call(agentCall(b.id, b.input.description)))
    await w.settleAll()
    const third = await $.tool.call(agentCall('x3', 'Piece x3'))
    expect(third.deny).toContain('Equipo de 2')
    for (const release of w.state.agents.values()) release()
    await Promise.all(pending)
    await $.turn.complete(turnDone())
    await w.settleAll()

    expect(w.state.status).toMatch(/^■ 3 ayudantes terminaron Three pieces en .*\(1 trabados\)$/)
  })

  test('14. si el ayudante termina antes de que llegue su id, sus tokens no se pierden', async ($, on) => {
    const w = world(on, { store: { dockSize: 2 } })
    await startSession($)
    await $.prompt.submit(ask('Fast helper'))
    const pending = $.tool.call(agentCall('v1', 'Quick lookup'))
    await w.settleAll()

    // El turno del subagente termina antes de que spawn devuelva su agentId.
    await $.turn.complete({
      answer: 'done',
      durationMs: 1,
      isAborted: false,
      turnId: 't-fast',
      reason: 'answer',
      agentId: 'ag-1',
      usage: { model: 'claude-haiku-5-5', input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 12_000, cache_creation_input_tokens: 0 },
    } as never)
    await $.agent.spawn({ ...spawn('haiku'), tool_use_id: 'v1' } as never)
    w.state.agents.get('v1')!()
    await pending

    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    expect(await ui.find({ type: 'Text', text: '12k' })).toBeDefined()
    await ui.unmount()
  })

  test('17. títulos sin etiquetas pegadas y medidor gráfico exacto', async () => {
    expect(jobName('<pasted_content id="842d">\nlog\n</pasted_content>\nagregá el ajuste de prueba')).toBe('Agregá el ajuste de prueba')
    expect(jobName('<pasted_content id="842d">x</pasted_content>')).toBe('Tu pedido')
    expect(taskName('<pasted_content id="1">x</pasted_content> Revisar rutas de la API')).toBe('Revisar rutas de la API')

    let run = addQueued(startRun('x'), 'h1', 'Algo', 0)
    const h = run.helpers[0]!
    expect(meterCells({ ...h, status: 'done' }, 10, 0)).toEqual({ offset: 0, fill: 10 })
    expect(meterCells({ ...h, status: 'queued' }, 10, 0)).toEqual({ offset: 0, fill: 0 })
    expect(meterCells({ ...h, status: 'working', hasReported: true, percent: 60 }, 10, 0)).toEqual({ offset: 0, fill: 6 })
    for (let tick = 0; tick < 30; tick++) {
      const c = meterCells({ ...h, status: 'working', hasReported: false }, 10, tick)
      expect(c.offset + c.fill).toBeLessThanOrEqual(10)
    }
  })

  test('18. Codex: argumentos sin shell, eventos, tokens y marca X en la mezcla', async () => {
    const argv = codexArgv('codex', { sandbox: 'read-only', model: 'gpt-6-astra' })
    expect(argv).toEqual(['codex', 'exec', '--json', '--color', 'never', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '-m', 'gpt-6-astra', '-'])
    // Un modelo raro no se cuela como argumento.
    expect(codexArgv('codex', { sandbox: 'workspace-write', model: 'x; rm -rf /' })).not.toContain('-m')
    expect(codexArgv('codex', { sandbox: codexSandbox('danger-full-access'), worktree: true })).toEqual(
      ['codex', 'exec', '--json', '--color', 'never', '--skip-git-repo-check', '--ephemeral', '-s', 'danger-full-access', '--worktree', '-'],
    )
    expect(codexSandbox('lo que sea')).toBe('read-only')

    expect(parseCodexLine('{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"Listo"}}')).toEqual({ kind: 'message', text: 'Listo' })
    expect(parseCodexLine('{"type":"item.completed","item":{"id":"i0","type":"error","message":"Exceeded skills context budget"}}')).toBeNull()
    expect(parseCodexLine('{"type":"item.completed","item":{"id":"i2","type":"command_execution"}}')).toEqual({ kind: 'step' })
    expect(
      parseCodexLine('{"type":"turn.completed","usage":{"input_tokens":26073,"cached_input_tokens":13440,"cache_write_input_tokens":0,"output_tokens":5,"reasoning_output_tokens":7}}'),
    ).toEqual({ kind: 'usage', usage: { input: 12633, output: 12, cacheRead: 13440, cacheWrite: 0 } })
    expect(parseCodexLine('no json')).toBeNull()
    expect(parseCodexLine('{"type":"turn.failed","error":{"message":"quota"}}')).toEqual({ kind: 'error', text: 'quota' })

    let run = addQueued(startRun('x'), 'c1', 'Revisar rutas', 0)
    run = setHelper(run, 'c1', { model: codexModelLabel('gpt-6-astra') })
    run = addQueued(run, 'a1', 'Buscar archivos', 0)
    run = setHelper(run, 'a1', { model: 'claude-haiku-5-5' })
    expect(tierMix(run)).toBe('H×1  X×1')

    // Con Codex instalado, AUTO y ÓPTIMO lo ofrecen; MISMO no.
    expect(splitInstruction(10, 'auto', true)).toContain('mcp__agent-dock__codex')
    expect(splitInstruction(10, 'smart', true)).toContain('mcp__agent-dock__codex')
    expect(splitInstruction(10, 'same', true)).not.toContain('codex')
    expect(splitInstruction(10, 'auto', false)).not.toContain('codex')
  })

  test('19. la herramienta codex corre como fila propia: X, tokens y su último mensaje', async ($, on) => {
    world(on, { store: { dockSize: 10 } })
    const argvSeen: (readonly string[])[] = []
    let stdinSeen = ''
    on('process.run', () => ({ value: { exitCode: 0, stdout: 'codex-cli 0.174.0', stderr: '' } }) as never)
    on('process.spawn', async function* (_: unknown, e: { argv: readonly string[]; input?: string }) {
      argvSeen.push(e.argv)
      stdinSeen = e.input ?? ''
      // Partido a propósito en medio de una línea: el dock arma las líneas.
      yield { stream: 'stdout' as const, text: '{"type":"thread.started","thread_id":"t"}\n{"type":"item.completed","item":{"id":"i1","type":"comm' }
      yield { stream: 'stdout' as const, text: 'and_execution"}}\n{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"PONG"}}\n' }
      yield { stream: 'stdout' as const, text: '{"type":"turn.completed","usage":{"input_tokens":2000,"cached_input_tokens":500,"output_tokens":40,"reasoning_output_tokens":10}}\n' }
      return { value: { code: 0, signal: null } }
    } as never)
    await startSession($)

    const text = contextOf(await $.prompt.submit(ask('Revisá el proyecto')))
    expect(text).toContain('mcp__agent-dock__codex')

    const out = await $.tool.call({ tool: 'mcp__agent-dock__codex' as never, tool_use_id: 'c1', task: 'Revisar rutas API', prompt: 'Revisá las rutas', sandbox: 'read-only' } as never)
    expect((out as { result?: unknown }).result).toBe('PONG')
    expect(stdinSeen).toBe('Revisá las rutas')
    expect(argvSeen[0]).toContain('read-only')

    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    const texts = (await ui.findAll({ type: 'Text' })).map(t => String(t.text))
    expect(texts).toContain('Revisar rutas API')
    expect(texts).toContain('X')
    expect(texts.some(t => /1 HECHOS/.test(t))).toBe(true)
    expect(texts.some(t => /TOKENS 2/.test(t))).toBe(true)
    await ui.unmount()
  })

  test('20. codex que falla deja la fila trabada y Claude recibe el error', async ($, on) => {
    world(on)
    on('process.run', () => ({ value: { exitCode: 0, stdout: 'codex-cli', stderr: '' } }) as never)
    on('process.spawn', async function* () {
      yield { stream: 'stdout' as const, text: '{"type":"turn.failed","error":{"message":"usage limit"}}\n' }
      return { value: { code: 1, signal: null } }
    } as never)
    await startSession($)
    await $.prompt.submit(ask('Algo'))
    const out = await $.tool.call({ tool: 'mcp__agent-dock__codex' as never, tool_use_id: 'c2', task: 'Probar algo', prompt: 'x' } as never)
    expect(String((out as { deny?: unknown }).deny)).toContain('usage limit')
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    expect((await ui.findAll({ type: 'Text' })).some(t => /1 TRABADOS/.test(String(t.text)))).toBe(true)
    await ui.unmount()
  })

  test('21. codex en segundo plano vuelve enseguida, sobrevive a un pedido nuevo y avisa al terminar', async ($, on) => {
    const { state, settleAll } = world(on, { store: { dockSize: 10 } })
    let release = () => {}
    const gate = new Promise<void>(r => (release = r))
    const argvSeen: (readonly string[])[] = []
    on('process.run', () => ({ value: { exitCode: 0, stdout: 'codex-cli', stderr: '' } }) as never)
    on('process.spawn', async function* (_: unknown, e: { argv: readonly string[] }) {
      argvSeen.push(e.argv)
      await gate
      yield { stream: 'stdout' as const, text: '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"BUILD OK"}}\n' }
      return { value: { code: 0, signal: null } }
    } as never)
    await startSession($)
    await $.prompt.submit(ask('Armá el build'))

    const out = await $.tool.call({
      tool: 'mcp__agent-dock__codex' as never,
      tool_use_id: 'c3',
      task: 'Compilar el build',
      prompt: 'Compilá',
      sandbox: 'workspace-write',
      worktree: true,
      background: true,
    } as never)
    expect(String((out as { result?: unknown }).result)).toContain('segundo plano')
    await settleAll()
    expect(argvSeen[0]).toContain('--worktree')

    // Un pedido nuevo no borra la fila que sigue corriendo.
    await $.prompt.submit(ask('Otra cosa'))
    let ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    let texts = (await ui.findAll({ type: 'Text' })).map(t => String(t.text))
    expect(texts).toContain('Compilar el build')
    await ui.unmount()

    release()
    await settleAll()
    const notice = state.submitted.find(t => t.startsWith('Agent Dock · Codex terminó'))
    expect(notice).toContain('«Compilar el build»')
    expect(notice).toContain('BUILD OK')
    ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...DOCK })
    texts = (await ui.findAll({ type: 'Text' })).map(t => String(t.text))
    expect(texts.some(t => /1 HECHOS/.test(t))).toBe(true)
    await ui.unmount()
  })
})
