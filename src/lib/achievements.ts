import type { Env, User } from '../types'
import { scopeOf, scopeSql } from './permissions'
import { MILESTONE_KEYS, milestoneLabel } from './milestones'
import { addDays } from './util'

// Achievements: EXTERNAL assessments a student cleared (submitted, then approved by the Principal),
// counted per milestone for a date range, and listed as "Marhala Ula cleared by … under the guidance
// of …". Separate from Taqdeem, which is the internal assessment.

/** "Marhala Ula cleared by Ali under the guidance of M Huzaifa". */
export function achievementSentence(a: { milestone: string; student_name: string; teacher_name: string }) {
  return a.milestone === 'hafiz'
    ? `Hifz ul Quran completed by ${a.student_name} under the guidance of ${a.teacher_name}`
    : `${milestoneLabel(a.milestone)} cleared by ${a.student_name} under the guidance of ${a.teacher_name}`
}

// ---------- date range for the counts ----------

export type Range = { key: string; from: string | null; to: string | null; label: string }
const ISO = /^\d{4}-\d{2}-\d{2}$/

/** ?range=all|year|month|custom (&from=&to=). Default: all time. */
export function parseRange(q: { range?: string; from?: string; to?: string }, today: string): Range {
  const key = q.range ?? 'all'
  if (key === 'month') { const m = today.slice(0, 7); return { key, from: `${m}-01`, to: today, label: 'This month' } }
  if (key === 'year') return { key, from: `${today.slice(0, 4)}-01-01`, to: today, label: `This year (${today.slice(0, 4)})` }
  if (key === '30d') return { key, from: addDays(today, -29), to: today, label: 'Last 30 days' }
  if (key === 'custom') {
    const from = q.from && ISO.test(q.from) ? q.from : null
    const to = q.to && ISO.test(q.to) ? q.to : null
    if (from || to) return { key, from, to, label: `${from ?? 'start'} – ${to ?? 'today'}` }
  }
  return { key: 'all', from: null, to: null, label: 'All time' }
}

const rangeSql = (r: Range) => ({
  sql: `${r.from ? ' AND a.achieved_on >= ?' : ''}${r.to ? ' AND a.achieved_on <= ?' : ''}`,
  args: [r.from, r.to].filter(Boolean) as string[],
})

/** Approved achievements per milestone in the range. */
export async function milestoneCounts(env: Env, r: Range): Promise<Record<string, number>> {
  const f = rangeSql(r)
  const { results } = await env.DB.prepare(`SELECT a.milestone, COUNT(*) AS n FROM achievements a WHERE a.status = 'approved'${f.sql} GROUP BY a.milestone`).bind(...f.args).all<{ milestone: string; n: number }>()
  return Object.fromEntries(results.map((x) => [x.milestone, x.n]))
}

export type Achievement = { id: number; milestone: string; student_name: string; student_its: string | null; teacher_id: number; teacher_name: string; section_name: string | null; achieved_on: string; notes?: string | null; status?: string; submitter?: string | null }

export async function latestAchievements(env: Env, r: Range, limit = 5, milestone?: string | null): Promise<Achievement[]> {
  const f = rangeSql(r)
  const m = milestone && MILESTONE_KEYS.has(milestone) ? ' AND a.milestone = ?' : ''
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.milestone, a.student_name, a.student_its, a.teacher_id, u.full_name AS teacher_name, s.name AS section_name, a.achieved_on, a.notes
       FROM achievements a JOIN users u ON u.id = a.teacher_id LEFT JOIN sections s ON s.id = a.section_id
      WHERE a.status = 'approved'${f.sql}${m} ORDER BY a.achieved_on DESC, a.id DESC LIMIT ?`,
  ).bind(...f.args, ...(m ? [milestone] : []), limit).all<Achievement>()
  return results
}

/** Badge count for the menu: achievements waiting for this person's approval. */
export async function achievementsPendingCount(env: Env, user: User): Promise<number> {
  const scope = scopeOf(user, 'achievements.approve')
  if (!scope) return 0
  const f = scopeSql(user, 'achievements.approve', 'u')
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM achievements a JOIN users u ON u.id = a.teacher_id WHERE a.status = 'pending'${f ? ` AND ${f.sql}` : ''}`).bind(...(f?.args ?? [])).first<{ n: number }>()
  return r?.n ?? 0
}
