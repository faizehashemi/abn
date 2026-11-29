import type { Env } from '../types'

// Face matching, as in PMS HR.
// The browser runs face-api (@vladmandic/face-api, TinyFaceDetector + 68 landmarks + recogniser)
// and sends 128-number face descriptors; the server never sees raw video. A person's registered
// face is a small set of descriptors (users.face, JSON). Two faces match when the Euclidean
// distance between descriptors is ≤ face_max (default 0.5).

export const FACE_SET_MAX = 6          // descriptors kept per person
const DESC_LEN = 128

export type FaceSettings = { max: number; login: boolean }

export async function getFaceSettings(env: Env): Promise<FaceSettings> {
  const { results } = await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN ('face_max', 'face_login')`).all<{ key: string; value: string }>()
  const v = Object.fromEntries(results.map((r) => [r.key, r.value]))
  const max = Number(v.face_max)
  return { max: Number.isFinite(max) && max >= 0.35 && max <= 0.65 ? max : 0.5, login: v.face_login !== '0' }
}

export const okDesc = (d: unknown): d is number[] =>
  Array.isArray(d) && d.length === DESC_LEN && d.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 2)

/** Up to `max` valid descriptors from a request value (JSON string or array), rounded to 4 decimals. */
export function descriptorsFrom(raw: unknown, max = 3): number[][] {
  let v: unknown = raw
  if (typeof raw === 'string') { try { v = JSON.parse(raw) } catch { return [] } }
  const list = Array.isArray(v) && Array.isArray(v[0]) ? v : Array.isArray(v) && v.length === DESC_LEN ? [v] : []
  return (list as unknown[]).filter(okDesc).slice(0, max).map((d) => d.map((x) => Math.round(x * 1e4) / 1e4))
}

/** A stored face set (JSON) → list of descriptors. */
export function faceSet(stored: string | null | undefined): number[][] {
  if (!stored) return []
  try { return descriptorsFrom(JSON.parse(stored), FACE_SET_MAX) } catch { return [] }
}

export function faceDist(a: number[], b: number[]): number {
  if (a.length !== b.length) return 9
  let s = 0
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2
  return Math.sqrt(s)
}

/** Smallest distance between any registered descriptor and any sent descriptor (9 = no data). */
export function faceBest(set: number[][], sent: number[][]): number {
  let m = 9
  for (const a of set) for (const d of sent) m = Math.min(m, faceDist(a, d))
  return m
}

/**
 * Who is this? Ranks everyone with a registered face. Accepts only a clear winner: within
 * face_max and either the only candidate or well ahead of the runner-up (PMS HR's rule).
 */
export async function identify(env: Env, sent: number[][], max: number): Promise<{ id: number; dist: number } | { error: string }> {
  const { results } = await env.DB.prepare(`SELECT id, face FROM users WHERE status = 'active' AND face IS NOT NULL`).all<{ id: number; face: string }>()
  const ranked = results.map((r) => ({ id: r.id, dist: faceBest(faceSet(r.face), sent) })).sort((a, b) => a.dist - b.dist)
  const best = ranked[0]
  const next = ranked[1]
  if (!best || best.dist > max) return { error: 'Face not recognised. Make sure your face is registered, use good light and look straight at the camera.' }
  if (next && next.dist - best.dist < 0.04 && next.dist <= max + 0.06) return { error: 'Not sure who you are — more light, look straight at the camera and try again.' }
  return best
}

/** Simple per-key lockout (shared with face sign-in): 10 failures → 10 minutes. */
export async function tooManyTries(env: Env, key: string): Promise<boolean> {
  const row = await env.DB.prepare('SELECT n, until FROM login_fails WHERE key = ?').bind(key).first<{ n: number; until: number | null }>()
  return !!row?.until && row.until > Date.now()
}

export async function noteFailure(env: Env, key: string, limit = 10, lockMinutes = 10): Promise<void> {
  const row = await env.DB.prepare('SELECT n FROM login_fails WHERE key = ?').bind(key).first<{ n: number }>()
  const n = (row?.n ?? 0) + 1
  const until = n >= limit ? Date.now() + lockMinutes * 60000 : null
  await env.DB.prepare('INSERT INTO login_fails (key, n, until) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET n = excluded.n, until = excluded.until')
    .bind(key, n >= limit ? 0 : n, until).run()
}

export async function clearFailures(env: Env, key: string): Promise<void> {
  await env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind(key).run()
}
