import type { Env } from '../types'
import { addDays } from './util'

// Taqdeem rules. (Cleared Taqdeem feed Achievements — see lib/achievements.ts — but the two are
// separate modules and separate pages.)

/** Taqdeem is given this many days after the portion was memorised. */
export const TAQDEEM_GAP_DAYS = 20
export const taqdeemDate = (memorized: string) => addDays(memorized, TAQDEEM_GAP_DAYS)

/** Taqdeem waiting on or before `today` (overdue + today), optionally for one teacher. */
export async function taqdeemDueCount(env: Env, today: string, teacherId?: number): Promise<number> {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM taqdeem WHERE status = 'scheduled' AND scheduled_on <= ?${teacherId ? ' AND teacher_id = ?' : ''}`)
    .bind(today, ...(teacherId ? [teacherId] : [])).first<{ n: number }>()
  return r?.n ?? 0
}
