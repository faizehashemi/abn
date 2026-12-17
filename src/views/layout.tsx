import type { Context } from 'hono'
import type { Child } from 'hono/jsx'
import { raw } from 'hono/html'
import type { AppEnv, User } from '../types'
import { takeFlash, todayISO, type Flash } from '../lib/util'
import { pendingCounts } from '../lib/queries'
import { unreadCount } from '../lib/notifications'
import { taqdeemDueCount } from '../lib/taqdeem'
import { achievementsPendingCount } from '../lib/achievements'
import { attendanceScope, attendanceViewScope, isTeacher, roleLabel } from '../lib/auth'
import { can, headSectionIds, scopeOf } from '../lib/permissions'
import { nameWords } from '../lib/crypto'

type NavItem = { href: string; label: string; badge?: number }

function navFor(user: User, pending: number, unread: number, taqdeemDue: number, achPending: number): NavItem[] {
  const teacher = isTeacher(user)
  const items: NavItem[] = [{ href: '/dashboard', label: 'Dashboard' }]
  if (teacher) items.push({ href: '/checkin', label: 'Check in' })
  items.push({ href: '/notifications', label: 'Notifications', badge: unread })
  if (can(user, 'joining.approve') || can(user, 'points.approve') || can(user, 'leave.approve')) items.push({ href: '/admin/approvals', label: 'Approvals', badge: pending })
  if (headSectionIds(user).length) items.push({ href: '/team', label: 'My Team' })
  if (can(user, 'teachers.view') || can(user, 'teachers.manage')) items.push({ href: '/admin/teachers', label: 'Teachers' })
  if (attendanceScope(user) != null) items.push({ href: '/attendance/mark', label: 'Attendance' })
  else if (attendanceViewScope(user) != null) items.push({ href: '/attendance/report', label: 'Attendance' })
  if (attendanceViewScope(user) != null) items.push({ href: '/attendance/checkins', label: 'Check-ins' })
  items.push({ href: '/timetable', label: 'Timetable' })
  items.push({ href: '/taqdeem', label: 'Taqdeem', badge: taqdeemDue })
  items.push({ href: '/leave', label: 'Leave' })
  items.push({ href: '/achievements', label: 'Achievements', badge: achPending })
  items.push({ href: '/leaderboard', label: 'Leaderboard' })
  if (teacher) items.push({ href: '/my/points', label: 'My Points' }, { href: '/my/attendance', label: 'My Attendance' })
  items.push({ href: can(user, 'announcements.post') ? '/admin/announcements' : '/announcements', label: 'Announcements' })
  if (can(user, 'notifications.send')) items.push({ href: '/admin/notify', label: 'Send notification' })
  if (can(user, 'sections.manage') || can(user, 'sections.assign')) items.push({ href: '/admin/sections', label: 'Sections' })
  if (can(user, 'roles.manage')) items.push({ href: '/admin/roles', label: 'Roles' })
  if (can(user, 'policies.manage')) items.push({ href: '/admin/policies', label: 'Policies' })
  if (can(user, 'settings.manage')) items.push({ href: '/admin/settings', label: 'School settings' })
  if (teacher) items.push({ href: '/profile', label: 'Profile' })
  items.push({ href: '/settings', label: 'My settings' })
  return items
}

