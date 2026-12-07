// Agent Dock en Desktop, VS Code y móvil: una pantalla de terminal gráfica en SVG,
// al estilo btop: medidor grande, contadores con íconos, mezcla de modelos y un
// carril por ayudante con su insignia de modelo. Poco texto: lo que importa se ve.
// Ahí el texto va en fuente proporcional y los caracteres de bloque no alinean; un
// SVG sí elige monoespaciada y dibuja celdas exactas.
// Lógica pura: sin $. La animación (latido, cursor, barrido) es CSS dentro del SVG,
// así el documento solo cambia con el estado o el reloj, no en cada tick.

import type { DockHelper, DockRun } from '../types'
import {
  ACCENT,
  BADGES,
  BADGE_ORDER,
  RED,
  type Tier,
  clock,
  countByStatus,
  formatTokens,
  helperElapsed,
  meterCells,
  missionBar,
  overallPercent,
  tierMark,
  tierOf,
  tierTokens,
  totalTokens,
} from './dock-logic'

const FONT = "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"
const FS = 12.5
/** Ancho de una celda: 0.6 em, el de casi toda monoespaciada. */
const CW = FS * 0.6
const PAD_X = 16
const PAD_Y = 14

const BG = '#0C0D0A'
const INK = '#E7E2D4'
const DIM = '#878377'
/** Reglas y celdas vacías en contorno: 3,06:1 contra el fondo (mínimo 3:1 para gráficos). */
const FAINT = '#625F57'
/** Riel vacío de las barras. */
const TRACK = '#3A3933'
const STATUS_ES = { queued: 'en cola', working: 'trabajando', done: 'hecho', stuck: 'trabado' } as const
const TIER_ES: Record<Tier, string> = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable', codex: 'Codex', other: 'otro' }

export function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Recorta a `n` celdas con … (monoespaciada: un carácter, una celda). */
export function cells(text: string, n: number): string {
  const chars = [...text]
  if (chars.length <= n) return text
  if (n <= 1) return '…'
  return `${chars.slice(0, n - 1).join('').trimEnd()}…`
}

const STYLE = `
text { font-family: ${FONT}; font-size: ${FS}px; fill: ${INK}; white-space: pre; }
.dim { fill: ${DIM}; } .acc { fill: ${ACCENT}; } .red { fill: ${RED}; } .bg { fill: ${BG}; } .b { font-weight: 700; }
.big { font-size: 30px; font-weight: 700; letter-spacing: -1px; }
.sm { font-size: 12px; letter-spacing: .4px; }
.blink { animation: blink 1.05s steps(1) infinite; }
.pulse { animation: pulse 1.4s ease-in-out infinite; }
.sweep { animation: sweep 1.6s linear infinite; transform-box: fill-box; }
@keyframes blink { 50% { opacity: 0; } }
@keyframes pulse { 50% { opacity: .45; } }
@keyframes sweep { from { transform: translateX(-120%); } to { transform: translateX(420%); } }
@media (prefers-reduced-motion: reduce) { .blink, .pulse { animation: none; } .sweep { display: none; } }
`

type Svg = { source: string; alt: string; width: number; height: number }

