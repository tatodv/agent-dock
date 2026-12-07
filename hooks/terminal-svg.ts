// Agent Dock on Desktop, VS Code and mobile: a graphic terminal screen in SVG,
// btop style: big meter, counters with icons, model mix and a
// lane per helper with its model badge. Little text: what matters is seen.
// Text there uses a proportional font and block characters do not line up; an
// SVG does pick a monospace font and draws exact cells.
// Pure logic: no $. The animation (heartbeat, cursor, sweep) is CSS inside the SVG,
// so the document only changes with state or the clock, not on every tick.

import type { DockHelper, DockLang, DockRun } from '../types'
import { t } from './i18n'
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
/** Width of one cell: 0.6 em, the width of almost every monospace font. */
const CW = FS * 0.6
const PAD_X = 16
const PAD_Y = 14

const BG = '#0C0D0A'
const INK = '#E7E2D4'
const DIM = '#878377'
/** Rules and empty cells as outline: 3.06:1 against the background (minimum 3:1 for graphics). */
const FAINT = '#625F57'
/** Empty track of the bars. */
const TRACK = '#3A3933'
const TIER_NAME: Record<Exclude<Tier, 'other'>, string> = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable', codex: 'Codex' }

export function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Trims to `n` cells with … (monospace: one character, one cell). */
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

/** Bar of separate cells: the look of a terminal meter. */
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

/** Indeterminate bar in cells: faint alternating cells, plus a band that moves (hidden with reduce). */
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

/** Model badge, from the BADGES table: its own shape in ink, never the status orange. */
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

/** Top bar: brand, mode and status. */
function topBar(width: number, y: number, modeLabel: string, status: { kind: 'live' | 'done' | 'idle'; clock?: string }, lang: DockLang = 'en'): string {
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
    out += text(right, y + 12, `✓ ${t(lang).done}`, 'b', 'end')
  } else {
    out += `<circle cx="${f(right - 4)}" cy="${y + 8}" r="3.5" fill="none" stroke="${DIM}"/>`
  }
  return out
}

/** Resting screen: prompt, cursor and the badge legend. */
export function idleScreen(opts: { cols: number; modeLabel: string; cap: number; hasCodex: boolean; lang?: DockLang }): Svg {
  const s = t(opts.lang)
  const width = Math.ceil(PAD_X * 2 + opts.cols * CW)
  let y = PAD_Y
  let body = topBar(width, y, opts.modeLabel, { kind: 'idle' })
  y += 34
  body += text(PAD_X, y, '$', 'acc b') + text(PAD_X + 2 * CW, y, s.waiting, 'dim')
  body += `<rect x="${f(PAD_X + ([...s.waiting].length + 3) * CW)}" y="${y - 11}" width="${f(CW)}" height="14" fill="${ACCENT}" class="blink"/>`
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
  const alt = s.idleAlt(opts.modeLabel, opts.cap)
  return wrap(width, Math.ceil(y + PAD_Y - 4), body, alt)
}

export type ScreenOptions = { cols: number; now: number; modeLabel: string; live: boolean; lang?: DockLang }

/** The mission: big meter, counters, model mix and one lane per helper. */
export function missionScreen(run: DockRun, opts: ScreenOptions): Svg {
  const { cols, now } = opts
  const s = t(opts.lang)
  const job = run.job || s.yourRequest
  const width = Math.ceil(PAD_X * 2 + cols * CW)
  const inner = width - PAD_X * 2
  const c = countByStatus(run)
  const pct = overallPercent(run)
  const elapsed = clock((run.finishedAt ?? now) - (run.startedAt ?? now))
  let y = PAD_Y
  let body = topBar(width, y, opts.modeLabel, { kind: opts.live ? 'live' : run.phase === 'done' ? 'done' : 'idle', clock: elapsed }, opts.lang)
  y += 30

  // ── Big meter ──
  body += text(PAD_X, y + 22, `${pct}%`, opts.live ? 'big acc' : 'big')
  const gx = PAD_X + 92
  const gw = inner - 92
  const N = Math.max(12, Math.min(40, Math.floor(gw / 11)))
  const mb = missionBar(run, N)
  body += segments(gx, y + 4, gw, 14, N, [
    { from: 0, to: mb.done, color: INK },
    { from: mb.done, to: mb.done + mb.working, color: ACCENT, cls: 'pulse' },
  ])
  body += text(gx, y + 33, cells(job, Math.floor(gw / CW)), 'dim')
  y += 52

  // ── Counters with icons ──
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

  // Model mix: stacked bar with badges, and tokens.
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

  // ── Lanes ──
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
    const name = cells(h.task || s.helper, nameCells)
    body += text(nameX, ly + 15, name, isStuck ? 'red' : isWorking ? 'b' : isQueued ? 'dim' : '')

    const SEG = 12
    const m = meterCells(h, SEG, 0)
    const color = isStuck ? RED : isWorking ? ACCENT : INK
    if (isWorking && !h.hasReported) {
      // No known progress: faint alternating cells (indeterminate, never a block that
      // looks like a percentage) and, if there is motion, a three-cell band that travels.
      body += indeterminate(barX, ly + 8, barW, 8, SEG)
    } else {
      body += segments(barX, ly + 8, barW, 8, SEG, [{ from: m.offset, to: m.offset + m.fill, color }], isQueued)
    }
    const tail = isStuck ? '✕' : h.status === 'done' && h.usage ? `${formatTokens(totalTokens(h.usage))} tok` : isQueued ? '' : clock(helperElapsed(h, now))
    body += text(right, ly + 15, tail, isStuck ? 'red b' : 'dim', 'end')
  })
  y += run.helpers.length * LANE + 4

  const tierName = (tier: Tier | null) => (tier === null || tier === 'other' ? s.other : TIER_NAME[tier])
  const alt =
    s.missionAlt(opts.modeLabel, job, pct, c.working, c.queued, c.done, c.stuck) +
    run.helpers.map((h, i) => `${i + 1}. ${h.task || s.helper}, ${tierName(tierOf(h.model))}, ${s.status[h.status]}`).join('; ')
  return wrap(width, Math.ceil(y + PAD_Y - 6), body, alt)
}

/** Standalone rule for the header on graphic surfaces. */
export function ruleScreen(cols: number, heavy: boolean): { source: string; width: number; height: number } {
  const width = Math.ceil(PAD_X * 2 + cols * CW)
  const height = heavy ? 6 : 5
  const y = height / 2
  const source =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="${heavy ? '#8A8A8A' : '#4A4A4A'}" stroke-width="${heavy ? 2 : 1}"${heavy ? '' : ' stroke-dasharray="2 3"'}/></svg>`
  return { source, width, height }
}