export function Shell(props: { title: string; children: Child; bare?: boolean; flash?: Flash | null; user?: User | null; nav?: NavItem[]; path?: string; vapid?: string }) {
  const { title, children, user, nav, path, flash } = props
  return (
    <>
    {raw('<!doctype html>')}
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title} · ABN Teacher Portal</title>
        <link rel="icon" href="/logo.jpg" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@600;700&family=Inter:wght@400;500;600&display=swap" />
        <link rel="stylesheet" href="/styles.css" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <meta name="theme-color" content="#1d2b4a" />
        {user && props.vapid ? <meta name="push-key" content={props.vapid} /> : null}
        <script src="/app.js" defer></script>
      </head>
      <body class={props.bare ? 'bare' : ''}>
        {user && nav ? (
          <>
            <input type="checkbox" id="nav-toggle" class="nav-toggle" />
            <header class="topbar">
              <label for="nav-toggle" class="hamburger" aria-label="Menu">☰</label>
              <a href="/dashboard" class="brand">
                <img src="/logo.jpg" alt="ABN crest" />
                <span>
                  <strong>ABN Teacher Portal</strong>
                  <small>Ammar Baughe Nounehaal H.S. School</small>
                </span>
              </a>
              <div class="who">
                <span class="who-name">{user.full_name}</span>
                <span class="who-role">{roleLabel(user)}</span>
              </div>
            </header>
            <div class="frame">
              <nav class="sidenav">
                {nav.map((n) => (
                  <a href={n.href} class={path && (path === n.href || path.startsWith(n.href + '/')) ? 'active' : ''}>
                    {n.label}
                    {n.badge ? <span class="badge">{n.badge}</span> : null}
                  </a>
                ))}
                <form method="post" action="/logout">
                  <button type="submit" class="linklike">Log out</button>
                </form>
              </nav>
              <main class="content">
                {flash ? <div class={`flash flash-${flash.type}`}>{flash.msg}</div> : null}
                {children}
              </main>
            <dialog class="modal" id="notify-ask">
              <div class="modal-head">
                <img src="/logo.jpg" alt="" />
                <h2>Turn on notifications</h2>
              </div>
              <p id="notify-ask-text">Get a pop-up on this phone when the Principal sends a message, when your leave is decided, and for important updates.</p>
              <div class="row-actions">
                <button type="button" class="btn btn-primary" id="notify-allow">Allow notifications</button>
                <button type="button" class="btn" id="notify-later">Remind me later</button>
              </div>
            </dialog>
            </div>
          </>
        ) : (
          <main class="bare-main">
            {flash ? <div class={`flash flash-${flash.type}`}>{flash.msg}</div> : null}
            {children}
          </main>
        )}
      </body>
    </html>
    </>
  )
}

/** Render a full page inside the authenticated app shell. */
export async function page(c: Context<AppEnv>, title: string, body: Child, status: 200 | 400 | 403 | 404 = 200) {
  const user = c.get('user')
  let pending = 0
  if (user && (can(user, 'joining.approve') || can(user, 'points.approve') || can(user, 'leave.approve'))) {
    const p = await pendingCounts(c.env, user)
    pending = (can(user, 'joining.approve') ? p.users : 0) + (scopeOf(user, 'points.approve') ? p.points : 0) + (scopeOf(user, 'leave.approve') ? p.leave : 0)
  }
  const unread = user ? await unreadCount(c.env, user.id) : 0
  // Taqdeem badge: due today or overdue — all in scope for the Principal side, own students for a teacher.
  let taqdeemDue = 0, achPending = 0
  if (user) {
    const today = todayISO(c.env.TIMEZONE)
    achPending = await achievementsPendingCount(c.env, user)
    taqdeemDue = can(user, 'taqdeem.conduct') ? await taqdeemDueCount(c.env, today) : isTeacher(user) ? await taqdeemDueCount(c.env, today, user.id) : 0
  }
  const flash = takeFlash(c)
  return c.html(
    <Shell title={title} user={user} nav={user ? navFor(user, pending, unread, taqdeemDue, achPending) : undefined} path={c.req.path} flash={flash} vapid={c.env.VAPID_PUBLIC_KEY}>
      {body}
    </Shell>,
    status,
  )
}

/** Render a page without navigation (login, join, onboarding). */
export function barePage(c: Context<AppEnv>, title: string, body: Child, status: 200 | 400 | 401 | 403 = 200) {
  const flash = takeFlash(c)
  return c.html(
    <Shell title={title} bare flash={flash}>
      {body}
    </Shell>,
    status,
  )
}

// ---------- small shared components ----------

export function PageHead(props: { title: string; sub?: Child; actions?: Child }) {
  return (
    <div class="page-head">
      <div>
        <h1>{props.title}</h1>
        {props.sub ? <p class="muted">{props.sub}</p> : null}
      </div>
      {props.actions ? <div class="actions">{props.actions}</div> : null}
    </div>
  )
}

export function Avatar(props: { id: number; name: string; photo: string | null; size?: number }) {
  const size = props.size ?? 36
  const initials = nameWords(props.name).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')
  return props.photo ? (
    <img class="avatar" src={`/photo/${props.id}`} alt="" width={size} height={size} style={`width:${size}px;height:${size}px`} loading="lazy" />
  ) : (
    <span class="avatar avatar-initials" style={`width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px`}>{initials}</span>
  )
}

export function StatusPill(props: { status: string }) {
  return <span class={`pill pill-${props.status}`}>{props.status}</span>
}

export function Empty(props: { children: Child }) {
  return <div class="empty">{props.children}</div>
}