function wrap(width: number, height: number, body: string, alt: string): Svg {
  const source =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="max-width:100%;height:auto" role="img">` +
    `<defs><style>${STYLE}</style>` +
    `<pattern id="scan" width="4" height="3" patternUnits="userSpaceOnUse"><rect width="4" height="1" fill="#FFFFFF" opacity=".025"/></pattern>` +
    `</defs>` +
    `<rect width="100%" height="100%" fill="${BG}"/>` +
    body +
    `<rect width="100%" height="100%" fill="url(#scan)" pointer-events="none"/>` +
    `</svg>`
  return { source, alt, width, height }
}

const f = (n: number) => n.toFixed(1)

function text(x: number, y: number, s: string, cls = '', anchor: 'start' | 'end' | 'middle' = 'start'): string {
  return `<text x="${f(x)}" y="${f(y)}"${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}${cls ? ` class="${cls}"` : ''}>${esc(s)}</text>`
}

/** Barra de celdas separadas: el look de un medidor de terminal. */
function segments(x: number, y: number, w: number, h: number, n: number, fills: readonly { from: number; to: number; color: string; cls?: string }[], hollow = false): string {
  const gap = 2
  const cw = (w - gap * (n - 1)) / n
  let out = ''
  for (let i = 0; i < n; i++) {
    const cx = x + i * (cw + gap)
    const fill = fills.find(p => i >= p.from && i < p.to)
    if (fill) out += `<rect x="${f(cx)}" y="${f(y)}" width="${f(cw)}" height="${h}" fill="${fill.color}"${fill.cls ? ` class="${fill.cls}"` : ''}/>`
    else if (hollow) out += `<rect x="${f(cx + 0.5)}" y="${f(y + 0.5)}" width="${f(cw - 1)}" height="${h - 1}" fill="none" stroke="${FAINT}"/>`
    else out += `<rect x="${f(cx)}" y="${f(y)}" width="${f(cw)}" height="${h}" fill="${TRACK}"/>`
  }
  return out
}

/** Barra indeterminada en celdas: alternadas tenues, más una banda que se mueve (oculta con reduce). */
function indeterminate(x: number, y: number, w: number, h: number, n: number): string {
  const gap = 2
  const cw = (w - gap * (n - 1)) / n
  let out = ''
  for (let i = 0; i < n; i++) {
    const cx = x + i * (cw + gap)
    out += `<rect x="${f(cx)}" y="${f(y)}" width="${f(cw)}" height="${h}" fill="${i % 2 === 0 ? ACCENT : TRACK}"${i % 2 === 0 ? ' fill-opacity=".35"' : ''}/>`
  }
  let band = ''
  for (let i = 0; i < 3; i++) band += `<rect x="${f(i * (cw + gap))}" width="${f(cw)}" height="${h}" fill="${ACCENT}"/>`
  out += `<svg x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${h}" overflow="hidden"><g class="sweep">${band}</g></svg>`
  return out
}

/** Insignia del modelo, de la tabla BADGES: forma propia en tinta, nunca el naranja del estado. */
function badge(x: number, y: number, tier: Tier | null, size = 15): string {
  const letter = tierMark(tier)
  const cx = x + size / 2
  const cy = y + size / 2
  const ty = y + size * 0.74
  const r = size / 2 - 0.5
  const square = (fill: string, stroke: string, extra = '') =>
    `<rect x="${f(x + 0.5)}" y="${f(y + 0.5)}" width="${size - 1}" height="${size - 1}" fill="${fill}" stroke="${stroke}"${extra}/>`
  const circle = (fill: string, stroke: string) => `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="${fill}" stroke="${stroke}"/>`
  switch (tier === null ? 'none' : BADGES[tier].shape) {
    case 'square':
      return square(INK, INK) + text(cx, ty, letter, 'b bg', 'middle')
    case 'circle':
      return circle(INK, INK) + text(cx, ty, letter, 'b bg', 'middle')
    case 'outline':
      return square('none', INK, ' stroke-width="1.5"') + text(cx, ty, letter, 'b', 'middle')
    case 'ring':
      return circle('none', INK) + text(cx, ty, letter, '', 'middle')
    case 'dashed':
      return square('none', INK, ' stroke-dasharray="2 1.5"') + text(cx, ty, letter, 'b', 'middle')
    default:
      return square('none', FAINT) + text(cx, ty, '·', 'dim', 'middle')
  }
}

/** Barra superior: marca, modo y estado. */
function topBar(width: number, y: number, modeLabel: string, status: { kind: 'live' | 'done' | 'idle'; clock?: string }): string {
  let out = `<rect x="${PAD_X}" y="${f(y + 3)}" width="9" height="9" fill="${ACCENT}" transform="rotate(45 ${PAD_X + 4.5} ${y + 7.5})"/>`
  out += text(PAD_X + 18, y + 12, 'AGENT DOCK', 'b sm')
  const mx = PAD_X + 18 + 10 * 7.8 + 10
  const mw = [...modeLabel].length * CW + 12
  out += `<rect x="${f(mx)}" y="${y}" width="${f(mw)}" height="16" fill="${INK}"/>` + text(mx + 6, y + 12, modeLabel, 'b bg sm')
  const right = width - PAD_X
  if (status.kind === 'live') {
    out += text(right, y + 12, status.clock ?? '', 'acc b', 'end')
    const dx = right - ([...(status.clock ?? '')].length * CW) - 12
    out += `<circle cx="${f(dx)}" cy="${y + 8}" r="4" fill="${ACCENT}" class="pulse"/>`
  } else if (status.kind === 'done') {
    out += text(right, y + 12, '✓ LISTO', 'b', 'end')
  } else {
    out += `<circle cx="${f(right - 4)}" cy="${y + 8}" r="3.5" fill="none" stroke="${DIM}"/>`
  }
  return out
}

