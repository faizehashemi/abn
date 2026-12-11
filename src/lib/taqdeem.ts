import type { Env } from '../types'
import { addDays } from './util'

/** The Tahfeez milestones, in order. A student clears each one by giving Taqdeem to the Principal. */
export const MILESTONES = [
  { key: 'surah_balad', label: 'Surah al-Balad', star: ['Surah', 'al-Balad'] },
  { key: 'surah_inshiqaq', label: 'Surah al-Inshiqaq', star: ['Surah', 'al-Inshiqaq'] },
  { key: 'marhala_1', label: 'Marhala Ula', star: ['Marhala', 'Ula'] },
  { key: 'marhala_2', label: 'Marhala Saniya', star: ['Marhala', 'Saniya'] },
  { key: 'marhala_3', label: 'Marhala Salesa', star: ['Marhala', 'Salesa'] },
  { key: 'marhala_4', label: 'Marhala Rabea', star: ['Marhala', 'Rabea'] },
  { key: 'marhala_5', label: 'Marhala Khamesa', star: ['Marhala', 'Khamesa'] },
  { key: 'marhala_6', label: 'Marhala Sadesa', star: ['Marhala', 'Sadesa'] },
  { key: 'marhala_7', label: 'Marhala Sabea', star: ['Marhala', 'Sabea'] },
  { key: 'hafiz', label: 'Hifz ul Quran', star: ['Huffaz'] },
] as const
export type MilestoneKey = (typeof MILESTONES)[number]['key']
export const MILESTONE_KEYS = new Set<string>(MILESTONES.map((m) => m.key))
export const milestoneLabel = (k: string) => MILESTONES.find((m) => m.key === k)?.label ?? k

/** Taqdeem is given this many days after the portion was memorised. */
export const TAQDEEM_GAP_DAYS = 20
export const taqdeemDate = (memorized: string) => addDays(memorized, TAQDEEM_GAP_DAYS)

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
  sql: `${r.from ? ' AND t.passed_on >= ?' : ''}${r.to ? ' AND t.passed_on <= ?' : ''}`,
  args: [r.from, r.to].filter(Boolean) as string[],
})

/** Achievements (cleared taqdeems) per milestone in the range. */
export async function milestoneCounts(env: Env, r: Range): Promise<Record<string, number>> {
  const f = rangeSql(r)
  const { results } = await env.DB.prepare(`SELECT t.milestone, COUNT(*) AS n FROM taqdeem t WHERE t.status = 'passed'${f.sql} GROUP BY t.milestone`).bind(...f.args).all<{ milestone: string; n: number }>()
  return Object.fromEntries(results.map((x) => [x.milestone, x.n]))
}

export type Achievement = { id: number; milestone: string; student_name: string; student_its: string | null; teacher_id: number; teacher_name: string; section_name: string | null; passed_on: string }

export async function latestAchievements(env: Env, r: Range, limit = 5, milestone?: string | null): Promise<Achievement[]> {
  const f = rangeSql(r)
  const m = milestone && MILESTONE_KEYS.has(milestone) ? ' AND t.milestone = ?' : ''
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.milestone, t.student_name, t.student_its, t.teacher_id, u.full_name AS teacher_name, s.name AS section_name, t.passed_on
       FROM taqdeem t JOIN users u ON u.id = t.teacher_id LEFT JOIN sections s ON s.id = t.section_id
      WHERE t.status = 'passed'${f.sql}${m} ORDER BY t.passed_on DESC, t.updated_at DESC LIMIT ?`,
  ).bind(...f.args, ...(m ? [milestone] : []), limit).all<Achievement>()
  return results
}
