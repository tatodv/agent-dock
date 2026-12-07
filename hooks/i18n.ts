// Agent Dock: UI text in English (default) and Spanish.
// What Claude reads (context, tools, Codex notices) is always in English.

import type { DockLang, DockMode } from '../types'

export type { DockLang }
export const LANGS: readonly DockLang[] = ['en', 'es']

/** "es", "es_AR.UTF-8", "es-419" → 'es'; anything else → 'en'. */
export function langFromLocale(locale: unknown): DockLang {
  return typeof locale === 'string' && /^es([_.\-@]|$)/i.test(locale.trim()) ? 'es' : 'en'
}

/** "en" / "english" / "es" / "español" → language; anything else → null. */
export function parseLang(raw: unknown): DockLang | null {
  const t = typeof raw === 'string' ? raw.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '') : ''
  if (t === 'en' || t === 'english' || t === 'ingles') return 'en'
  if (t === 'es' || t === 'spanish' || t === 'espanol') return 'es'
  return null
}

export function restoreLang(saved: unknown): DockLang | null {
  return saved === 'en' || saved === 'es' ? saved : null
}

type ModeText = { label: string; hotkey: string; blurb: string }

export type Strings = {
  modes: Record<DockMode, ModeText>
  narrow: string
  badCustom: string
  badCommand: string
  commandDescription: string
  argumentHint: string
  toggled: string
  modeSet: (label: string, blurb: string) => string
  teamSet: (n: number) => string
  langSet: string
  confirmText: (n: number) => string
  teamLine: (size: number, slots: number, autoCap: number) => string
  badge: (working: number, queued: number, done: number, stuck: number) => string
  summary: (n: number, job: string, took: string, stuck: number) => string
  yourRequest: string
  helper: string
  other: string
  live: string
  done: string
  idle: string
  modeHead: string
  teamHead: string
  customChip: string
  customLabel: string
  customPlaceholder: string
  customSubmit: string
  bigTeam: (n: number) => string
  bigTeamNote: string
  confirmYes: (n: number) => string
  cancel: string
  noMission: string
  sendRequest: (team: string, mode: string) => string
  mission: string
  working: string
  queued: string
  doneCount: string
  stuck: string
  models: string
  tokens: string
  colTask: string
  colProgress: string
  colTime: string
  queuedShort: string
  fewer: string
  more: string
  waiting: string
  status: Record<'queued' | 'working' | 'done' | 'stuck', string>
  idleAlt: (mode: string, cap: number) => string
  missionAlt: (mode: string, job: string, pct: number, w: number, q: number, d: number, s: number) => string
}

const EN: Strings = {
  modes: {
    auto: { label: 'AUTO', hotkey: 'a', blurb: 'Claude picks how many and which model · Codex lends a hand' },
    smart: { label: 'OPTIMAL', hotkey: 'o', blurb: 'Opus orchestrates and judges · Sonnet analyzes · Haiku executes' },
    lean: { label: 'LEAN', hotkey: 'l', blurb: 'You judge · helpers on Haiku, Sonnet only when judgment is needed' },
    fast: { label: 'HAIKU', hotkey: 'h', blurb: 'Every helper on Haiku: the cheapest' },
    same: { label: 'SAME', hotkey: 's', blurb: 'Every helper on your own model' },
  },
  narrow: 'The window is too narrow for Agent Dock. Widen it or check the status bar.',
  badCustom: 'Type a whole number from 1 to 100',
  badCommand: 'Usage: /dock to open or fold · /dock 10 sets the cap · /dock auto|optimal|lean|haiku|same sets the mode · /dock en|es sets the language.',
  commandDescription: 'Agent Dock: open or fold the panel · /dock 10 sets the cap · /dock auto|optimal|lean|haiku|same sets the mode',
  argumentHint: '[1-100 | auto | optimal | lean | haiku | same | en | es]',
  toggled: 'Agent Dock: opened or folded.',
  modeSet: (label, blurb) => `Mode: ${label}. ${blurb}.`,
  teamSet: n => `Team: up to ${n}.`,
  langSet: 'Agent Dock language: English.',
  confirmText: n => `Confirm the team of ${n} in Agent Dock.`,
  teamLine: (size, slots, autoCap) =>
    `${size <= 1 ? `Claude decides how many, up to ${autoCap}` : `Up to ${size} per request`} · ${Math.min(size <= 1 ? slots : size, slots)} at a time`,
  badge: (w, q, d, s) => [`${w} working`, `${q} queued`, `${d} done`, ...(s > 0 ? [`${s} stuck`] : [])].join(' · '),
  summary: (n, job, took, stuck) => `${n} ${n === 1 ? 'helper finished' : 'helpers finished'} ${job} in ${took}${stuck > 0 ? ` (${stuck} stuck)` : ''}`,
  yourRequest: 'Your request',
  helper: 'Helper',
  other: 'other',
  live: 'LIVE',
  done: 'DONE',
  idle: 'IDLE',
  modeHead: 'MODE',
  teamHead: 'TEAM',
  customChip: 'OTHER',
  customLabel: 'How many helpers at most?',
  customPlaceholder: '1 to 100',
  customSubmit: 'Set',
  bigTeam: n => `BIG TEAM · ${n}`,
  bigTeamNote: 'It burns through your plan quickly. Go ahead?',
  confirmYes: n => `Yes, ${n}`,
  cancel: 'Cancel',
  noMission: 'No mission running.',
  sendRequest: (team, mode) => `Send a request. ${team}; mode ${mode}.`,
  mission: 'MISSION',
  working: 'WORKING',
  queued: 'QUEUED',
  doneCount: 'DONE',
  stuck: 'STUCK',
  models: 'MODELS',
  tokens: 'TOKENS',
  colTask: 'TASK',
  colProgress: 'PROGRESS',
  colTime: 'TIME',
  queuedShort: 'queue',
  fewer: 'Fewer helpers',
  more: 'More helpers',
  waiting: 'waiting for a request',
  status: { queued: 'queued', working: 'working', done: 'done', stuck: 'stuck' },
  idleAlt: (mode, cap) => `Agent Dock idle, mode ${mode}${cap > 1 ? `, up to ${cap} helpers` : ''}.`,
  missionAlt: (mode, job, pct, w, q, d, s) => `Agent Dock, mode ${mode}. ${job}: ${pct}%. ${w} working, ${q} queued, ${d} done, ${s} stuck. `,
}

