import type { Env } from '../types'
import { addDays } from './util'
import { milestoneLabel } from './milestones'

// Taqdeem rules. Taqdeem is the internal assessment; it is separate from Achievements
// (external assessments).

/** Taqdeem is given within this many days of the date memorised (the teacher picks the day). */
export const TAQDEEM_GAP_DAYS = 10
/** Latest allowed Taqdeem date for a memorised date (never earlier than today). */
export const taqdeemDate = (memorized: string) => addDays(memorized, TAQDEEM_GAP_DAYS)
export const latestTaqdeemDate = (memorized: string, today: string) => (taqdeemDate(memorized) < today ? today : taqdeemDate(memorized))

/** Result grades recorded when a Taqdeem is done. */
export const GRADES = [
  { key: 'mumtaz', label: 'Mumtaz' },
  { key: 'first', label: 'First grade' },
  { key: 'second', label: 'Second grade' },
  { key: 'third', label: 'Third grade' },
] as const
export const gradeLabel = (k: string | null | undefined) => GRADES.find((g) => g.key === k)?.label ?? ''

/** Taqdeem waiting on or before `today` (overdue + today), optionally for one teacher. */
export async function taqdeemDueCount(env: Env, today: string, teacherId?: number): Promise<number> {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM taqdeem WHERE status = 'scheduled' AND scheduled_on <= ?${teacherId ? ' AND teacher_id = ?' : ''}`)
    .bind(today, ...(teacherId ? [teacherId] : [])).first<{ n: number }>()
  return r?.n ?? 0
}

/** Taqdeem is given per Juz (Juz 1 … Juz 30); stored in taqdeem.milestone as 'juz_N'. */
export const JUZ = Array.from({ length: 30 }, (_, i) => ({ key: `juz_${i + 1}`, label: `Juz ${i + 1}` }))
export const JUZ_KEYS = new Set<string>(JUZ.map((j) => j.key))
/** Label of what a Taqdeem covers: "Juz 12" (older entries keep their milestone name). */
export const portionLabel = (k: string) => JUZ.find((j) => j.key === k)?.label ?? milestoneLabel(k)

/** When in the day a Taqdeem is taken. */
export const SLOTS = [
  { key: 'morning', label: 'Morning' },
  { key: 'period_1', label: 'Period 1' },
  { key: 'period_2', label: 'Period 2' },
  { key: 'period_3', label: 'Period 3' },
  { key: 'period_4', label: 'Period 4' },
] as const
export const SLOT_KEYS = new Set<string>(SLOTS.map((s) => s.key))
export const slotLabel = (k: string | null | undefined) => SLOTS.find((s) => s.key === k)?.label ?? ''
/** SQL ORDER BY piece: morning first, then periods 1–4, unset last. */
export const SLOT_ORDER = `CASE t.slot WHEN 'morning' THEN 0 WHEN 'period_1' THEN 1 WHEN 'period_2' THEN 2 WHEN 'period_3' THEN 3 WHEN 'period_4' THEN 4 ELSE 9 END`
