import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { page, PageHead, Empty } from '../views/layout'
import { SectionChecks } from '../views/components'
import { requirePerm } from '../lib/auth'
import { listSections } from '../lib/queries'
import { allStaff, notifyUsers, pushNotification, pushReady } from '../lib/notifications'
import { back, fmtDateTime, str } from '../lib/util'
import { escapeHtml, sendMails, wrapHtml } from '../lib/email'
import { idList, one } from '../lib/profile'

// ---------- everyone: inbox + device subscription (mounted at /notifications) ----------

const app = new Hono<AppEnv>()

app.get('/', async (c) => {
  const user = c.get('user')
  const { results } = await c.env.DB.prepare(
    `SELECT n.*, r.read_at, u.full_name AS sender FROM notification_recipients r JOIN notifications n ON n.id = r.notification_id
       LEFT JOIN users u ON u.id = n.created_by
      WHERE r.user_id = ? ORDER BY n.created_at DESC LIMIT 100`,
  ).bind(user.id).all<any>()
  const unread = results.filter((r) => !r.read_at).length
  return page(c, 'Notifications',
    <>
      <PageHead title="Notifications" sub={unread ? `${unread} unread` : 'All caught up'} actions={unread ? (
        <form method="post" action="/notifications/read-all"><button class="btn btn-sm">Mark all as read</button></form>
      ) : null} />
      <NotifyPanel ready={pushReady(c.env)} />
      {results.length === 0 ? <Empty>No notifications yet.</Empty> : (
        <div class="stack">
          {results.map((n) => (
            <a class={`card notice-card notif${n.read_at ? '' : ' unread'}`} href={`/notifications/${n.id}/open`}>
              <div class="notice-title">{!n.read_at ? <span class="pill pill-new">New</span> : null} {n.title}</div>
              {n.body ? <div class="notice-body">{n.body}</div> : null}
              <div class="muted small">{fmtDateTime(n.created_at, c.env.TIMEZONE)}{n.sender ? ` · ${n.sender}` : ''}</div>
            </a>
          ))}
        </div>
      )}
    </>,
  )
})

/** Device switch (filled in by app.js): status, "Turn on", "Send me a test". */
export function NotifyPanel(props: { ready: boolean }) {
  if (!props.ready) return null
  return (
    <section class="card notify-panel" id="notify-panel" hidden>
      <div class="grow">
        <b>Pop-up notifications on this device</b>
        <div class="muted small" id="notify-state">Checking…</div>
      </div>
      <div class="row-actions">
        <button type="button" class="btn btn-primary btn-sm" id="notify-on" hidden>Turn on</button>
        <form method="post" action="/notifications/test" id="notify-test" hidden><button class="btn btn-sm">Send me a test</button></form>
      </div>
    </section>
  )
}

app.get('/:id/open', async (c) => {
  const user = c.get('user')
  const id = Number(c.req.param('id'))
  const n = await c.env.DB.prepare(
    `SELECT n.url FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE n.id = ? AND r.user_id = ?`,
  ).bind(id, user.id).first<{ url: string | null }>()
  if (!n) return c.redirect('/notifications', 303)
  await c.env.DB.prepare(`UPDATE notification_recipients SET read_at = COALESCE(read_at, datetime('now')) WHERE notification_id = ? AND user_id = ?`).bind(id, user.id).run()
  return c.redirect(n.url && n.url.startsWith('/') && !n.url.startsWith('//') ? n.url : '/notifications', 303)
})

app.post('/read-all', async (c) => {
  await c.env.DB.prepare(`UPDATE notification_recipients SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL`).bind(c.get('user').id).run()
  return back(c, '/notifications', 'ok', 'All notifications marked as read.')
})

app.get('/count', async (c) => {
  const r = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM notification_recipients WHERE user_id = ? AND read_at IS NULL').bind(c.get('user').id).first<{ n: number }>()
  return c.json({ unread: r?.n ?? 0 })
})

