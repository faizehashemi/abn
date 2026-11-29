import type { Context, MiddlewareHandler } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import type { AppEnv, Env, User } from '../types'
import { randomToken, sha256Hex } from './crypto'
import { SECTION_IDS_SQL, SECTION_NAMES_SQL } from './queries'
import { parseIds } from './util'
import { can, covers, loadAccess, scopeOf, type PermissionKey } from './permissions'

const COOKIE = 'abn_session'
const SESSION_DAYS = 30

export const USER_SELECT = `SELECT u.*, ${SECTION_NAMES_SQL} AS section_name, ${SECTION_IDS_SQL} AS section_ids_csv,
  (SELECT GROUP_CONCAT(sh.section_id) FROM section_heads sh WHERE sh.user_id = u.id) AS head_ids_csv FROM users u`

/** Header label: "Principal", the head title with sections ("Mas'ool Awwal · Marhala 1, Marhala 2"), a role name, or "Teacher". */
export function roleLabel(u: Pick<User, 'is_principal' | 'head_sections' | 'role_names' | 'role'>): string {
  if (u.is_principal) return 'Principal'
  const heads = u.head_sections ?? []
  if (heads.length) {
    const titles = [...new Set(heads.map((h) => h.title))]
    return titles.map((t) => `${t} · ${heads.filter((h) => h.title === t).map((h) => h.name).join(', ')}`).join(' · ')
  }
  if (u.role_names?.length) return u.role_names.join(', ')
  return u.role === 'coordinator' ? 'Administration' : 'Teacher'
}

type UserRow = Omit<User, 'section_ids' | 'head_section_ids'> & { section_ids_csv: string | null; head_ids_csv: string | null }

export function hydrateUser(row: UserRow): User
export function hydrateUser(row: UserRow | null): User | null
export function hydrateUser(row: UserRow | null): User | null {
  if (!row) return null
  const { section_ids_csv, head_ids_csv, ...rest } = row
  return { ...rest, section_ids: parseIds(section_ids_csv), head_section_ids: parseIds(head_ids_csv) }
}

export async function getUserById(env: Env, id: number): Promise<User | null> {
  return hydrateUser(await env.DB.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(id).first<UserRow>())
}

/** A user with roles, permissions and headships loaded (needed for access checks on someone else). */
export async function getUserWithAccess(env: Env, id: number): Promise<User | null> {
  const u = await getUserById(env, id)
  return u ? { ...u, ...(await loadAccess(env, u.id)) } : null
}

export async function createSession(c: Context<AppEnv>, userId: number) {
  const token = randomToken()
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400
  await c.env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(token), userId, expires)
    .run()
  setCookie(c, COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    maxAge: SESSION_DAYS * 86400,
  })
}

export async function destroySession(c: Context<AppEnv>) {
  const token = getCookie(c, COOKIE)
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run()
  deleteCookie(c, COOKIE, { path: '/' })
}

async function sessionUser(c: Context<AppEnv>): Promise<User | null> {
  const token = getCookie(c, COOKIE)
  if (!token) return null
  const row = await c.env.DB.prepare(
    `${USER_SELECT} JOIN sessions se ON se.user_id = u.id WHERE se.token_hash = ? AND se.expires_at > ?`,
  )
    .bind(await sha256Hex(token), Math.floor(Date.now() / 1000))
    .first<UserRow>()
  if (!row || row.status !== 'active') return null
  const user = hydrateUser(row)
  return { ...user, ...(await loadAccess(c.env, user.id)) }
}

/** Rejects cross-site form posts (defence in depth on top of SameSite=Lax cookies). */
export const originCheck: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    const origin = c.req.header('Origin')
    if (origin && origin !== 'null' && new URL(origin).host !== new URL(c.req.url).host) {
      return c.text('Cross-site request blocked', 403)
    }
  }
  await next()
}

/** Requires a logged-in active user and enforces the onboarding order: consent → profile. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await sessionUser(c)
  if (!user) return c.redirect('/login', 303)
  c.set('user', user)

  if (!user.is_principal && user.role !== 'coordinator') {
    const path = c.req.path
    const exempt = path === '/logout' || path.startsWith('/photo/')
    if (!exempt) {
      if (!user.consent_at && path !== '/policies') return c.redirect('/policies', 303)
      if (user.consent_at && !user.profile_complete && path !== '/profile/complete') return c.redirect('/profile/complete', 303)
    }
  }
  await next()
}

/** 403 unless the user holds the permission (anywhere). */
export function requirePerm(...perms: PermissionKey[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('user')
    if (!perms.some((p) => can(user, p))) return c.text('Forbidden: you do not have permission for this page.', 403)
    await next()
  }
}

export async function currentUser(c: Context<AppEnv>): Promise<User | null> {
  return sessionUser(c)
}

// ---------- access rules ----------

/** Teachers are listed on rosters/leaderboard; Principal-only/admin accounts ('coordinator') are not. */
export const isTeacher = (u: Pick<User, 'role'>) => u.role !== 'coordinator'

/** Can `viewer` see the full record (profile, points history, attendance) of `target`? */
export function canViewTeacher(viewer: User, target: Pick<User, 'id' | 'section_ids'>): boolean {
  return viewer.id === target.id || covers(viewer, 'teachers.view', target)
}

/** Can `viewer` give merit/demerit to `target`? Never to themselves or to non-teaching accounts. */
export function canGivePoints(viewer: User, target: Pick<User, 'id' | 'section_ids' | 'role'>): boolean {
  if (!isTeacher(target) || viewer.id === target.id) return false
  return covers(viewer, 'points.submit', target)
}

/** Whose attendance a user may mark: 'all', a list of section ids, or null. */
export function attendanceScope(u: User): 'all' | number[] | null {
  return scopeOf(u, 'attendance.mark')
}

/** Whose attendance a user may view (marking implies viewing). */
export function attendanceViewScope(u: User): 'all' | number[] | null {
  const view = scopeOf(u, 'attendance.view')
  const mark = scopeOf(u, 'attendance.mark')
  if (view === 'all' || mark === 'all') return 'all'
  const ids = [...new Set([...(view ?? []), ...(mark ?? [])])]
  return ids.length ? ids : null
}
