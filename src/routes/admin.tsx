import { Hono } from 'hono'
import type { AppEnv, Env, PointRow, User } from '../types'
import { page, PageHead, Avatar, Empty, StatusPill } from '../views/layout'
import { ProfileForm, SectionChecks, SectionSelect } from '../views/components'
import { USER_SELECT, getUserById, hydrateUser, isTeacher, requirePerm, roleLabel } from '../lib/auth'
import { can, scopeOf, scopeSql } from '../lib/permissions'
import { defaultPassword, hashPassword } from '../lib/crypto'
import { SECTION_NAMES_SQL, getGeofence, inSections, listSections, listWings, parseSectionFilter, scoreboard, setUserSections, validSectionIds } from '../lib/queries'
import { getFaceSettings } from '../lib/face'
import { idList, one, saveProfile } from '../lib/profile'
import { LeaveQueue, pendingLeave } from './leave'
import { sendMails, wrapHtml, escapeHtml, emailProvider } from '../lib/email'
import { notifyAnnouncement } from '../lib/notify'
import { EMAIL_RE, ITS_RE, back, csvCell, fmtDate, fmtDateTime, parseCSV, str } from '../lib/util'
import { pickText } from './me'

const app = new Hono<AppEnv>()

// ---------- email helpers ----------

export async function notifyPointsApproved(env: Env, ids: number[]) {
  if (!ids.length) return
  const { results } = await env.DB.prepare(
    `SELECT p.*, u.email, u.full_name AS teacher_name FROM points p JOIN users u ON u.id = p.teacher_id
      WHERE p.id IN (${ids.map(() => '?').join(',')}) AND p.status = 'approved' AND u.email IS NOT NULL`,
  ).bind(...ids).all<PointRow & { email: string }>()
  await sendMails(env, results.map((p) => {
    const label = `${p.kind === 'merit' ? '+' : '−'}${p.points} ${p.kind === 'merit' ? 'Merit' : 'Demerit'}`
    const text = `Dear ${p.teacher_name},\n\nYou received ${label} on ${fmtDate(p.event_date)} for: ${p.reason}.\n\nView your record: ${env.APP_URL}/my/points`
    return {
      to: p.email,
      subject: `${label} recorded on the ABN Teacher Portal`,
      text,
      html: wrapHtml(env, `${label} recorded`, `<p>Dear ${escapeHtml(p.teacher_name ?? '')},</p><p>You received <b>${label}</b> on ${fmtDate(p.event_date)} for: <i>${escapeHtml(p.reason)}</i>.</p>`),
    }
  }))
}

// ---------- approval queue (each section shown only to those allowed to act on it) ----------