const ES: Strings = {
  modes: {
    auto: { label: 'AUTO', hotkey: 'u', blurb: 'Claude decide cuántos y con qué modelo · Codex suma manos' },
    smart: { label: 'ÓPTIMO', hotkey: 'o', blurb: 'Opus orquesta y juzga · Sonnet analiza · Haiku ejecuta' },
    lean: { label: 'AHORRO', hotkey: 'a', blurb: 'Vos juzgás · ayudantes en Haiku, Sonnet solo si piden criterio' },
    fast: { label: 'HAIKU', hotkey: 'h', blurb: 'Todos los ayudantes en Haiku: lo más barato' },
    same: { label: 'MISMO', hotkey: 'm', blurb: 'Todos los ayudantes en tu mismo modelo' },
  },
  narrow: 'La ventana es muy angosta para el Agent Dock. Ensanchala o mirá la barra de estado.',
  badCustom: 'Escribí un entero de 1 a 100',
  badCommand: 'Uso: /dock para abrir o plegar · /dock 10 fija el tope · /dock auto|optimo|ahorro|haiku|mismo fija el modo · /dock en|es fija el idioma.',
  commandDescription: 'Agent Dock: abre o pliega el panel · /dock 10 fija el tope · /dock auto|optimo|ahorro|haiku|mismo fija el modo',
  argumentHint: '[1-100 | auto | optimo | ahorro | haiku | mismo | en | es]',
  toggled: 'Agent Dock: abierto o plegado.',
  modeSet: (label, blurb) => `Modo: ${label}. ${blurb}.`,
  teamSet: n => `Equipo: hasta ${n}.`,
  langSet: 'Idioma del Agent Dock: español.',
  confirmText: n => `Confirmá el equipo de ${n} en el Agent Dock.`,
  teamLine: (size, slots, autoCap) =>
    `${size <= 1 ? `Claude decide cuántos, hasta ${autoCap}` : `Hasta ${size} por pedido`} · ${Math.min(size <= 1 ? slots : size, slots)} a la vez`,
  badge: (w, q, d, s) => [`${w} trabajando`, `${q} en cola`, `${d} hechos`, ...(s > 0 ? [`${s} trabados`] : [])].join(' · '),
  summary: (n, job, took, stuck) => `${n} ${n === 1 ? 'ayudante terminó' : 'ayudantes terminaron'} ${job} en ${took}${stuck > 0 ? ` (${stuck} trabados)` : ''}`,
  yourRequest: 'Tu pedido',
  helper: 'Ayudante',
  other: 'otro',
  live: 'EN VIVO',
  done: 'LISTO',
  idle: 'EN ESPERA',
  modeHead: 'MODO',
  teamHead: 'EQUIPO',
  customChip: 'OTRO',
  customLabel: '¿Cuántos ayudantes como máximo?',
  customPlaceholder: '1 a 100',
  customSubmit: 'Fijar',
  bigTeam: n => `EQUIPO GRANDE · ${n}`,
  bigTeamNote: 'Gasta el plan rápido. ¿Seguimos?',
  confirmYes: n => `Sí, ${n}`,
  cancel: 'Cancelar',
  noMission: 'Sin misión en curso.',
  sendRequest: (team, mode) => `Mandá un pedido. ${team}; modo ${mode}.`,
  mission: 'MISIÓN',
  working: 'TRABAJANDO',
  queued: 'EN COLA',
  doneCount: 'HECHOS',
  stuck: 'TRABADOS',
  models: 'MODELOS',
  tokens: 'TOKENS',
  colTask: 'TAREA',
  colProgress: 'PROGRESO',
  colTime: 'TIEMPO',
  queuedShort: 'cola',
  fewer: 'Menos ayudantes',
  more: 'Más ayudantes',
  waiting: 'esperando un pedido',
  status: { queued: 'en cola', working: 'trabajando', done: 'hecho', stuck: 'trabado' },
  idleAlt: (mode, cap) => `Agent Dock en espera, modo ${mode}${cap > 1 ? `, hasta ${cap} ayudantes` : ''}.`,
  missionAlt: (mode, job, pct, w, q, d, s) => `Agent Dock, modo ${mode}. ${job}: ${pct}%. ${w} trabajando, ${q} en cola, ${d} hechos, ${s} trabados. `,
}

export const STRINGS: Record<DockLang, Strings> = { en: EN, es: ES }

export function t(lang: DockLang | undefined): Strings {
  return STRINGS[lang === 'es' ? 'es' : 'en']
}

/** Every alias /dock understands, in both languages. */
export const MODE_ALIASES: Record<string, DockMode> = {
  auto: 'auto',
  smart: 'smart',
  optimo: 'smart',
  optimal: 'smart',
  lean: 'lean',
  ahorro: 'lean',
  save: 'lean',
  fast: 'fast',
  haiku: 'fast',
  same: 'same',
  mismo: 'same',
}
