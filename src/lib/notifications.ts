import type { Env } from '../types'
import type { PermissionKey } from './permissions'
import { sendPush, type PushSub } from './webpush'
import { addDays, todayISO } from './util'

// Notifications: every message lands in the recipient's in-app inbox (/notifications) and is
// pushed as a browser pop-up to each device where they allowed notifications. Messages sent
// with "remind" pop up again every few hours (cron) until read or until remind_until.

export type NotifyInput = {
  title: string
  body?: string
  /** Portal path opened when the notification is clicked, e.g. "/leave". */
  url?: string
  kind?: 'message' | 'announcement' | 'leave' | 'points' | 'achievement' | 'taqdeem' | 'joining' | 'system'
  audience?: string
  remind?: boolean
  remindDays?: number
  createdBy?: number | null
}

export const pushReady = (env: Env) => !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY)

/** Creates a notification for these users and pushes it. Returns the id and counts. */
export async function notifyUsers(env: Env, userIds: number[], n: NotifyInput) {
  const ids = [...new Set(userIds)].filter((x) => Number.isInteger(x) && x > 0)
  if (!ids.length) return { id: null as number | null, recipients: 0, pushed: 0 }
  const until = n.remind ? addDays(todayISO(env.TIMEZONE), Math.max(0, Math.min(14, (n.remindDays ?? 1) - 1))) : null
  const row = await env.DB.prepare(
    `INSERT INTO notifications (title, body, url, kind, audience, remind, remind_until, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(n.title.slice(0, 120), (n.body ?? '').slice(0, 1000), n.url ?? null, n.kind ?? 'message', n.audience ?? null, n.remind ? 1 : 0, until, n.createdBy ?? null).first<{ id: number }>()
  const id = row!.id
  for (let i = 0; i < ids.length; i += 50) {
    await env.DB.batch(ids.slice(i, i + 50).map((u) => env.DB.prepare('INSERT OR IGNORE INTO notification_recipients (notification_id, user_id) VALUES (?, ?)').bind(id, u)))
  }
  const pushed = await pushNotification(env, id, ids)
  return { id, recipients: ids.length, pushed }
}

/** Pushes notification `id` to every device of these users. Returns the number of devices reached. */
export async function pushNotification(env: Env, id: number, userIds: number[]): Promise<number> {
  if (!pushReady(env) || !userIds.length) return 0
  const n = await env.DB.prepare('SELECT * FROM notifications WHERE id = ?').bind(id).first<{ id: number; title: string; body: string; url: string | null; kind: string }>()
  if (!n) return 0
  const subs: (PushSub & { id: number; user_id: number })[] = []
  for (let i = 0; i < userIds.length; i += 90) {
    const chunk = userIds.slice(i, i + 90)
    const { results } = await env.DB.prepare(`SELECT id, user_id, endpoint, p256dh, auth FROM push_subs WHERE user_id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all<PushSub & { id: number; user_id: number }>()
    subs.push(...results)
  }
  const keys = { publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!, subject: env.MAIL_FROM ? `mailto:${env.MAIL_FROM}` : env.APP_URL }
  const data = { id: n.id, title: n.title, body: n.body, url: `${env.APP_URL}${n.url ?? '/notifications'}`, tag: `abn-${n.id}` }
  const ok: number[] = [], gone: number[] = [], failed: number[] = []
  const reached = new Set<number>()
  // A few at a time: push services answer quickly; keep within the Worker's connection limit.
  for (let i = 0; i < subs.length; i += 6) {
    await Promise.all(subs.slice(i, i + 6).map(async (s) => {
      try {
        const status = await sendPush(s, data, keys)
        if (status >= 200 && status < 300) { ok.push(s.id); reached.add(s.user_id) }
        else if (status === 404 || status === 410) gone.push(s.id)
        else failed.push(s.id)
      } catch { failed.push(s.id) }
    }))
  }
  const stmts: D1PreparedStatement[] = []
  if (ok.length) stmts.push(env.DB.prepare(`UPDATE push_subs SET last_ok_at = datetime('now'), fails = 0 WHERE id IN (${ok.join(',')})`))
  if (gone.length) stmts.push(env.DB.prepare(`DELETE FROM push_subs WHERE id IN (${gone.join(',')})`))
  if (failed.length) stmts.push(env.DB.prepare(`UPDATE push_subs SET fails = fails + 1 WHERE id IN (${failed.join(',')})`), env.DB.prepare('DELETE FROM push_subs WHERE fails >= 10'))
  if (reached.size) stmts.push(env.DB.prepare(`UPDATE notification_recipients SET pushed = pushed + 1, last_pushed_at = datetime('now') WHERE notification_id = ? AND user_id IN (${[...reached].join(',')})`).bind(id))
  if (stmts.length) await env.DB.batch(stmts)
  return ok.length
}

