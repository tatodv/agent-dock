// Agent Dock state contract. Other mods can read it with
// $.state.get({ plugin: 'agent-dock', key: 'run' }).

export type DockHelperStatus = 'queued' | 'working' | 'done' | 'stuck'

/** Real helper tokens when it finishes (sum of all its calls). */
export type DockUsage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export type DockHelper = {
  /** tool_use_id of the Agent call. */
  id: string
  /** Description as Claude wrote it (to join with $.agent.list). */
  description: string
  /** Short visible name (3 to 5 words). */
  task: string
  status: DockHelperStatus
  percent: number
  hasReported: boolean
  /** id of the subagent's loop, once known. */
  agentId: string | null
  /** Model it started with (alias or id), once known. */
  model: string | null
  /** Tokens it spent, when it finished. */
  usage: DockUsage | null
  startedAt: number | null
  finishedAt: number | null
}

/**
 * auto: Claude decides how many helpers and which model, with Codex as support ·
 * smart: Optimal, each model for its job (Opus judges, Sonnet analyzes, Haiku executes) ·
 * lean: Savings, Haiku by default and Sonnet as the ceiling · fast: all Haiku · same: all your model
 */
export type DockMode = 'auto' | 'smart' | 'lean' | 'fast' | 'same'

/** UI language: English by default, Spanish if the system is in Spanish or with /dock es. */
export type DockLang = 'en' | 'es'

export type DockSettings = {
  size: number
  mode: DockMode
  lang: DockLang
  /** Size > 20 waiting for confirmation in the panel. */
  pendingSize: number | null
  isCustomOpen: boolean
}

export type DockRun = {
  job: string
  phase: 'idle' | 'running' | 'done'
  startedAt: number | null
  finishedAt: number | null
  helpers: DockHelper[]
  /** Calls to Agent that went past the cap in this request. */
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