/** Pantalla en reposo: prompt, cursor y la leyenda de insignias. */
export function idleScreen(opts: { cols: number; modeLabel: string; cap: number; hasCodex: boolean }): Svg {
  const width = Math.ceil(PAD_X * 2 + opts.cols * CW)
  let y = PAD_Y
  let body = topBar(width, y, opts.modeLabel, { kind: 'idle' })
  y += 34
  body += text(PAD_X, y, '$', 'acc b') + text(PAD_X + 2 * CW, y, 'esperando un pedido', 'dim')
  body += `<rect x="${f(PAD_X + 22 * CW)}" y="${y - 11}" width="${f(CW)}" height="14" fill="${ACCENT}" class="blink"/>`
  y += 22
  const legend = BADGE_ORDER.filter(t => t !== 'codex' || opts.hasCodex)
  let x = PAD_X
  for (const tier of legend) {
    const word = BADGES[tier].name
    const w = 21 + [...word].length * 7.4 + 16
    if (x > PAD_X && x + w > width - PAD_X) {
      x = PAD_X
      y += 22
    }
    body += badge(x, y - 11, tier) + text(x + 21, y, word, 'dim sm')
    x += w
  }
  const capText = opts.cap > 1 ? `≤ ${opts.cap}` : 'auto'
  if (x + [...capText].length * 7.4 < width - PAD_X) body += text(width - PAD_X, y, capText, 'dim sm', 'end')
  y += 16
  const alt = `Agent Dock en espera, modo ${opts.modeLabel}${opts.cap > 1 ? `, hasta ${opts.cap} ayudantes` : ''}.`
  return wrap(width, Math.ceil(y + PAD_Y - 4), body, alt)
}

export type ScreenOptions = { cols: number; now: number; modeLabel: string; live: boolean }