app.get('/approvals', requirePerm('joining.approve', 'points.approve', 'leave.approve'), async (c) => {
  const me = c.get('user')
  const sections = await listSections(c.env)
  const tz = c.env.TIMEZONE
  const users = can(me, 'joining.approve')
    ? (await c.env.DB.prepare(`${USER_SELECT} WHERE u.status = 'pending' ORDER BY u.created_at`).all<any>()).results.map((r) => hydrateUser(r))
    : null
  let pts: PointRow[] | null = null
  if (can(me, 'points.approve')) {
    const f = scopeSql(me, 'points.approve')
    pts = (await c.env.DB.prepare(
      `SELECT p.*, u.full_name AS teacher_name, u.its AS teacher_its, r.full_name AS requester_name, ${SECTION_NAMES_SQL} AS section_name
         FROM points p JOIN users u ON u.id = p.teacher_id JOIN users r ON r.id = p.requested_by
        WHERE p.status = 'pending' ${f ? `AND ${f.sql}` : ''} ORDER BY p.created_at`,
    ).bind(...(f?.args ?? [])).all<PointRow>()).results
  }
  const leave = can(me, 'leave.approve') ? await pendingLeave(c.env, scopeOf(me, 'leave.approve')) : null

  return page(c, 'Approvals',
    <>
      <PageHead title="Approval Queue" />
      {users ? (
        <section class="card">
          <div class="card-head"><h2>New joining requests <span class="badge">{users.length}</span></h2></div>
          {users.length === 0 ? <Empty>No pending joining requests.</Empty> : (
            <div class="queue">
              {users.map((u) => (
                <div class="queue-item">
                  <div class="grow">
                    <b>{u.full_name}</b> <span class="muted">· ITS {u.its}</span>
                    <div class="muted small">Requested {fmtDateTime(u.created_at, tz)}{u.section_name ? ` · wants ${u.section_name}` : ''}</div>
                  </div>
                  <form method="post" action={`/admin/users/${u.id}/approve`} class="inline-form approve-form">
                    <SectionChecks sections={sections} selected={u.section_ids} />
                    <button class="btn btn-sm btn-merit">Approve</button>
                  </form>
                  <form method="post" action={`/admin/users/${u.id}/reject`} data-confirm={`Reject ${u.full_name}'s request?`}>
                    <button class="btn btn-sm btn-demerit">Reject</button>
                  </form>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {pts ? (
        <section class="card" id="points">
          <div class="card-head">
            <h2>Merit / Demerit requests <span class="badge">{pts.length}</span></h2>
            {pts.length > 1 ? (
              <form method="post" action="/admin/points/review" data-confirm={`Approve all ${pts.length} requests?`}>
                {pts.map((p) => <input type="hidden" name="id" value={String(p.id)} />)}
                <input type="hidden" name="decision" value="approved" />
                <button class="btn btn-sm">Approve all</button>
              </form>
            ) : null}
          </div>
          {pts.length === 0 ? <Empty>No pending merit/demerit requests.</Empty> : (
            <div class="queue">
              {pts.map((p) => (
                <div class={`queue-item point-${p.kind}`}>
                  <span class={`point-amount ${p.kind}`}>{p.kind === 'merit' ? '+' : '−'}{p.points}</span>
                  <div class="grow">
                    <div>
                      <b>{p.requester_name}</b> wants to give <b>{p.kind === 'merit' ? '+' : '−'}{p.points} {p.kind === 'merit' ? 'Merit' : 'Demerit'}</b> to{' '}
                      <a href={`/teachers/${p.teacher_id}`}><b>{p.teacher_name}</b></a> for <i>{p.reason}</i>
                    </div>
                    <div class="muted small">{p.section_name ?? 'No section'} · event on {fmtDate(p.event_date)} · requested {fmtDateTime(p.created_at, tz)}</div>
                  </div>
                  <form method="post" action="/admin/points/review" class="inline-form">
                    <input type="hidden" name="id" value={String(p.id)} />
                    <input name="note" placeholder="Note (optional)" maxlength={200} />
                    <button class="btn btn-sm btn-merit" name="decision" value="approved">Approve</button>
                    <button class="btn btn-sm btn-demerit" name="decision" value="rejected">Reject</button>
                  </form>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {leave ? <LeaveQueue rows={leave} tz={tz} /> : null}
    </>,
  )
})

app.post('/users/:id/approve', requirePerm('joining.approve'), async (c) => {
  const me = c.get('user')
  const id = Number(c.req.param('id'))
  const body = await c.req.parseBody({ all: true })
  const sectionIds = await validSectionIds(c.env, idList(body, 'section_ids'))
  const res = await c.env.DB.prepare(
    `UPDATE users SET status = 'active', role = 'teacher', approved_at = datetime('now'), approved_by = ? WHERE id = ? AND status = 'pending'`,
  ).bind(me.id, id).run()
  if (res.meta.changes) await c.env.DB.batch(setUserSections(c.env, id, sectionIds))
  return back(c, '/admin/approvals', res.meta.changes ? 'ok' : 'err', res.meta.changes ? 'Teacher approved. They can now log in.' : 'Request not found.')
})

app.post('/users/:id/reject', requirePerm('joining.approve'), async (c) => {
  const id = Number(c.req.param('id'))
  await c.env.DB.prepare(`UPDATE users SET status = 'rejected' WHERE id = ? AND status = 'pending'`).bind(id).run()
  return back(c, '/admin/approvals', 'ok', 'Request rejected.')
})

app.post('/points/review', requirePerm('points.approve'), async (c) => {
  const me = c.get('user')
  const body = await c.req.parseBody({ all: true })
  const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : null
  const ids = ([] as unknown[]).concat(body.id ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0)
  const note = str(Array.isArray(body.note) ? body.note[0] : body.note, 200) || null
  if (!decision || !ids.length) return back(c, '/admin/approvals#points', 'err', 'Nothing to review.')
  // Only requests for teachers inside the approver's scope are touched.
  const f = scopeSql(me, 'points.approve', 'u')
  const results = await c.env.DB.batch(ids.map((id) =>
    c.env.DB.prepare(
      `UPDATE points SET status = ?, reviewed_by = ?, reviewed_at = datetime('now'), review_note = ?
        WHERE id = ? AND status = 'pending' ${f ? `AND EXISTS (SELECT 1 FROM users u WHERE u.id = points.teacher_id AND ${f.sql})` : ''}`,
    ).bind(decision, me.id, note, id, ...(f?.args ?? []))))
  const changed = results.reduce((n, r) => n + (r.meta.changes ?? 0), 0)
  if (decision === 'approved') c.executionCtx.waitUntil(notifyPointsApproved(c.env, ids))
  return back(c, '/admin/approvals#points', changed ? 'ok' : 'err', `${changed} request${changed === 1 ? '' : 's'} ${decision}.`)
})

// ---------- teachers ----------

app.get('/teachers', requirePerm('teachers.view'), async (c) => {
  const me = c.get('user')
  const sections = await listSections(c.env)
  const q = str(c.req.query('q'), 100)
  const sectionParam = c.req.query('section') ?? ''
  const filterIds = parseSectionFilter(sectionParam, sections)
  const status = ['active', 'pending', 'rejected', 'disabled'].includes(c.req.query('status') ?? '') ? c.req.query('status')! : 'active'
  const where: string[] = [`u.role != 'coordinator'`, 'u.status = ?']
  const args: unknown[] = [status]
  if (filterIds) { const f = inSections(filterIds); where.push(f.sql); args.push(...f.args) }
  const sf = scopeSql(me, 'teachers.view')
  if (sf) { where.push(sf.sql); args.push(...sf.args) }
  if (q) { where.push('(u.full_name LIKE ? OR u.its LIKE ?)'); args.push(`%${q}%`, `%${q}%`) }
  const { results } = await c.env.DB.prepare(
    `SELECT u.*, ${SECTION_NAMES_SQL} AS section_name,
            (SELECT GROUP_CONCAT(r.name, ', ') FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS role_list,
            (SELECT GROUP_CONCAT(s.name, ', ') FROM section_heads sh JOIN sections s ON s.id = sh.section_id WHERE sh.user_id = u.id) AS heads_of
       FROM users u WHERE ${where.join(' AND ')} ORDER BY u.full_name COLLATE NOCASE`,
  ).bind(...args).all<any>()
  const scores = new Map((await scoreboard(c.env)).map((r) => [r.id, r]))

  return page(c, 'Teachers',
    <>
      <PageHead title="Teachers" sub={`${results.length} shown`} actions={can(me, 'teachers.manage') ? (
        <>
          <a class="btn btn-primary btn-sm" href="/admin/teachers/new">+ Add teachers</a>
          <a class="btn btn-sm" href="/admin/teachers/export">Export CSV</a>
        </>
      ) : null} />
      <form method="get" class="filters card">
        <input name="q" value={q} placeholder="Search name or ITS" />
        <SectionSelect sections={sections} value={sectionParam} />
        <select name="status">
          {['active', 'pending', 'disabled', 'rejected'].map((s) => <option value={s} selected={s === status}>{s[0].toUpperCase() + s.slice(1)}</option>)}
        </select>
        <button class="btn btn-sm">Filter</button>
      </form>
      <div class="card table-wrap">
        {results.length === 0 ? <Empty>No teachers match.</Empty> : (
          <table class="table">
            <thead><tr><th>Teacher</th><th>ITS</th><th>Section</th><th>Heads / roles</th><th>Onboarding</th><th class="num">Score</th></tr></thead>
            <tbody>
              {results.map((u) => {
                const s = scores.get(u.id)
                return (
                  <tr>
                    <td class="who-cell"><Avatar id={u.id} name={u.full_name} photo={u.photo_key} size={30} /><a href={`/teachers/${u.id}`}>{u.full_name}</a></td>
                    <td>{u.its}</td>
                    <td>{u.section_name ?? '—'}</td>
                    <td>
                      {u.heads_of ? <span class="pill pill-head">Head · {u.heads_of}</span> : null}
                      {u.role_list ? <span class="pill pill-role">{u.role_list}</span> : null}
                      {!u.heads_of && !u.role_list ? <span class="muted">Teacher</span> : null}
                    </td>
                    <td>{u.profile_complete ? <span class="pill pill-approved">Complete</span> : u.consent_at ? <span class="pill pill-pending">Profile pending</span> : <span class="pill pill-pending">Not consented</span>}</td>
                    <td class="num">{s ? <b>{s.score}</b> : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </>,
  )
})

app.get('/teachers/export', requirePerm('teachers.manage'), async (c) => {
  const { results } = await c.env.DB.prepare(`${USER_SELECT} WHERE u.role != 'coordinator' ORDER BY u.full_name`).all<User>()
  const scores = new Map((await scoreboard(c.env)).map((r) => [r.id, r]))
  const head = ['ITS', 'Full Name', 'Section', 'Role', 'Status', 'Phone', 'Email', 'Date of Joining', 'Qualification', 'Designation', 'Subjects', 'Address', 'Merits', 'Demerits', 'Score']
  const lines = [head.join(',')].concat(results.map((u) => {
    const s = scores.get(u.id)
    return [u.its, u.full_name, u.section_name, u.role, u.status, u.phone, u.email, u.date_of_joining, u.qualification, u.designation, u.subjects, u.address, s?.merits ?? 0, s?.demerits ?? 0, s?.score ?? 0].map(csvCell).join(',')
  }))
  return c.body(lines.join('\r\n'), 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="abn-teachers.csv"' })
})

app.get('/teachers/new', requirePerm('teachers.manage'), async (c) => {
  const sections = await listSections(c.env)
  return page(c, 'Add teachers',
    <>
      <PageHead title="Add teachers" sub="Teachers added here skip the approval queue. They log in with their ITS number and first name as password. Give roles and headships from the teacher's page." />
      <div class="grid-2">
        <section class="card">
          <h2>Add one teacher</h2>
          <form method="post" action="/admin/teachers/new" class="stack">
            <label>ITS Number<input name="its" required pattern="\d{8}" maxlength={8} inputmode="numeric" /></label>
            <label>Full Name<input name="full_name" required minlength={3} maxlength={100} /></label>
            <fieldset class="fieldset">
              <legend>Section(s)</legend>
              <SectionChecks sections={sections} selected={[]} />
            </fieldset>
            <button class="btn btn-primary">Add teacher</button>
          </form>
        </section>
        <section class="card">
          <h2>Bulk import (CSV)</h2>
          <p class="muted small">One teacher per line: <code>ITS,Full Name,Section</code>. Section is optional; for several sections separate them with <code>;</code> (e.g. <code>Marhala 1;Marhala 2</code>). Unknown sections are created automatically. A header row is ignored.</p>
          <form method="post" action="/admin/teachers/import" enctype="multipart/form-data" class="stack">
            <label>CSV file<input type="file" name="file" accept=".csv,text/csv" /></label>
            <label>…or paste rows
              <textarea name="text" rows={7} placeholder={'30412345,M Huzaifa Master,Marhala 1\n30498765,M Taha Kamlapur,Marhala 2;Marhala 3'}></textarea>
            </label>
            <button class="btn btn-primary">Import</button>
          </form>
        </section>
      </div>
    </>,
  )
})

async function addTeacher(env: Env, approverId: number, its: string, fullName: string, sectionIds: number[]): Promise<string | null> {
  if (!ITS_RE.test(its)) return `${its || '(blank)'}: ITS must be 8 digits`
  if (fullName.length < 3) return `${its}: name is required`
  const exists = await env.DB.prepare('SELECT status FROM users WHERE its = ?').bind(its).first<{ status: string }>()
  if (exists && exists.status !== 'rejected') return `${its}: already registered (${exists.status})`
  const hash = await hashPassword(defaultPassword(fullName, its))
  if (exists) {
    await env.DB.prepare(
      `UPDATE users SET full_name = ?, role = 'teacher', password_hash = ?, using_default_password = 1, status = 'active', approved_at = datetime('now'), approved_by = ? WHERE its = ?`,
    ).bind(fullName, hash, approverId, its).run()
  } else {
    await env.DB.prepare(
      `INSERT INTO users (its, full_name, role, password_hash, status, approved_at, approved_by) VALUES (?, ?, 'teacher', ?, 'active', datetime('now'), ?)`,
    ).bind(its, fullName, hash, approverId).run()
  }
  const user = await env.DB.prepare('SELECT id FROM users WHERE its = ?').bind(its).first<{ id: number }>()
  await env.DB.batch(setUserSections(env, user!.id, sectionIds))
  return null
}

app.post('/teachers/new', requirePerm('teachers.manage'), async (c) => {
  const body = await c.req.parseBody({ all: true })
  const its = str(one(body, 'its'), 20)
  const name = str(one(body, 'full_name'), 100).replace(/\s+/g, ' ')
  const sectionIds = await validSectionIds(c.env, idList(body, 'section_ids'))
  const err = await addTeacher(c.env, c.get('user').id, its, name, sectionIds)
  if (err) return back(c, '/admin/teachers/new', 'err', err)
  return back(c, '/admin/teachers/new', 'ok', `${name} added. Login: ${its} / ${defaultPassword(name, its)}`)
})

app.post('/teachers/import', requirePerm('teachers.manage'), async (c) => {
  const body = await c.req.parseBody()
  let text = typeof body.text === 'string' ? body.text : ''
  if (body.file instanceof File && body.file.size > 0) text = await body.file.text()
  const rows = parseCSV(text).filter((r) => !/^its/i.test(r[0] ?? ''))
  if (!rows.length) return back(c, '/admin/teachers/new', 'err', 'No rows found.')
  if (rows.length > 500) return back(c, '/admin/teachers/new', 'err', 'Please import at most 500 rows at a time.')

  const sections = new Map((await listSections(c.env)).map((s) => [s.name.toLowerCase(), s.id]))
  const errors: string[] = []
  let added = 0
  for (const [its = '', name = '', sectionNames = ''] of rows) {
    const sectionIds: number[] = []
    for (const sectionName of sectionNames.split(/[;|]/).map((s) => s.trim()).filter(Boolean)) {
      let sectionId = sections.get(sectionName.toLowerCase())
      if (sectionId == null) {
        const res = await c.env.DB.prepare('INSERT INTO sections (name) VALUES (?)').bind(sectionName).run()
        sectionId = Number(res.meta.last_row_id)
        sections.set(sectionName.toLowerCase(), sectionId)
      }
      sectionIds.push(sectionId)
    }
    const err = await addTeacher(c.env, c.get('user').id, its, name.replace(/\s+/g, ' '), sectionIds)
    if (err) errors.push(err); else added++
  }
  const msg = `Imported ${added} teacher${added === 1 ? '' : 's'}.` + (errors.length ? ` Skipped ${errors.length}: ${errors.slice(0, 5).join('; ')}${errors.length > 5 ? '…' : ''}` : '')
  return back(c, '/admin/teachers/new', errors.length && !added ? 'err' : 'ok', msg)
})

/** How many active users hold the Principal role (there must always be at least one). */
async function principalCount(env: Env): Promise<number> {
  const r = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id WHERE r.system = 'principal' AND u.status = 'active'`,
  ).first<{ n: number }>()
  return r?.n ?? 0
}

// Account & permissions on a person's page. Each part is saved only if the editor may change it:
//   sections → sections.assign · roles and account type → roles.manage · status → teachers.manage
app.post('/teachers/:id/access', requirePerm('sections.assign', 'roles.manage', 'teachers.manage'), async (c) => {
  const me = c.get('user')
  const id = Number(c.req.param('id'))
  const target = await getUserById(c.env, id)
  if (!target) return c.notFound()
  const raw = await c.req.parseBody({ all: true })
  const stmts: D1PreparedStatement[] = []
  const done: string[] = []

  if (can(me, 'sections.assign') && raw.sections_form === '1') {
    stmts.push(...setUserSections(c.env, id, await validSectionIds(c.env, idList(raw, 'section_ids'))))
    done.push('sections')
  }
  if (can(me, 'roles.manage') && raw.roles_form === '1') {
    const roleIds = idList(raw, 'role_ids')
    const { results: valid } = await c.env.DB.prepare(`SELECT id, system FROM roles WHERE system IS NULL OR system = 'principal'`).all<{ id: number; system: string | null }>()
    const keep = roleIds.filter((r) => valid.some((v) => v.id === r))
    const principalId = valid.find((v) => v.system === 'principal')?.id
    const wasPrincipal = (await c.env.DB.prepare('SELECT 1 FROM user_roles WHERE user_id = ? AND role_id = ?').bind(id, principalId ?? 0).first()) != null
    if (wasPrincipal && !keep.includes(principalId!) && (await principalCount(c.env)) <= 1) {
      return back(c, `/teachers/${id}`, 'err', 'There must always be at least one Principal.')
    }
    stmts.push(c.env.DB.prepare('DELETE FROM user_roles WHERE user_id = ? AND role_id IN (SELECT id FROM roles WHERE system IS NULL OR system = \'principal\')').bind(id))
    for (const r of keep) stmts.push(c.env.DB.prepare('INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)').bind(id, r))
    const kind = one(raw, 'kind') === 'admin' ? 'coordinator' : 'teacher'
    stmts.push(c.env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(kind, id))
    done.push('roles')
  }
  if (can(me, 'teachers.manage') && raw.status_form === '1' && id !== me.id) {
    const status = one(raw, 'status') === 'disabled' ? 'disabled' : 'active'
    stmts.push(c.env.DB.prepare('UPDATE users SET status = ? WHERE id = ?').bind(status, id))
    if (status === 'disabled') stmts.push(c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id))
    done.push('status')
  }
  if (stmts.length) await c.env.DB.batch(stmts)
  return back(c, `/teachers/${id}`, done.length ? 'ok' : 'err', done.length ? `Saved: ${done.join(', ')}.` : 'Nothing you are allowed to change was submitted.')
})

app.post('/teachers/:id/reset-password', requirePerm('teachers.manage'), async (c) => {
  const id = Number(c.req.param('id'))
  const target = await getUserById(c.env, id)
  if (!target) return c.notFound()
  const pw = defaultPassword(target.full_name, target.its)
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET password_hash = ?, using_default_password = 1 WHERE id = ?').bind(await hashPassword(pw), id),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
  ])
  return back(c, `/teachers/${id}`, 'ok', `Password reset. ${target.full_name} can log in with "${pw}".`)
})

app.post('/teachers/:id/reset-face', requirePerm('teachers.manage'), async (c) => {
  const id = Number(c.req.param('id'))
  await c.env.DB.prepare('UPDATE users SET face = NULL, face_at = NULL WHERE id = ?').bind(id).run()
  return back(c, `/teachers/${id}`, 'ok', 'Face registration cleared. They will register again on their next selfie check-in.')
})

app.post('/teachers/:id/profile', requirePerm('teachers.manage'), async (c) => {
  const id = Number(c.req.param('id'))
  const target = await getUserById(c.env, id)
  if (!target) return c.notFound()
  const body = await c.req.parseBody({ all: true })
  const errors = await saveProfile(c.env, target, body, 'admin')
  if (errors.length) {
    return page(c, 'Edit profile',
      <><PageHead title={`Edit ${target.full_name}`} /><ProfileForm user={{ ...target, ...pickText(body) }} sections={await listSections(c.env)} mode="admin" action={`/admin/teachers/${id}/profile`} errors={errors} /></>, 400)
  }
  return back(c, `/teachers/${id}`, 'ok', 'Profile updated.')
})

// ---------- wings & sections ----------
// Hierarchy: Principal → Wing (e.g. Tahfeez, Academics) → Section (with Section Head) → Teachers.

app.get('/sections', requirePerm('sections.manage', 'sections.assign'), async (c) => {
  const me = c.get('user')
  const manage = can(me, 'sections.manage')
  const assign = can(me, 'sections.assign')
  const wings = await listWings(c.env)
  const { results: staff } = await c.env.DB.prepare(`SELECT id, full_name FROM users WHERE status = 'active' ORDER BY full_name COLLATE NOCASE`).all<{ id: number; full_name: string }>()
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.name, s.wing_id, s.grades, s.sort, w.name AS wing_name, w.active AS wing_active,
            (SELECT COUNT(*) FROM user_sections us JOIN users u ON u.id = us.user_id WHERE us.section_id = s.id AND u.status = 'active') AS members,
            (SELECT user_id FROM section_heads WHERE section_id = s.id AND level = 'awwal' LIMIT 1) AS awwal_id,
            (SELECT user_id FROM section_heads WHERE section_id = s.id AND level = 'saani' LIMIT 1) AS saani_id,
            (SELECT u.full_name FROM section_heads sh JOIN users u ON u.id = sh.user_id WHERE sh.section_id = s.id AND sh.level = 'awwal' LIMIT 1) AS awwal_name,
            (SELECT u.full_name FROM section_heads sh JOIN users u ON u.id = sh.user_id WHERE sh.section_id = s.id AND sh.level = 'saani' LIMIT 1) AS saani_name
       FROM sections s LEFT JOIN wings w ON w.id = s.wing_id
      ORDER BY COALESCE(w.sort, 999), w.name, s.sort, s.name COLLATE NOCASE`,
  ).all<any>()
  const groups = [
    ...wings.map((w) => ({ wing: w, rows: results.filter((r) => r.wing_id === w.id) })),
    ...(results.some((r) => r.wing_id == null) ? [{ wing: null, rows: results.filter((r) => r.wing_id == null) }] : []),
  ]
  const WingSelect = (p: { value: number | null }) => (
    <select name="wing_id" aria-label="Wing">
      {wings.map((w) => <option value={String(w.id)} selected={p.value === w.id}>{w.name}</option>)}
    </select>
  )

  return page(c, 'Sections',
    <>
      <PageHead title="Wings & Sections" sub="Principal → Wing → Section (1st and 2nd in charge, e.g. Mas'ool Awwal / Mas'ool Saani) → Teachers. One person can head several sections." />

      {manage ? <div class="grid-2">
        <section class="card">
          <h2>Add a section</h2>
          <form method="post" action="/admin/sections" class="stack">
            <div class="form-grid">
              <label>Section name<input name="name" required maxlength={60} placeholder="e.g. Junior" /></label>
              <label>Classes<input name="grades" maxlength={60} placeholder="e.g. Nursery – 2nd" /></label>
            </div>
            <label>Wing<WingSelect value={wings.find((w) => w.active)?.id ?? null} /></label>
            <button class="btn btn-primary btn-sm">Add section</button>
          </form>
        </section>
        <section class="card">
          <h2>Wings</h2>
          <ul class="wing-list">
            {wings.map((w) => (
              <li>
                <form method="post" action={`/admin/wings/${w.id}`} class="inline-form">
                  <input name="name" value={w.name} required maxlength={60} aria-label="Wing name" />
                  <label class="check"><input type="checkbox" name="active" value="1" checked={!!w.active} /> Active</label>
                  <button class="btn btn-sm">Save</button>
                  <div class="title-row">
                    <label>1st in charge title<input name="head_title" value={w.head_title} required maxlength={40} /></label>
                    <label>2nd in charge title<input name="deputy_title" value={w.deputy_title} required maxlength={40} /></label>
                  </div>
                </form>
              </li>
            ))}
          </ul>
          <p class="hint">An inactive wing is shown as "in development": its sections are not offered when choosing sections.</p>
          <form method="post" action="/admin/wings" class="inline-form" style="margin-top:12px">
            <input name="name" required maxlength={60} placeholder="New wing name" />
            <button class="btn btn-sm">Add wing</button>
          </form>
        </section>
      </div> : null}

      {groups.map(({ wing, rows }) => (
        <section class="card">
          <div class="card-head">
            <h2>{wing ? wing.name : 'Not in a wing'} {wing && !wing.active ? <span class="pill pill-pending">In development</span> : null}</h2>
            {wing ? <a href={`/admin/teachers?section=w${wing.id}`}>Teachers in {wing.name}</a> : null}
          </div>
          {rows.length === 0 ? <Empty>{wing && !wing.active ? `${wing.name} will be developed later. Add its sections when ready.` : 'No sections yet.'}</Empty> : (
            <div class="table-wrap">
              <table class="table">
                <thead><tr><th>Section · classes · wing</th><th>{wing?.head_title ?? 'Section Head'} / {wing?.deputy_title ?? 'Deputy'}</th><th class="num">Members</th>{manage ? <th></th> : null}</tr></thead>
                <tbody>
                  {rows.map((s: any) => (
                    <tr>
                      <td>
                        {manage ? (
                          <form method="post" action={`/admin/sections/${s.id}`} class="inline-form">
                            <input name="name" value={s.name} required maxlength={60} aria-label="Section name" />
                            <input name="grades" value={s.grades ?? ''} maxlength={60} placeholder="Classes" aria-label="Classes" />
                            <WingSelect value={s.wing_id} />
                            <button class="btn btn-sm">Save</button>
                          </form>
                        ) : <><b>{s.name}</b>{s.grades ? <span class="muted"> · {s.grades}</span> : null}</>}
                      </td>
                      <td>
                        {assign ? (
                          <form method="post" action={`/admin/sections/${s.id}/heads`} class="heads-form">
                            <label>{wing?.head_title ?? 'Section Head'}
                              <select name="awwal">
                                <option value="">— none —</option>
                                {staff.map((u) => <option value={String(u.id)} selected={u.id === s.awwal_id}>{u.full_name}</option>)}
                              </select>
                            </label>
                            <label>{wing?.deputy_title ?? 'Deputy Section Head'}
                              <select name="saani">
                                <option value="">— none —</option>
                                {staff.map((u) => <option value={String(u.id)} selected={u.id === s.saani_id}>{u.full_name}</option>)}
                              </select>
                            </label>
                            <button class="btn btn-sm">Save heads</button>
                          </form>
                        ) : <>{s.awwal_name ?? <span class="muted">—</span>} / {s.saani_name ?? <span class="muted">—</span>}</>}
                      </td>
                      <td class="num"><a href={`/admin/teachers?section=${s.id}`}>{s.members}</a></td>
                      {manage ? (
                        <td>
                          <form method="post" action={`/admin/sections/${s.id}/delete`} data-confirm={`Delete section "${s.name}"? Its teachers will be removed from it.`}>
                            <button class="btn btn-sm btn-demerit">Delete</button>
                          </form>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
    </>,
  )
})

async function wingIdFrom(env: Env, raw: unknown): Promise<number | null> {
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) return null
  return (await env.DB.prepare('SELECT id FROM wings WHERE id = ?').bind(id).first<{ id: number }>())?.id ?? null
}

app.post('/sections', requirePerm('sections.manage'), async (c) => {
  const body = await c.req.parseBody()
  const name = str(body.name, 60)
  if (!name) return back(c, '/admin/sections', 'err', 'Name is required.')
  const res = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO sections (name, grades, wing_id, sort) VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM sections))`,
  ).bind(name, str(body.grades, 60) || null, await wingIdFrom(c.env, body.wing_id)).run()
  return back(c, '/admin/sections', res.meta.changes ? 'ok' : 'err', res.meta.changes ? `Section "${name}" added.` : 'A section with that name already exists.')
})

app.post('/sections/:id', requirePerm('sections.manage'), async (c) => {
  const body = await c.req.parseBody()
  const name = str(body.name, 60)
  if (!name) return back(c, '/admin/sections', 'err', 'Name is required.')
  try {
    await c.env.DB.prepare('UPDATE sections SET name = ?, grades = ?, wing_id = ? WHERE id = ?')
      .bind(name, str(body.grades, 60) || null, await wingIdFrom(c.env, body.wing_id), Number(c.req.param('id'))).run()
  } catch {
    return back(c, '/admin/sections', 'err', 'A section with that name already exists.')
  }
  return back(c, '/admin/sections', 'ok', 'Section saved.')
})

app.post('/sections/:id/delete', requirePerm('sections.manage'), async (c) => {
  const id = Number(c.req.param('id'))
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sections WHERE id = ?').bind(id), // user_sections rows cascade
    // Re-point the legacy "primary" section at one of the user's remaining sections.
    c.env.DB.prepare('UPDATE users SET section_id = (SELECT MIN(section_id) FROM user_sections us WHERE us.user_id = users.id) WHERE section_id IS NULL OR section_id = ?').bind(id),
  ])
  return back(c, '/admin/sections', 'ok', 'Section deleted.')
})

app.post('/sections/:id/heads', requirePerm('sections.assign'), async (c) => {
  const sectionId = Number(c.req.param('id'))
  const body = await c.req.parseBody()
  const pick = async (v: unknown) => {
    const id = Number(v)
    if (!Number.isInteger(id) || id <= 0) return null
    return (await c.env.DB.prepare(`SELECT id FROM users WHERE id = ? AND status = 'active'`).bind(id).first<{ id: number }>())?.id ?? null
  }
  const awwal = await pick(body.awwal)
  const saani = await pick(body.saani)
  if (awwal && awwal === saani) return back(c, '/admin/sections', 'err', 'The same person cannot be both 1st and 2nd in charge of one section.')
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM section_heads WHERE section_id = ?').bind(sectionId),
    ...(awwal ? [c.env.DB.prepare(`INSERT INTO section_heads (section_id, user_id, level) VALUES (?, ?, 'awwal')`).bind(sectionId, awwal)] : []),
    ...(saani ? [c.env.DB.prepare(`INSERT INTO section_heads (section_id, user_id, level) VALUES (?, ?, 'saani')`).bind(sectionId, saani)] : []),
  ])
  return back(c, '/admin/sections', 'ok', 'Section heads saved.')
})

app.post('/wings', requirePerm('sections.manage'), async (c) => {
  const name = str((await c.req.parseBody()).name, 60)
  if (!name) return back(c, '/admin/sections', 'err', 'Wing name is required.')
  const res = await c.env.DB.prepare('INSERT OR IGNORE INTO wings (name, active, sort) VALUES (?, 1, (SELECT COALESCE(MAX(sort), 0) + 1 FROM wings))').bind(name).run()
  return back(c, '/admin/sections', res.meta.changes ? 'ok' : 'err', res.meta.changes ? `Wing "${name}" added.` : 'A wing with that name already exists.')
})

app.post('/wings/:id', requirePerm('sections.manage'), async (c) => {
  const body = await c.req.parseBody()
  const name = str(body.name, 60)
  if (!name) return back(c, '/admin/sections', 'err', 'Wing name is required.')
  try {
    await c.env.DB.prepare('UPDATE wings SET name = ?, active = ?, head_title = ?, deputy_title = ? WHERE id = ?')
      .bind(name, body.active === '1' ? 1 : 0, str(body.head_title, 40) || 'Section Head', str(body.deputy_title, 40) || 'Deputy Section Head', Number(c.req.param('id'))).run()
  } catch {
    return back(c, '/admin/sections', 'err', 'A wing with that name already exists.')
  }
  return back(c, '/admin/sections', 'ok', 'Wing saved.')
})

// ---------- announcements ----------

app.get('/announcements', requirePerm('announcements.post'), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT a.*, u.full_name AS author, (SELECT COUNT(*) FROM announcement_reads r WHERE r.announcement_id = a.id) AS reads
       FROM announcements a JOIN users u ON u.id = a.created_by ORDER BY a.created_at DESC`,
  ).all<any>()
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND role != 'coordinator'`).first<{ n: number }>()
  const provider = emailProvider(c.env)
  return page(c, 'Announcements',
    <>
      <PageHead title="Announcements" />
      <section class="card">
        <h2>Post an announcement</h2>
        <form method="post" action="/admin/announcements" class="stack">
          <label>Title<input name="title" required maxlength={150} /></label>
          <label>Message<textarea name="body" required rows={5} maxlength={5000}></textarea></label>
          <label class="check"><input type="checkbox" name="important" value="1" checked /> Important — show as a pop-up on every teacher's dashboard</label>
          <label class="check"><input type="checkbox" name="email" value="1" checked /> Send email notification to all teachers</label>
          {provider === 'log' ? <p class="hint">Email is not configured yet, so emails will only be recorded in the Email Log. See README → Email.</p> : null}
          <button class="btn btn-primary">Publish</button>
        </form>
      </section>
      <section class="card">
        <h2>Published</h2>
        {results.length === 0 ? <Empty>Nothing published yet.</Empty> : (
          <ul class="notices">
            {results.map((a) => (
              <li class={a.important ? 'important' : ''}>
                <div class="notice-title">{a.important ? <span class="pill pill-important">Important</span> : null} {a.title}</div>
                <div class="notice-body">{a.body}</div>
                <div class="muted small">
                  {fmtDateTime(a.created_at, c.env.TIMEZONE)} · {a.author} · read by {a.reads}/{total?.n ?? 0}{a.email_sent ? ` · emailed ${a.email_sent}` : ''}
                </div>
                <form method="post" action={`/admin/announcements/${a.id}/delete`} data-confirm="Delete this announcement?">
                  <button class="btn btn-sm btn-demerit">Delete</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>,
  )
})

app.post('/announcements', requirePerm('announcements.post'), async (c) => {
  const body = await c.req.parseBody()
  const title = str(body.title, 150)
  const text = str(body.body, 5000)
  if (!title || !text) return back(c, '/admin/announcements', 'err', 'Title and message are required.')
  const res = await c.env.DB.prepare('INSERT INTO announcements (title, body, important, created_by) VALUES (?, ?, ?, ?)')
    .bind(title, text, body.important === '1' ? 1 : 0, c.get('user').id).run()
  if (body.email === '1') c.executionCtx.waitUntil(notifyAnnouncement(c.env, Number(res.meta.last_row_id)))
  return back(c, '/admin/announcements', 'ok', `Announcement published${body.email === '1' ? ' and emails queued' : ''}.`)
})

app.post('/announcements/:id/delete', requirePerm('announcements.post'), async (c) => {
  await c.env.DB.prepare('DELETE FROM announcements WHERE id = ?').bind(Number(c.req.param('id'))).run()
  return back(c, '/admin/announcements', 'ok', 'Announcement deleted.')
})

// ---------- policies ----------

app.get('/policies', requirePerm('policies.manage'), async (c) => {
  const row = await c.env.DB.prepare(`SELECT value FROM settings WHERE key = 'policies'`).first<{ value: string }>()
  const consented = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE consent_at IS NOT NULL AND role != 'coordinator'`).first<{ n: number }>()
  return page(c, 'Policies',
    <>
      <PageHead title="Organization Policies" sub={`Shown to every teacher on first login. ${consented?.n ?? 0} teachers have given consent.`} />
      <form method="post" action="/admin/policies" class="card stack">
        <textarea name="policies" rows={20} required>{row?.value ?? ''}</textarea>
        <label class="check"><input type="checkbox" name="reconsent" value="1" /> Ask all teachers to read and consent again on their next visit</label>
        <button class="btn btn-primary">Save policies</button>
      </form>
    </>,
  )
})

app.post('/policies', requirePerm('policies.manage'), async (c) => {
  const body = await c.req.parseBody()
  const text = str(body.policies, 20000)
  if (!text) return back(c, '/admin/policies', 'err', 'Policies cannot be empty.')
  const stmts = [c.env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('policies', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(text)]
  if (body.reconsent === '1') stmts.push(c.env.DB.prepare(`UPDATE users SET consent_at = NULL WHERE role != 'coordinator'`))
  await c.env.DB.batch(stmts)
  return back(c, '/admin/policies', 'ok', body.reconsent === '1' ? 'Policies saved. Teachers will be asked to consent again.' : 'Policies saved.')
})

// ---------- email log ----------

app.post('/email-log/test', requirePerm('settings.manage'), async (c) => {
  const to = str((await c.req.parseBody()).to, 120)
  if (!EMAIL_RE.test(to)) return back(c, '/admin/email-log', 'err', 'Enter a valid email address.')
  await sendMails(c.env, [{
    to,
    subject: 'Test email from the ABN Teacher Portal',
    text: `This is a test email from ${c.env.APP_URL}. If you received it, email notifications are working.`,
    html: wrapHtml(c.env, 'Email is working', '<p>This is a test email from the ABN Teacher Portal. If you received it, announcements, leave and merit notifications will be delivered.</p>'),
  }])
  const last = await c.env.DB.prepare('SELECT status, error FROM email_log WHERE to_addr = ? ORDER BY id DESC LIMIT 1').bind(to).first<{ status: string; error: string | null }>()
  if (last?.status === 'sent') return back(c, '/admin/email-log', 'ok', `Test email sent to ${to}. Check the inbox (and spam folder).`)
  if (last?.status === 'logged') return back(c, '/admin/email-log', 'err', 'Not sent: email delivery is not active yet (SMTP_PASS secret missing). It was only recorded below.')
  return back(c, '/admin/email-log', 'err', `Sending failed: ${last?.error ?? 'unknown error'}`)
})

app.get('/email-log', requirePerm('settings.manage'), async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM email_log ORDER BY id DESC LIMIT 300').all<any>()
  const provider = emailProvider(c.env)
  return page(c, 'Email Log',
    <>
      <PageHead title="Email Log" sub={provider === 'log'
        ? `Email delivery is not active yet — messages are recorded here only.${c.env.SMTP_HOST ? ' SMTP is configured but the SMTP_PASS secret (Google App Password) has not been added.' : ''}`
        : `Sending as ${c.env.MAIL_FROM || c.env.SMTP_USER} via ${provider === 'smtp' ? c.env.SMTP_HOST : 'Resend'}.`} />
      <section class="card narrow">
        <h2>Send a test email</h2>
        <form method="post" action="/admin/email-log/test" class="inline-form">
          <input type="email" name="to" required maxlength={120} value={c.get('user').email || c.env.MAIL_FROM || ''} placeholder="you@example.com" />
          <button class="btn btn-primary btn-sm">Send test</button>
        </form>
      </section>
      <div class="card table-wrap">
        {results.length === 0 ? <Empty>No emails yet.</Empty> : (
          <table class="table">
            <thead><tr><th>When</th><th>To</th><th>Subject</th><th>Status</th></tr></thead>
            <tbody>
              {results.map((e) => (
                <tr>
                  <td>{fmtDateTime(e.created_at, c.env.TIMEZONE)}</td>
                  <td>{e.to_addr}</td>
                  <td>{e.subject}</td>
                  <td><StatusPill status={e.status} />{e.error ? <div class="muted small">{e.error}</div> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>,
  )
})

// ---------- settings: check-in location & face matching ----------

app.get('/settings', requirePerm('settings.manage'), async (c) => {
  const fence = await getGeofence(c.env)
  const face = await getFaceSettings(c.env)
  return page(c, 'Portal settings',
    <>
      <PageHead title="Portal settings" />
      <div class="grid-2">
        <section class="card">
          <h2>Self check-in location</h2>
          <p class="muted small">Teachers can check in only within the radius of this point. Current point:{' '}
            <a href={`https://www.google.com/maps?q=${fence.lat},${fence.lng}&z=17`} target="_blank" rel="noopener">open in Google Maps</a>.</p>
          <form method="post" action="/admin/settings/geofence" class="stack">
            <div class="form-grid">
              <label>Latitude<input name="lat" value={String(fence.lat)} required inputmode="decimal" /></label>
              <label>Longitude<input name="lng" value={String(fence.lng)} required inputmode="decimal" /></label>
            </div>
            <label>Radius (metres)<input name="radius" type="number" min={10} max={2000} value={String(fence.radius)} required /></label>
            <p class="hint">Tip: in Google Maps long-press the spot, copy the two numbers shown, or paste a Maps link below.</p>
            <label>…or paste a Google Maps link<input name="maps_link" placeholder="https://www.google.com/maps?q=22.71,75.85" /></label>
            <button class="btn btn-primary">Save location</button>
          </form>
        </section>
        <section class="card">
          <h2>Face matching</h2>
          <form method="post" action="/admin/settings/face" class="stack">
            <label>Match strictness (0.35 strict – 0.65 lenient)
              <input name="face_max" type="number" step="0.01" min={0.35} max={0.65} value={String(face.max)} required />
            </label>
            <label class="check"><input type="checkbox" name="face_login" value="1" checked={face.login} /> Allow "Sign in with your face" on the login page</label>
            <p class="hint">0.50 is the usual setting (same as PMS HR). Lower it if the wrong person is ever matched; raise it if people with poor light are often refused.</p>
            <button class="btn btn-primary">Save face settings</button>
          </form>
          <p><a href="/admin/email-log">Email log &amp; test email →</a></p>
        </section>
      </div>
    </>,
  )
})

app.post('/settings/geofence', requirePerm('settings.manage'), async (c) => {
  const body = await c.req.parseBody()
  let lat = Number(str(body.lat, 30)), lng = Number(str(body.lng, 30))
  const link = str(body.maps_link, 500)
  const m = link.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/)
  if (m) { lat = Number(m[1]); lng = Number(m[2]) }
  const radius = Math.round(Number(body.radius))
  if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) || !lat || !lng) return back(c, '/admin/settings', 'err', 'Enter a valid latitude and longitude.')
  if (!(radius >= 10 && radius <= 2000)) return back(c, '/admin/settings', 'err', 'Radius must be between 10 and 2000 metres.')
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('geofence_lat', ?)`).bind(String(lat)),
    c.env.DB.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('geofence_lng', ?)`).bind(String(lng)),
    c.env.DB.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('geofence_radius', ?)`).bind(String(radius)),
  ])
  return back(c, '/admin/settings', 'ok', `Check-in location saved: ${radius} m around ${lat}, ${lng}.`)
})

app.post('/settings/face', requirePerm('settings.manage'), async (c) => {
  const body = await c.req.parseBody()
  const max = Math.max(0.35, Math.min(0.65, Number(body.face_max) || 0.5))
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('face_max', ?)`).bind(String(max)),
    c.env.DB.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('face_login', ?)`).bind(body.face_login === '1' ? '1' : '0'),
  ])
  return back(c, '/admin/settings', 'ok', 'Face settings saved.')
})

export default app
