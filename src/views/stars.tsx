import type { Child } from 'hono/jsx'
import { MILESTONES, milestoneLabel } from '../lib/milestones'
import { achievementSentence, type Achievement, type Range } from '../lib/achievements'
import { fmtDate } from '../lib/util'

// The achievements board: one gold eight-pointed star per milestone with its count,
// a range picker for the counts, and the latest achievements.

/** Points of an eight-pointed star in a 100×100 box (outer radius 49, inner 30). */
const STAR = Array.from({ length: 16 }, (_, i) => {
  const r = i % 2 ? 30 : 49
  const a = (Math.PI / 8) * i - Math.PI / 2
  return `${(50 + r * Math.cos(a)).toFixed(2)},${(50 + r * Math.sin(a)).toFixed(2)}`
}).join(' ')

export function Star(props: { count: number; lines: readonly string[]; gold?: boolean; href?: string }) {
  const body = (
    <>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <polygon points={STAR} class="star-shape" />
        <polygon points={STAR} class="star-shine" />
      </svg>
      <span class={`star-text${props.gold ? ' star-gold' : ''}`}>
        <b>{props.count}</b>
        {props.lines.map((l) => <small>{l}</small>)}
      </span>
    </>
  )
  return props.href ? <a class="star" href={props.href}>{body}</a> : <div class="star">{body}</div>
}

const PRESETS = [['all', 'All time'], ['year', 'This year'], ['month', 'This month'], ['30d', 'Last 30 days']] as const

export function RangePicker(props: { base: string; range: Range; extra?: string }) {
  const q = (k: string) => `${props.base}?range=${k}${props.extra ?? ''}`
  return (
    <div class="range-picker">
      {PRESETS.map(([k, l]) => <a href={q(k)} class={props.range.key === k ? 'active' : ''}>{l}</a>)}
      <details class={props.range.key === 'custom' ? 'active' : ''} open={props.range.key === 'custom'}>
        <summary>Custom</summary>
        <form method="get" action={props.base} class="range-form">
          <input type="hidden" name="range" value="custom" />
          <label>From<input type="date" name="from" value={props.range.from ?? ''} /></label>
          <label>To<input type="date" name="to" value={props.range.to ?? ''} /></label>
          <button class="btn btn-sm">Show</button>
        </form>
      </details>
    </div>
  )
}

export function StarsBoard(props: { counts: Record<string, number>; range: Range; base: string; starHref?: (key: string) => string; title?: Child }) {
  return (
    <section class="stars-board">
      <div class="stars-head">
        <h2>{props.title ?? 'Achievements'}</h2>
        <span class="stars-range">{props.range.label}</span>
      </div>
      <RangePicker base={props.base} range={props.range} />
      <div class="stars-grid">
        {MILESTONES.map((m) => <Star count={props.counts[m.key] ?? 0} lines={m.star} gold={m.key === 'hafiz'} href={props.starHref?.(m.key)} />)}
      </div>
    </section>
  )
}

export function AchievementList(props: { rows: Achievement[]; empty?: string; deleteUrl?: (a: Achievement) => string }) {
  if (!props.rows.length) return <div class="empty">{props.empty ?? 'No achievements in this period yet.'}</div>
  return (
    <ul class="ach-list">
      {props.rows.map((a) => (
        <li>
          <span class={`ach-dot${a.milestone === 'hafiz' ? ' ach-dot-gold' : ''}`}>★</span>
          <div class="grow">
            <div>{achievementSentence(a)}</div>
            <div class="muted small">{fmtDate(a.achieved_on)}{a.section_name ? ` · ${a.section_name}` : ''}</div>
          </div>
          {props.deleteUrl ? (
            <form method="post" action={props.deleteUrl(a)} data-confirm={`Delete this achievement? ${achievementSentence(a)}. It will no longer count.`}>
              <button class="btn btn-sm linklike point-delete-btn">Delete</button>
            </form>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

/** The three latest achievements as cards: student, stage, teacher. Newer ones push older ones out. */
export function LatestThree(props: { rows: Achievement[]; href: string }) {
  if (!props.rows.length) return <div class="empty">No achievements yet in this period.</div>
  return (
    <div class="latest3">
      {props.rows.slice(0, 3).map((a, i) => (
        <a class={`latest3-card${i === 0 ? ' latest3-new' : ''}`} href={props.href}>
          <span class="latest3-star">★</span>
          <span class="latest3-stage">{milestoneLabel(a.milestone)}</span>
          <b class="latest3-student">{a.student_name}</b>
          <span class="latest3-teacher">under the guidance of <b>{a.teacher_name}</b></span>
          <span class="latest3-date">{fmtDate(a.achieved_on)}</span>
        </a>
      ))}
    </div>
  )
}