/** La misión: medidor grande, contadores, mezcla de modelos y un carril por ayudante. */
export function missionScreen(run: DockRun, opts: ScreenOptions): Svg {
  const { cols, now } = opts
  const width = Math.ceil(PAD_X * 2 + cols * CW)
  const inner = width - PAD_X * 2
  const c = countByStatus(run)
  const pct = overallPercent(run)
  const elapsed = clock((run.finishedAt ?? now) - (run.startedAt ?? now))
  let y = PAD_Y
  let body = topBar(width, y, opts.modeLabel, { kind: opts.live ? 'live' : run.phase === 'done' ? 'done' : 'idle', clock: elapsed })
  y += 30

  // ── Medidor grande ──
  body += text(PAD_X, y + 22, `${pct}%`, opts.live ? 'big acc' : 'big')
  const gx = PAD_X + 92
  const gw = inner - 92
  const N = Math.max(12, Math.min(40, Math.floor(gw / 11)))
  const mb = missionBar(run, N)
  body += segments(gx, y + 4, gw, 14, N, [
    { from: 0, to: mb.done, color: INK },
    { from: mb.done, to: mb.done + mb.working, color: ACCENT, cls: 'pulse' },
  ])
  body += text(gx, y + 33, cells(run.job || 'Tu pedido', Math.floor(gw / CW)), 'dim')
  y += 52

  // ── Contadores con íconos ──
  let x = PAD_X
  const counter = (glyph: string, n: number, cls: string, show = true) => {
    if (!show) return
    body += text(x, y, `${glyph} ${n}`, cls)
    x += ([...`${glyph} ${n}`].length + 2.5) * CW
  }
  counter('●', c.working, c.working > 0 ? 'acc b' : 'dim')
  counter('◌', c.queued, 'dim')
  counter('✓', c.done, c.done > 0 ? 'b' : 'dim')
  counter('✕', c.stuck, 'red b', c.stuck > 0)

  // Mezcla de modelos: barra apilada con insignias, y tokens.
  const tiers: Tier[] = ['opus', 'fable', 'sonnet', 'haiku', 'codex', 'other']
  const n = new Map<Tier, number>()
  for (const h of run.helpers) {
    const t = tierOf(h.model)
    if (t) n.set(t, (n.get(t) ?? 0) + 1)
  }
  const tok = tierTokens(run)
  const tokText = tok.total > 0 ? `Σ ${formatTokens(tok.total)} tok` : ''
  const right = width - PAD_X
  if (tokText) body += text(right, y, tokText, 'dim', 'end')
  const present = tiers.filter(t => n.has(t))
  if (present.length > 0) {
    let bx = right - (tokText ? ([...tokText].length + 2) * CW : 0) - present.length * 34
    if (bx > x) {
      for (const t of present) {
        body += badge(bx, y - 11, t, 13) + text(bx + 16, y, String(n.get(t)), 'sm')
        bx += 34
      }
    }
  }
  y += 14
  body += `<line x1="${PAD_X}" y1="${f(y)}" x2="${f(right)}" y2="${f(y)}" stroke="${FAINT}" stroke-dasharray="2 3"/>`
  y += 10

  // ── Carriles ──
  const LANE = 24
  const barW = Math.max(48, Math.min(150, Math.floor(inner * 0.24)))
  const timeW = 8 * CW
  const nameX = PAD_X + 24
  const barX = right - timeW - 10 - barW
  const nameCells = Math.max(6, Math.floor((barX - 12 - nameX) / CW))
  run.helpers.forEach((h: DockHelper, i: number) => {
    const ly = y + i * LANE
    const tier = tierOf(h.model)
    const isWorking = h.status === 'working'
    const isQueued = h.status === 'queued'
    const isStuck = h.status === 'stuck'
    if (isWorking) body += `<rect x="${PAD_X - 8}" y="${ly + 2}" width="2" height="${LANE - 6}" fill="${ACCENT}"/>`
    body += badge(PAD_X, ly + 3, tier)
    const name = cells(h.task, nameCells)
    body += text(nameX, ly + 15, name, isStuck ? 'red' : isWorking ? 'b' : isQueued ? 'dim' : '')

    const SEG = 12
    const m = meterCells(h, SEG, 0)
    const color = isStuck ? RED : isWorking ? ACCENT : INK
    if (isWorking && !h.hasReported) {
      // Sin avance conocido: celdas alternadas tenues (indeterminado, nunca un bloque que
      // parezca un porcentaje) y, si hay movimiento, una banda de tres celdas que recorre.
      body += indeterminate(barX, ly + 8, barW, 8, SEG)
    } else {
      body += segments(barX, ly + 8, barW, 8, SEG, [{ from: m.offset, to: m.offset + m.fill, color }], isQueued)
    }
    const tail = isStuck ? '✕' : h.status === 'done' && h.usage ? `${formatTokens(totalTokens(h.usage))} tok` : isQueued ? '' : clock(helperElapsed(h, now))
    body += text(right, ly + 15, tail, isStuck ? 'red b' : 'dim', 'end')
  })
  y += run.helpers.length * LANE + 4

  const alt =
    `Agent Dock, modo ${opts.modeLabel}. ${run.job || 'Tu pedido'}: ${pct}%. ` +
    `${c.working} trabajando, ${c.queued} en cola, ${c.done} hechos, ${c.stuck} trabados. ` +
    run.helpers.map((h, i) => `${i + 1}. ${h.task}, ${TIER_ES[tierOf(h.model) ?? 'other']}, ${STATUS_ES[h.status]}`).join('; ')
  return wrap(width, Math.ceil(y + PAD_Y - 6), body, alt)
}

/** Regla suelta para la cabecera en superficies gráficas. */
export function ruleScreen(cols: number, heavy: boolean): { source: string; width: number; height: number } {
  const width = Math.ceil(PAD_X * 2 + cols * CW)
  const height = heavy ? 6 : 5
  const y = height / 2
  const source =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="${heavy ? '#8A8A8A' : '#4A4A4A'}" stroke-width="${heavy ? 2 : 1}"${heavy ? '' : ' stroke-dasharray="2 3"'}/></svg>`
  return { source, width, height }
}
