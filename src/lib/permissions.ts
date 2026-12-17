import type { Env, User } from '../types'

// Roles & permissions
// ───────────────────
// A role is a named bundle of permissions with a scope:
//   'all'      – applies to every teacher
//   'sections' – applies only to teachers in the sections the holder heads
// People can hold several roles. Two roles are built in:
//   Principal     – every permission, everywhere (cannot be edited; at least one person keeps it)
//   Section Head  – given automatically to everyone who heads a section; its permissions are editable
// Everyone, whatever their roles, can use their own profile, attendance, points, leave,
// timetable, leaderboard, announcements and self check-in.

export type PermissionKey = (typeof PERMISSIONS)[number]['key']

/** scoped: whether the permission can be limited to the sections someone heads. */
export const PERMISSIONS = [
  { key: 'teachers.view', group: 'Teachers', label: 'View teacher records (profile, points, attendance, timetable)', scoped: true },
  { key: 'teachers.manage', group: 'Teachers', label: 'Add / import teachers, edit profiles, reset passwords, disable accounts', scoped: false },
  { key: 'joining.approve', group: 'Teachers', label: 'Approve or reject joining requests', scoped: false },
  { key: 'sections.assign', group: 'Sections', label: "Assign teachers and section heads (Mas'ool) to sections", scoped: false },
  { key: 'sections.manage', group: 'Sections', label: 'Create and edit wings and sections', scoped: false },
  { key: 'points.submit', group: 'Merit / Demerit', label: 'Submit merit / demerit', scoped: true },
  { key: 'points.approve', group: 'Merit / Demerit', label: 'Approve or reject merit / demerit', scoped: true },
  { key: 'leave.approve', group: 'Leave', label: 'Approve, reject or cancel leave', scoped: true },
  { key: 'attendance.mark', group: 'Attendance', label: 'Mark and edit attendance, bulk upload', scoped: true },
  { key: 'attendance.view', group: 'Attendance', label: 'View attendance reports and check-ins', scoped: true },
  { key: 'timetable.view', group: 'Timetable', label: "View other teachers' timetables", scoped: true },
  { key: 'timetable.manage', group: 'Timetable', label: "Edit teachers' timetables", scoped: true },
  { key: 'periods.manage', group: 'Timetable', label: 'Edit the period bell schedule', scoped: false },
  { key: 'achievements.submit', group: 'Achievements', label: 'Submit achievements (external assessments) for approval', scoped: true },
  { key: 'achievements.approve', group: 'Achievements', label: 'Approve, reject or delete achievements', scoped: true },
  { key: 'taqdeem.conduct', group: 'Taqdeem', label: 'Take Taqdeem: mark done, replan, or ask for a reattempt', scoped: true },
  { key: 'notifications.send', group: 'Communication', label: 'Send notifications (browser pop-ups) to staff', scoped: false },
  { key: 'announcements.post', group: 'Communication', label: 'Post and delete announcements', scoped: false },
  { key: 'policies.manage', group: 'Communication', label: 'Edit organization policies', scoped: false },
  { key: 'settings.manage', group: 'System', label: 'Settings: check-in location, email log and test', scoped: false },
  { key: 'roles.manage', group: 'System', label: 'Manage roles and assign them to people', scoped: false },
] as const

const SCOPED = new Set<string>(PERMISSIONS.filter((p) => p.scoped).map((p) => p.key))
export const PERMISSION_KEYS = new Set<string>(PERMISSIONS.map((p) => p.key))

export type Access = {
  is_principal: boolean
  /** permission -> 'all' | 'sections' (widest grant wins) */
  perms: Record<string, 'all' | 'sections'>
  role_names: string[]
  /** Sections this person heads, with level and the wing's title for that level. */
  head_sections: { section_id: number; name: string; level: 'awwal' | 'saani'; title: string }[]
}

/** Loads roles, permissions and headships for a user (used for the logged-in user). */
export async function loadAccess(env: Env, userId: number): Promise<Access> {
  const [roles, heads] = await env.DB.batch([
    env.DB.prepare(
      `SELECT r.id, r.name, r.scope, r.system, rp.permission
         FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
        WHERE r.id IN (SELECT role_id FROM user_roles WHERE user_id = ?1)
           OR (r.system = 'section_head' AND EXISTS (SELECT 1 FROM section_heads WHERE user_id = ?1))`,
    ).bind(userId),
    env.DB.prepare(
      `SELECT sh.section_id, s.name, sh.level,
              CASE WHEN sh.level = 'saani' THEN COALESCE(w.deputy_title, 'Deputy Section Head') ELSE COALESCE(w.head_title, 'Section Head') END AS title
         FROM section_heads sh JOIN sections s ON s.id = sh.section_id LEFT JOIN wings w ON w.id = s.wing_id
        WHERE sh.user_id = ? ORDER BY COALESCE(w.sort, 999), s.sort, s.name`,
    ).bind(userId),
  ])
  const rows = roles.results as { id: number; name: string; scope: 'all' | 'sections'; system: string | null; permission: string | null }[]
  const access: Access = { is_principal: false, perms: {}, role_names: [], head_sections: heads.results as Access['head_sections'] }
  for (const r of rows) {
    if (!access.role_names.includes(r.name)) access.role_names.push(r.name)
    if (r.system === 'principal') access.is_principal = true
    if (!r.permission) continue
    const scope = SCOPED.has(r.permission) ? r.scope : 'all'
    if (access.perms[r.permission] !== 'all') access.perms[r.permission] = scope
  }
  return access
}

export const headSectionIds = (u: Pick<User, 'head_sections'>) => (u.head_sections ?? []).map((h) => h.section_id)

/** Where a permission applies for this user: 'all', the sections they head, or null (not granted). */
export function scopeOf(u: User, perm: PermissionKey): 'all' | number[] | null {
  if (u.is_principal) return 'all'
  const grant = u.perms?.[perm]
  if (!grant) return null
  if (grant === 'all') return 'all'
  const ids = headSectionIds(u)
  return ids.length ? ids : null
}

export function can(u: User, perm: PermissionKey): boolean {
  return scopeOf(u, perm) != null
}

/** Does `perm` cover this particular teacher (via 'all' or a shared headed section)? */
export function covers(u: User, perm: PermissionKey, target: Pick<User, 'section_ids'>): boolean {
  const scope = scopeOf(u, perm)
  if (scope == null) return false
  if (scope === 'all') return true
  return target.section_ids.some((id) => scope.includes(id))
}

/** True when the user holds any management permission (shows the management dashboard bits). */
export function isManager(u: User): boolean {
  return u.is_principal || Object.keys(u.perms ?? {}).length > 0
}

/** SQL condition limiting rows to teachers (users alias `alias`) a permission covers, or null for 'all'. */
export function scopeSql(user: User, perm: PermissionKey, alias = 'u'): { sql: string; args: number[] } | null {
  const scope = scopeOf(user, perm)
  if (scope === 'all') return null
  const ids = scope ?? []
  if (!ids.length) return { sql: '0', args: [] }
  return { sql: `EXISTS (SELECT 1 FROM user_sections us WHERE us.user_id = ${alias}.id AND us.section_id IN (${ids.map(() => '?').join(',')}))`, args: ids }
}