app.post('/subscribe', async (c) => {
  const user = c.get('user')
  const body = await c.req.json<{ endpoint?: string; keys?: { p256dh?: string; auth?: string } }>().catch(() => ({} as any))
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint : ''
  const p256dh = body.keys?.p256dh ?? '', auth = body.keys?.auth ?? ''
  let ok = false
  try { ok = new URL(endpoint).protocol === 'https:' } catch { ok = false }
  if (!ok || endpoint.length > 1000 || !/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) return c.json({ ok: false }, 400)
  await c.env.DB.prepare(
    `INSERT INTO push_subs (user_id, endpoint, p256dh, auth, user_agent) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent, fails = 0`,
  ).bind(user.id, endpoint, p256dh, auth, (c.req.header('User-Agent') ?? '').slice(0, 200)).run()
  return c.json({ ok: true })
})

app.post('/unsubscribe', async (c) => {
  const body = await c.req.json<{ endpoint?: string }>().catch(() => ({} as any))
  if (typeof body.endpoint === 'string') await c.env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').bind(body.endpoint, c.get('user').id).run()
  return c.json({ ok: true })
})

app.post('/test', async (c) => {
  const user = c.get('user')
  const r = await notifyUsers(c.env, [user.id], { title: 'Test notification', body: 'Notifications are working on this device ✓', url: '/notifications', kind: 'system' })
  return back(c, '/notifications', r.pushed ? 'ok' : 'err', r.pushed ? `Sent to ${r.pushed} device${r.pushed === 1 ? '' : 's'}.` : 'No device received it. Turn on notifications on this device first.')
})

export default app

// ---------- Principal: send notifications (mounted at /admin/notify) ----------

export const notifyAdmin = new Hono<AppEnv>()
notifyAdmin.use('*', requirePerm('notifications.send'))

const LINKS = [
  ['', 'Notifications inbox'], ['/dashboard', 'Dashboard'], ['/announcements', 'Announcements'], ['/checkin', 'Check in'],
  ['/leave', 'Leave'], ['/timetable', 'Timetable'], ['/achievements', 'Achievements'], ['/taqdeem', 'Taqdeem'], ['/my/points', 'My Points'],
  ['/profile', 'Profile'], ['/leaderboard', 'Leaderboard'],
]

