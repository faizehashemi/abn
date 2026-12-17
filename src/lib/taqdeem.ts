import type { Env } from '../types'
import { addDays } from './util'

// Taqdeem rules. Taqdeem is the internal assessment; it is separate from Achievements
// (external assessments).

/** Taqdeem is given within this many days of the date memorised (the teacher picks the day). */
export const TAQDEEM_GAP_DAYS = 20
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