/** Cron: pop "remind until read" notifications up again for everyone who has not read them. */
export async function sendReminders(env: Env) {
  const today = todayISO(env.TIMEZONE)
  const { results } = await env.DB.prepare(
    `SELECT id FROM notifications WHERE remind = 1 AND remind_until >= ? AND created_at < datetime('now', '-90 minutes')`,
  ).bind(today).all<{ id: number }>()
  for (const n of results) {
    const { results: who } = await env.DB.prepare(
      `SELECT user_id FROM notification_recipients WHERE notification_id = ? AND read_at IS NULL
         AND (last_pushed_at IS NULL OR last_pushed_at < datetime('now', '-150 minutes'))`,
    ).bind(n.id).all<{ user_id: number }>()
    if (who.length) await pushNotification(env, n.id, who.map((w) => w.user_id))
  }
}

export async function unreadCount(env: Env, userId: number): Promise<number> {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM notification_recipients WHERE user_id = ? AND read_at IS NULL').bind(userId).first<{ n: number }>()
  return r?.n ?? 0
}

/**
 * Everyone who holds `perm` for a teacher in `sectionIds`: Principals, holders of a role granting
 * it school-wide, and — for section-scoped grants — those who head one of the sections.
 */
export async function usersWithPermission(env: Env, perm: PermissionKey, sectionIds: number[] = []): Promise<number[]> {
  const secs = sectionIds.length ? sectionIds : [-1]
  const ph = secs.map(() => '?').join(',')
  const { results } = await env.DB.prepare(
    `SELECT ur.user_id AS id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.system = 'principal'
     UNION
     SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN role_permissions rp ON rp.role_id = r.id
      WHERE rp.permission = ?1 AND r.scope = 'all'
     UNION
     SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN role_permissions rp ON rp.role_id = r.id
      WHERE rp.permission = ?1 AND r.scope = 'sections' AND EXISTS (SELECT 1 FROM section_heads sh WHERE sh.user_id = ur.user_id AND sh.section_id IN (${ph}))
     UNION
     SELECT sh.user_id FROM section_heads sh WHERE sh.section_id IN (${ph})
        AND EXISTS (SELECT 1 FROM roles r JOIN role_permissions rp ON rp.role_id = r.id WHERE r.system = 'section_head' AND rp.permission = ?1)`,
  ).bind(perm, ...secs, ...secs).all<{ id: number }>()
  const ids = results.map((r) => r.id)
  if (!ids.length) return []
  const { results: active } = await env.DB.prepare(`SELECT id FROM users WHERE status = 'active' AND id IN (${ids.join(',')})`).all<{ id: number }>()
  return active.map((a) => a.id)
}

/** All active staff (optionally only teachers). */
export async function allStaff(env: Env, teachersOnly = false): Promise<number[]> {
  const { results } = await env.DB.prepare(`SELECT id FROM users WHERE status = 'active'${teachersOnly ? ` AND role != 'coordinator'` : ''}`).all<{ id: number }>()
  return results.map((r) => r.id)
}