notifyAdmin.get('/', async (c) => {
  const sections = await listSections(c.env)
  const [{ results: people }, { results: history }, devices] = await Promise.all([
    c.env.DB.prepare(`SELECT id, full_name, its FROM users WHERE status = 'active' ORDER BY full_name COLLATE NOCASE`).all<{ id: number; full_name: string; its: string }>(),
    c.env.DB.prepare(
      `SELECT n.*, u.full_name AS sender, (SELECT COUNT(*) FROM notification_recipients r WHERE r.notification_id = n.id) AS total,
              (SELECT COUNT(*) FROM notification_recipients r WHERE r.notification_id = n.id AND r.read_at IS NOT NULL) AS read,
              (SELECT COUNT(*) FROM notification_recipients r WHERE r.notification_id = n.id AND r.pushed > 0) AS popped
         FROM notifications n LEFT JOIN users u ON u.id = n.created_by WHERE n.kind = 'message' ORDER BY n.created_at DESC LIMIT 30`,
    ).all<any>(),
    c.env.DB.prepare(`SELECT COUNT(DISTINCT user_id) AS people, COUNT(*) AS devices FROM push_subs`).first<{ people: number; devices: number }>(),
  ])
  return page(c, 'Send notification',
    <>
      <PageHead title="Send a notification" sub={pushReady(c.env)
        ? `Pops up on phones and computers where staff allowed notifications (${devices?.people ?? 0} people, ${devices?.devices ?? 0} devices so far) and always lands in their Notifications inbox.`
        : 'Browser pop-ups are not configured yet; messages land in the Notifications inbox.'} />
      <form method="post" action="/admin/notify" class="card stack">
        <label>Title<input name="title" required maxlength={120} placeholder="e.g. Staff meeting at 1:30 pm today" /></label>
        <label>Message<textarea name="body" rows={3} maxlength={1000} placeholder="Optional details"></textarea></label>
        <label>Opens when tapped
          <select name="url">{LINKS.map(([v, l]) => <option value={v}>{l}</option>)}</select>
        </label>
        <fieldset class="fieldset">
          <legend>Send to</legend>
          <div class="segmented">
            <label><input type="radio" name="to" value="all" checked /> <span>All staff</span></label>
            <label><input type="radio" name="to" value="teachers" /> <span>Teachers only</span></label>
            <label><input type="radio" name="to" value="sections" /> <span>Sections</span></label>
            <label><input type="radio" name="to" value="people" /> <span>Chosen people</span></label>
          </div>
          <details class="pick"><summary>Sections</summary><SectionChecks sections={sections} selected={[]} /></details>
          <details class="pick"><summary>People</summary>
            <div class="check-grid">{people.map((p) => <label class="check"><input type="checkbox" name="user_ids" value={String(p.id)} /> {p.full_name}</label>)}</div>
          </details>
        </fieldset>
        <label class="check"><input type="checkbox" name="email" value="1" checked /> Also send an email: "You have a new notification on the portal — open the app to see it"</label>
        <div class="remind-row">
          <label class="check"><input type="checkbox" name="remind" value="1" /> Remind until read — pop up again every few hours (8:30 am – 5:30 pm) for those who haven't opened it, for</label>
          <select name="days" aria-label="Remind for"><option value="1">today</option><option value="2">2 days</option><option value="3">3 days</option><option value="7">a week</option></select>
        </div>
        <div><button class="btn btn-primary" type="submit">Send notification</button></div>
      </form>
      <section class="card">
        <h2>Sent</h2>
        {history.length === 0 ? <Empty>Nothing sent yet.</Empty> : (
          <div class="table-wrap"><table class="table">
            <thead><tr><th>Notification</th><th>To</th><th>Read</th><th>Popped up</th><th>Sent</th><th></th></tr></thead>
            <tbody>
              {history.map((n) => (
                <tr>
                  <td><b>{n.title}</b>{n.remind ? <small class="muted"> · reminding until {n.remind_until}</small> : null}</td>
                  <td>{n.audience}</td>
                  <td>{n.read} / {n.total}</td>
                  <td>{n.popped}</td>
                  <td class="small">{fmtDateTime(n.created_at, c.env.TIMEZONE)}<br /><span class="muted">{n.sender}</span></td>
                  <td><a class="btn btn-sm" href={`/admin/notify/${n.id}`}>Who read</a></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
    </>,
  )
})

notifyAdmin.post('/', async (c) => {
  const user = c.get('user')
  const body = await c.req.parseBody({ all: true })
  const title = str(one(body, 'title'), 120)
  if (!title) return back(c, '/admin/notify', 'err', 'Give the notification a title.')
  const to = String(one(body, 'to') ?? 'all')
  let ids: number[] = []
  let audience = 'All staff'
  if (to === 'teachers') { ids = await allStaff(c.env, true); audience = 'All teachers' }
  else if (to === 'sections') {
    const secs = idList(body, 'section_ids')
    if (!secs.length) return back(c, '/admin/notify', 'err', 'Tick at least one section.')
    const { results } = await c.env.DB.prepare(
      `SELECT DISTINCT us.user_id AS id FROM user_sections us JOIN users u ON u.id = us.user_id WHERE u.status = 'active' AND us.section_id IN (${secs.map(() => '?').join(',')})
       UNION SELECT sh.user_id FROM section_heads sh WHERE sh.section_id IN (${secs.map(() => '?').join(',')})`,
    ).bind(...secs, ...secs).all<{ id: number }>()
    ids = results.map((r) => r.id)
    const names = (await listSections(c.env)).filter((s) => secs.includes(s.id)).map((s) => s.name)
    audience = names.join(', ')
  } else if (to === 'people') {
    ids = idList(body, 'user_ids')
    if (!ids.length) return back(c, '/admin/notify', 'err', 'Tick at least one person.')
    audience = `${ids.length} ${ids.length === 1 ? 'person' : 'people'}`
  } else ids = await allStaff(c.env)
  const url = String(one(body, 'url') ?? '')
  const r = await notifyUsers(c.env, ids, {
    title, body: str(one(body, 'body'), 1000), url: LINKS.some(([v]) => v === url) && url ? url : undefined,
    kind: 'message', audience, remind: one(body, 'remind') === '1', remindDays: Number(one(body, 'days')) || 1, createdBy: user.id,
  })
  let emailed = 0
  if (one(body, 'email') === '1' && ids.length) {
    const { results: people } = await c.env.DB.prepare(
      `SELECT full_name, email FROM users WHERE status = 'active' AND email IS NOT NULL AND email != '' AND id IN (${ids.map(() => '?').join(',')})`,
    ).bind(...ids).all<{ full_name: string; email: string }>()
    emailed = people.length
    const link = `${c.env.APP_URL}/notifications`
    c.executionCtx.waitUntil(sendMails(c.env, people.map((p) => ({
      to: p.email,
      subject: `New notification on the ABN Teacher Portal: ${title}`,
      text: `Dear ${p.full_name},\n\nYou have a new notification on the ABN Teacher Portal:\n\n${title}\n\nPlease open the app to see it: ${link}`,
      html: wrapHtml(c.env, 'You have a new notification', `<p>Dear ${escapeHtml(p.full_name)},</p><p>You have a new notification on the ABN Teacher Portal:</p><p style="font-size:16px"><b>${escapeHtml(title)}</b></p><p><a href="${link}" style="display:inline-block;background:#1d2b4a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Open the app to see it</a></p>`),
    }))))
  }
  return back(c, '/admin/notify', 'ok', `Sent to ${r.recipients} ${r.recipients === 1 ? 'person' : 'people'} · popped up on ${r.pushed} device${r.pushed === 1 ? '' : 's'}${emailed ? ` · emailed ${emailed}` : ''}.`)
})

notifyAdmin.get('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const n = await c.env.DB.prepare('SELECT * FROM notifications WHERE id = ?').bind(id).first<any>()
  if (!n) return c.notFound()
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.full_name, r.read_at, r.pushed, (SELECT COUNT(*) FROM push_subs p WHERE p.user_id = u.id) AS devices
       FROM notification_recipients r JOIN users u ON u.id = r.user_id WHERE r.notification_id = ? ORDER BY (r.read_at IS NOT NULL), u.full_name COLLATE NOCASE`,
  ).bind(id).all<any>()
  const unread = results.filter((r) => !r.read_at)
  return page(c, 'Notification',
    <>
      <PageHead title={n.title} sub={`${n.audience ?? ''} · sent ${fmtDateTime(n.created_at, c.env.TIMEZONE)} · read by ${results.length - unread.length} of ${results.length}`}
        actions={unread.length ? <form method="post" action={`/admin/notify/${id}/remind`}><button class="btn btn-sm btn-primary">Pop up again for the {unread.length} who haven't read</button></form> : null} />
      {n.body ? <section class="card"><div class="notice-body">{n.body}</div></section> : null}
      <section class="card table-wrap">
        <table class="table">
          <thead><tr><th>Name</th><th>Read</th><th>Pop-ups</th><th>Devices with notifications on</th></tr></thead>
          <tbody>
            {results.map((r) => (
              <tr>
                <td><a href={`/teachers/${r.id}`}>{r.full_name}</a></td>
                <td>{r.read_at ? fmtDateTime(r.read_at, c.env.TIMEZONE) : <span class="pill pill-pending">not yet</span>}</td>
                <td>{r.pushed}</td>
                <td>{r.devices ? r.devices : <span class="muted">none — not allowed yet</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p><a href="/admin/notify">← Back</a></p>
    </>,
  )
})

notifyAdmin.post('/:id/remind', async (c) => {
  const id = Number(c.req.param('id'))
  const { results } = await c.env.DB.prepare('SELECT user_id FROM notification_recipients WHERE notification_id = ? AND read_at IS NULL').bind(id).all<{ user_id: number }>()
  const n = await pushNotification(c.env, id, results.map((r) => r.user_id))
  return back(c, `/admin/notify/${id}`, 'ok', `Popped up again on ${n} device${n === 1 ? '' : 's'}.`)
})
