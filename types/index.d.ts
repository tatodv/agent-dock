// Contrato del estado de Agent Dock. Otros mods pueden leerlo con
// $.state.get({ plugin: 'agent-dock', key: 'run' }).

export type DockHelperStatus = 'queued' | 'working' | 'done' | 'stuck'

/** Tokens reales del ayudante al terminar (suma de todas sus llamadas). */
export type DockUsage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export type DockHelper = {
  /** tool_use_id de la llamada a Agent. */
  id: string
  /** Descripción tal como la escribió Claude (para unir con $.agent.list). */
  description: string
  /** Nombre corto visible (3 a 5 palabras). */
  task: string
  status: DockHelperStatus
  percent: number
  hasReported: boolean
  /** id del loop del subagente, una vez conocido. */
  agentId: string | null
  /** Modelo con el que arrancó (alias o id), una vez conocido. */
  model: string | null
  /** Tokens que gastó, cuando terminó. */
  usage: DockUsage | null
  startedAt: number | null
  finishedAt: number | null
}

/**
 * auto: Claude decide cuántos ayudantes y qué modelo, con Codex de apoyo ·
 * smart: Óptimo, cada modelo para lo suyo (Opus juzga, Sonnet analiza, Haiku ejecuta) ·
 * lean: Ahorro, Haiku por defecto y Sonnet como techo · fast: todo Haiku · same: todo tu modelo
 */
export type DockMode = 'auto' | 'smart' | 'lean' | 'fast' | 'same'

export type DockSettings = {
  size: number
  mode: DockMode
  /** Tamaño > 20 esperando confirmación en el panel. */
  pendingSize: number | null
  isCustomOpen: boolean
}

export type DockRun = {
  job: string
  phase: 'idle' | 'running' | 'done'
  startedAt: number | null
  finishedAt: number | null
  helpers: DockHelper[]
  /** Llamadas a Agent que pasaron el tope en este pedido. */
  agentCalls: number
}

declare module 'claude-code' {
  interface PluginState {
    'agent-dock': {
      settings: DockSettings
      run: DockRun
      tick: number
    }
  }
}
