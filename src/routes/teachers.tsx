import { Hono } from 'hono'
import type { AppEnv, PointRow, User } from '../types'
import { page, PageHead, Avatar, Empty, StatusPill } from '../views/layout'
import { AttendanceCalendar, AttendanceSummary, PointsTable, ProfileForm, ScoreCards, SectionChecks } from '../views/components'
import { canGivePoints, canViewTeacher, getUserById, isTeacher } from '../lib/auth'
import { can, covers, headSectionIds } from '../lib/permissions'
import { notifyUsers, usersWithPermission } from '../lib/notifications'
import { attendanceCounts, listSections, scoreboard, teacherTotals } from '../lib/queries'
import { ATT_TOTALS, back, currentMonth, fmtDate, isISODate, isMonth, monthBounds, str, todayISO } from '../lib/util'
import { notifyPointsApproved } from './admin'

const app = new Hono<AppEnv>()

// ---------- section head: my team ----------

app.get('/team', async (c) => {
  const user = c.get('user')
  const headed = headSectionIds(user)
  if (!headed.length) {
    return page(c, 'My Team', <><PageHead title="My Team" /><Empty>You do not head any section yet. The Principal assigns section heads on the Sections page.</Empty></>)
  }
  const rows = await scoreboard(c.env, headed)
  const canGive = can(user, 'points.submit')
  const { results: requests } = await c.env.DB.prepare(
    `SELECT p.*, t.full_name AS teacher_name FROM points p JOIN users t ON t.id = p.teacher_id
      WHERE p.requested_by = ? ORDER BY p.created_at DESC LIMIT 30`,
  ).bind(user.id).all<PointRow>()
  return page(c, 'My Team',
    <>
      <PageHead title={`My Team · ${(user.head_sections ?? []).map((h) => h.name).join(', ')}`} sub="Teachers in the sections you head. Select a teacher to view their full record." />
      <div class="card table-wrap">
        {rows.length === 0 ? <Empty>No teachers in your section(s) yet.</Empty> : (
          <table class="table">
            <thead><tr><th>Teacher</th><th>ITS</th><th class="num">Merits</th><th class="num">Demerits</th><th class="num">Score</th><th>Rank</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr>
                  <td class="who-cell"><Avatar id={r.id} name={r.full_name} photo={r.photo_key} size={30} /><a href={`/teachers/${r.id}`}>{r.full_name}</a>{r.id === user.id ? <span class="pill pill-me">You</span> : null}</td>
                  <td>{r.its}</td>
                  <td class="num merit">+{r.merits}</td>
                  <td class="num demerit">−{r.demerits}</td>
                  <td class="num"><b>{r.score}</b></td>
                  <td>#{r.rank}</td>
                  <td class="row-actions">
                    {r.id !== user.id && canGive ? (
                      <>
                        <a class="btn btn-sm btn-merit" href={`/teachers/${r.id}?give=merit#give`}>+ Merit</a>
                        <a class="btn btn-sm btn-demerit" href={`/teachers/${r.id}?give=demerit#give`}>− Demerit</a>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <section class="card">
        <h2>My recent requests</h2>
        {requests.length === 0 ? <Empty>You have not submitted any merit/demerit requests yet.</Empty> : (
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Date</th><th>Teacher</th><th>Points</th><th>Reason</th><th>Status</th></tr></thead>
              <tbody>
                {requests.map((p) => (
                  <tr>
                    <td>{fmtDate(p.event_date)}</td>
                    <td><a href={`/teachers/${p.teacher_id}`}>{p.teacher_name}</a></td>
                    <td class={p.kind}>{p.kind === 'merit' ? '+' : '−'}{p.points} {p.kind}</td>
                    <td>{p.reason}{p.review_note ? <div class="muted small">Principal: {p.review_note}</div> : null}</td>
                    <td><StatusPill status={p.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>,
  )
})

// ---------- teacher detail (coordinator: anyone; head: own section) ----------

async function loadVisible(c: any): Promise<{ viewer: User; target: User } | Response> {
  const viewer = c.get('user') as User
  const id = Number(c.req.param('id'))
  const target = Number.isInteger(id) ? await getUserById(c.env, id) : null
  if (!target) return c.notFound()
  if (viewer.id === target.id && isTeacher(target)) return c.redirect('/my/points', 303)
  const admin = can(viewer, 'roles.manage') || can(viewer, 'teachers.manage') || can(viewer, 'sections.assign')
  if (!canViewTeacher(viewer, target) && !admin) return c.text('Forbidden: this teacher is not in the sections you can see.', 403)
  return { viewer, target }
}

app.get('/teachers/:id', async (c) => {
  const r = await loadVisible(c)
  if (r instanceof Response) return r
  const { viewer, target: t } = r
  const tz = c.env.TIMEZONE
  const month = isMonth(c.req.query('month')) ? c.req.query('month')! : currentMonth(tz)
  const { start, end } = monthBounds(month)
  const approveOwn = covers(viewer, 'points.approve', t)
  const mayAssign = can(viewer, 'sections.assign'), mayRoles = can(viewer, 'roles.manage'), mayManage = can(viewer, 'teachers.manage')

  const [totals, pts, att, monthCounts, allCounts] = await Promise.all([
    teacherTotals(c.env, t.id),
    c.env.DB.prepare(
      `SELECT p.*, u.full_name AS requester_name FROM points p JOIN users u ON u.id = p.requested_by
        WHERE p.teacher_id = ? ORDER BY p.event_date DESC, p.id DESC`,
    ).bind(t.id).all<PointRow>(),
    c.env.DB.prepare('SELECT date, status FROM attendance WHERE teacher_id = ? AND date BETWEEN ? AND ?').bind(t.id, start, end).all<{ date: string; status: string }>(),
    attendanceCounts(c.env, t.id, start, end),
    attendanceCounts(c.env, t.id),
  ])
  const records = Object.fromEntries(att.results.map((x) => [x.date, x.status]))
  const give = c.req.query('give') === 'demerit' ? 'demerit' : 'merit'
  const sections = mayAssign || mayManage ? await listSections(c.env) : []
  const { results: roles } = mayRoles
    ? await c.env.DB.prepare(`SELECT r.id, r.name, r.scope, r.system, (SELECT 1 FROM user_roles ur WHERE ur.role_id = r.id AND ur.user_id = ?) AS has FROM roles r WHERE r.system IS NULL OR r.system = 'principal' ORDER BY r.system IS NULL, r.name`).bind(t.id).all<any>()
    : { results: [] as any[] }
  const { results: heads } = await c.env.DB.prepare(
    `SELECT s.name, CASE WHEN sh.level = 'saani' THEN w.deputy_title ELSE w.head_title END AS title FROM section_heads sh JOIN sections s ON s.id = sh.section_id LEFT JOIN wings w ON w.id = s.wing_id WHERE sh.user_id = ?`,
  ).bind(t.id).all<{ name: string; title: string | null }>()

  return page(c, t.full_name,
    <>
      <div class="profile-head card">
        <Avatar id={t.id} name={t.full_name} photo={t.photo_key} size={84} />
        <div class="grow">
          <h1>{t.full_name}</h1>
          <p class="muted">ITS {t.its} · {isTeacher(t) ? 'Teacher' : 'Administration'} · {t.section_name ?? 'No section'} · <StatusPill status={t.status} />
            {t.tadreeb ? <span class="pill pill-approved">Tadreeb ul Huffaz ✓</span> : <span class="pill pill-pending">Tadreeb ul Huffaz: not yet</span>}</p>
          {heads.length ? <p class="heads-line">Heads: {heads.map((h) => `${h.name} (${h.title ?? 'Section Head'})`).join(' · ')}</p> : null}
          <div class="kv-grid">
            <div><span>Phone</span>{t.phone ? <a href={`tel:${t.phone}`}>{t.phone}</a> : '—'}</div>
            <div><span>Email</span>{t.email ? <a href={`mailto:${t.email}`}>{t.email}</a> : '—'}</div>
            <div><span>Date of joining</span>{fmtDate(t.date_of_joining)}</div>
            <div><span>Qualification</span>{t.qualification ?? '—'}</div>
            <div><span>Designation</span>{t.designation ?? '—'}</div>
            <div><span>Subjects</span>{t.subjects ?? '—'}</div>
            <div class="span-all"><span>Address</span>{t.address ?? '—'}</div>
          </div>
        </div>
      </div>

      <ScoreCards {...totals} />

      <div class="grid-2">
        {canGivePoints(viewer, t) ? (
          <section class="card" id="give">
            <h2>Add Merit / Demerit</h2>
            <p class="muted small">{approveOwn ? 'You can approve merit / demerit for this teacher, so your entry is approved immediately.' : 'Your request will be sent for approval.'}</p>
            <form method="post" action={`/teachers/${t.id}/points`} class="stack">
              <div class="segmented">
                <label><input type="radio" name="kind" value="merit" checked={give === 'merit'} /> <span>+ Merit</span></label>
                <label><input type="radio" name="kind" value="demerit" checked={give === 'demerit'} /> <span>− Demerit</span></label>
              </div>
              <label>Number of points<input type="number" name="points" min={1} max={100} value="1" required /></label>
              <label>Date<input type="date" name="event_date" value={todayISO(tz)} max={todayISO(tz)} required /></label>
              <label>Reason<textarea name="reason" rows={2} maxlength={300} required placeholder="e.g. late coming, excellent board results"></textarea></label>
              <button class="btn btn-primary" type="submit">{approveOwn ? 'Add entry' : 'Send for approval'}</button>
            </form>
          </section>
        ) : null}
        <section class="card">
          <h2>Attendance</h2>
          <AttendanceSummary {...monthCounts} label="month" />
          <AttendanceCalendar month={month} records={records} baseUrl={`/teachers/${t.id}`} today={todayISO(tz)} />
          <p class="muted small">All-time: {ATT_TOTALS.map((a) => `${a.statuses.reduce((n, s) => n + (allCounts[s] ?? 0), 0)} ${a.code}`).join(' · ')}</p>
        </section>
      </div>

      <section class="card">
        <h2>Merit / Demerit history</h2>
        <PointsTable rows={pts.results} showStatus showRequester
          deleteUrl={(p) => (approveOwn || (p.status === 'pending' && p.requested_by === viewer.id) ? `/teachers/${t.id}/points/${p.id}/delete` : null)} />
        {approveOwn ? <p class="muted small">You can delete any entry here; a deleted entry no longer counts in the score.</p> : null}
      </section>

      {mayAssign || mayRoles || mayManage ? (
        <section class="card">
          <h2>Account &amp; permissions</h2>
          <form method="post" action={`/admin/teachers/${t.id}/access`} class="stack">
            {mayAssign ? (
              <fieldset class="fieldset">
                <input type="hidden" name="sections_form" value="1" />
                <legend>Sections taught in <span class="hint">a teacher can belong to several · section heads are set on the Sections page</span></legend>
                <SectionChecks sections={sections} selected={t.section_ids} />
              </fieldset>
            ) : null}
            {mayRoles ? (
              <fieldset class="fieldset">
                <input type="hidden" name="roles_form" value="1" />
                <legend>Roles <a class="hint" href="/admin/roles">what each role can do →</a></legend>
                <div class="check-grid">
                  {roles.map((r) => (
                    <label class="check">
                      <input type="checkbox" name="role_ids" value={String(r.id)} checked={!!r.has} /> {r.name}
                      <span class="muted small">{r.system === 'principal' ? ' (everything)' : r.scope === 'sections' ? ' (own sections)' : ''}</span>
                    </label>
                  ))}
                </div>
                <label class="inline-label">Account type
                  <select name="kind">
                    <option value="teacher" selected={isTeacher(t)}>Teacher (on rosters, attendance, leaderboard)</option>
                    <option value="admin" selected={!isTeacher(t)}>Administration only (not a teacher)</option>
                  </select>
                </label>
              </fieldset>
            ) : null}
            {mayManage && t.id !== viewer.id ? (
              <label class="inline-label">
                <input type="hidden" name="status_form" value="1" />
                Account status
                <select name="status">
                  <option value="active" selected={t.status === 'active'}>Active</option>
                  <option value="disabled" selected={t.status === 'disabled'}>Disabled</option>
                </select>
              </label>
            ) : null}
            <div><button class="btn btn-primary" type="submit">Save</button></div>
          </form>
          {mayManage ? (
            <div class="row-actions" style="margin-top:12px">
              <form method="post" action={`/admin/teachers/${t.id}/reset-password`} data-confirm={`Reset ${t.full_name}'s password to their first name?`}>
                <button class="btn btn-sm">Reset password to default</button>
              </form>
            </div>
          ) : null}
        </section>
      ) : null}
      {mayManage ? (
        <details class="card">
          <summary><h2 style="display:inline">Edit profile details</h2></summary>
          <ProfileForm user={t} sections={sections} mode="admin" action={`/admin/teachers/${t.id}/profile`} />
        </details>
      ) : null}
    </>,
  )
})

app.post('/teachers/:id/points', async (c) => {
  const r = await loadVisible(c)
  if (r instanceof Response) return r
  const { viewer, target } = r
  const url = `/teachers/${target.id}`
  if (!canGivePoints(viewer, target)) return back(c, url, 'err', 'You cannot give points to this teacher.')

  const body = await c.req.parseBody()
  const kind = body.kind === 'demerit' ? 'demerit' : body.kind === 'merit' ? 'merit' : null
  const points = Number(body.points)
  const date = str(body.event_date, 10)
  const reason = str(body.reason, 300)
  if (!kind) return back(c, url, 'err', 'Choose Merit or Demerit.')
  if (!Number.isInteger(points) || points < 1 || points > 100) return back(c, url, 'err', 'Points must be a whole number between 1 and 100.')
  if (!isISODate(date) || date > todayISO(c.env.TIMEZONE)) return back(c, url, 'err', 'Enter a valid date (not in the future).')
  if (!reason) return back(c, url, 'err', 'Please give a reason.')

  if (covers(viewer, 'points.approve', target)) {
    const res = await c.env.DB.prepare(
      `INSERT INTO points (teacher_id, kind, points, reason, event_date, status, requested_by, reviewed_by, reviewed_at)
       VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, datetime('now'))`,
    ).bind(target.id, kind, points, reason, date, viewer.id, viewer.id).run()
    c.executionCtx.waitUntil(notifyPointsApproved(c.env, [Number(res.meta.last_row_id)]))
    return back(c, url, 'ok', `${kind === 'merit' ? '+' : '−'}${points} ${kind} added to ${target.full_name}.`)
  }
  await c.env.DB.prepare(
    `INSERT INTO points (teacher_id, kind, points, reason, event_date, status, requested_by) VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
  ).bind(target.id, kind, points, reason, date, viewer.id).run()
  c.executionCtx.waitUntil((async () => {
    const to = (await usersWithPermission(c.env, 'points.approve', target.section_ids)).filter((id) => id !== viewer.id)
    await notifyUsers(c.env, to, { title: `${kind === 'merit' ? 'Merit' : 'Demerit'} request: ${target.full_name}`, body: `${viewer.full_name} wants to give ${kind === 'merit' ? '+' : '−'}${points} ${kind} for: ${reason}`, url: '/admin/approvals#points', kind: 'points' })
  })())
  return back(c, url, 'ok', `Request sent for approval: ${kind === 'merit' ? '+' : '−'}${points} ${kind} for ${target.full_name}.`)
})

// Delete a merit / demerit entry: anyone who can approve points for this teacher may delete any entry;
// the person who sent a request may withdraw it while it is still pending.
app.post('/teachers/:id/points/:pid/delete', async (c) => {
  const viewer = c.get('user')
  const target = await getUserById(c.env, Number(c.req.param('id')))
  if (!target) return c.notFound()
  const url = `/teachers/${target.id}`
  const p = await c.env.DB.prepare('SELECT * FROM points WHERE id = ? AND teacher_id = ?').bind(Number(c.req.param('pid')), target.id).first<PointRow>()
  if (!p) return back(c, url, 'err', 'That entry no longer exists.')
  const ok = covers(viewer, 'points.approve', target) || (p.status === 'pending' && p.requested_by === viewer.id)
  if (!ok) return c.text('Forbidden: you cannot delete this entry.', 403)
  await c.env.DB.prepare('DELETE FROM points WHERE id = ?').bind(p.id).run()
  return back(c, url, 'ok', `Deleted: ${p.kind === 'merit' ? '+' : '−'}${p.points} ${p.kind} (${p.reason}).`)
})

export default app
