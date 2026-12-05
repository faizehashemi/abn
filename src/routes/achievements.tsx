import { Hono } from 'hono'
import type { AppEnv, Env, User } from '../types'
import { page, PageHead, Empty, Avatar } from '../views/layout'
import { SectionSelect } from '../views/components'
import { getUserById, isTeacher, requirePerm } from '../lib/auth'
import { can, covers, scopeOf } from '../lib/permissions'
import { SECTION_NAMES_SQL, inSections, listSections, parseSectionFilter } from '../lib/queries'
import { notifyUsers, usersWithPermission } from '../lib/notifications'
import { back, currentMonth, fmtDate, fmtMonth, isISODate, isMonth, shiftMonth, str, todayISO } from '../lib/util'

// Achievements
//   Huffaz  – a teacher records a student who became Hafiz under their supervision; someone with
//             achievements.approve (the Principal, or a head for their sections) confirms it.
//   Monthly scorecard – the Principal sets the items (achievements.manage); each month the
//             scores are entered (achievements.score) and every teacher sees their own card.

const app = new Hono<AppEnv>()

type Item = { id: number; name: string; description: string | null; max_points: number; sort: number; active: number }
type Hafiz = { id: number; teacher_id: number; teacher_name: string; student_name: string; student_its: string | null; section_name: string | null; completed_on: string; notes: string | null; status: string; submitter: string | null }

const HAFIZ_SELECT = `SELECT h.*, u.full_name AS teacher_name, s.name AS section_name, sb.full_name AS submitter
  FROM hafiz_records h JOIN users u ON u.id = h.teacher_id LEFT JOIN sections s ON s.id = h.section_id LEFT JOIN users sb ON sb.id = h.submitted_by`

async function activeItems(env: Env): Promise<Item[]> {
  return (await env.DB.prepare('SELECT * FROM score_items WHERE active = 1 ORDER BY sort, id').all<Item>()).results
}

function Tabs(props: { user: User; active: string }) {
  const t = [
    { href: '/achievements', label: 'My achievements', key: 'mine', show: true },
    { href: '/achievements/huffaz', label: 'Huffaz', key: 'huffaz', show: true },
    { href: '/achievements/scores', label: 'Enter scorecards', key: 'scores', show: can(props.user, 'achievements.score') },
    { href: '/achievements/items', label: 'Scorecard items', key: 'items', show: can(props.user, 'achievements.manage') },
  ].filter((x) => x.show)
  return <div class="tabs">{t.map((x) => <a href={x.href} class={props.active === x.key ? 'active' : ''}>{x.label}</a>)}</div>
}

function HafizList(props: { rows: Hafiz[]; showTeacher?: boolean; review?: boolean; canDelete?: (h: Hafiz) => boolean }) {
  if (!props.rows.length) return <Empty>No students recorded yet.</Empty>
  return (
    <ul class="away-list hafiz-list">
      {props.rows.map((h) => (
        <li>
          <span class="hafiz-badge">🏅</span>
          <div class="grow">
            <b>{h.student_name}</b>{h.student_its ? <span class="muted small"> · ITS {h.student_its}</span> : null}
            <div class="muted small">Hafiz on {fmtDate(h.completed_on)}{h.section_name ? ` · ${h.section_name}` : ''}{props.showTeacher ? ` · under ${h.teacher_name}` : ''}{h.notes ? ` · ${h.notes}` : ''}</div>
          </div>
          {h.status !== 'approved' ? <span class={`pill pill-${h.status}`}>{h.status === 'pending' ? 'awaiting approval' : h.status}</span> : <span class="pill pill-approved">confirmed</span>}
          {props.review && h.status === 'pending' ? (
            <span class="row-actions">
              <form method="post" action={`/achievements/hafiz/${h.id}/review`}><input type="hidden" name="decision" value="approved" /><button class="btn btn-sm btn-merit">Confirm</button></form>
              <form method="post" action={`/achievements/hafiz/${h.id}/review`}><input type="hidden" name="decision" value="rejected" /><button class="btn btn-sm">Reject</button></form>
            </span>
          ) : null}
          {props.canDelete?.(h) ? (
            <form method="post" action={`/achievements/hafiz/${h.id}/delete`} data-confirm={`Remove ${h.student_name}?`}><button class="btn btn-sm linklike">Remove</button></form>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function Scorecard(props: { items: Item[]; scores: Map<number, { points: number; note: string | null }> }) {
  if (!props.items.length) return <Empty>The Principal has not set the scorecard items yet.</Empty>
  const total = props.items.reduce((n, i) => n + (props.scores.get(i.id)?.points ?? 0), 0)
  const max = props.items.reduce((n, i) => n + i.max_points, 0)
  const filled = props.items.some((i) => props.scores.has(i.id))
  return (
    <>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Item</th><th class="num">Score</th><th>Remarks</th></tr></thead>
        <tbody>
          {props.items.map((i) => {
            const s = props.scores.get(i.id)
            return (
              <tr>
                <td><b>{i.name}</b>{i.description ? <div class="muted small">{i.description}</div> : null}</td>
                <td class="num">{s ? <><b>{s.points}</b><span class="muted"> / {i.max_points}</span></> : <span class="muted">— / {i.max_points}</span>}</td>
                <td class="small">{s?.note ?? ''}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot><tr><th>Total</th><th class="num">{filled ? <>{Math.round(total * 10) / 10} <span class="muted">/ {max}</span></> : '—'}</th><th>{filled ? `${Math.round((total / (max || 1)) * 100)}%` : 'Not scored yet'}</th></tr></tfoot>
      </table></div>
    </>
  )
}

// ---------- a teacher's achievements (own, or ?teacher= for those who may view them) ----------

app.get('/', async (c) => {
  const user = c.get('user')
  const tz = c.env.TIMEZONE
  const month = isMonth(c.req.query('month')) ? c.req.query('month')! : currentMonth(tz)
  const qid = Number(c.req.query('teacher')) || null
  let target: User | null = isTeacher(user) ? user : null
  if (qid && qid !== user.id) {
    const t = await getUserById(c.env, qid)
    if (!t || !(covers(user, 'teachers.view', t) || covers(user, 'achievements.score', t) || covers(user, 'achievements.approve', t))) return c.text('Forbidden', 403)
    target = t
  }
  if (!target) return c.redirect('/achievements/huffaz', 303)
  const own = target.id === user.id
  const [huffaz, items, scoreRows] = await Promise.all([
    c.env.DB.prepare(`${HAFIZ_SELECT} WHERE h.teacher_id = ? ORDER BY h.completed_on DESC`).bind(target.id).all<Hafiz>(),
    activeItems(c.env),
    c.env.DB.prepare('SELECT item_id, points, note FROM scores WHERE teacher_id = ? AND month = ?').bind(target.id, month).all<{ item_id: number; points: number; note: string | null }>(),
  ])
  const scores = new Map(scoreRows.results.map((r) => [r.item_id, r]))
  const confirmed = huffaz.results.filter((h) => h.status === 'approved').length
  const q = (m: string) => `/achievements?month=${m}${own ? '' : `&teacher=${target!.id}`}`
  const sections = (await listSections(c.env)).filter((s) => target!.section_ids.includes(s.id))

  return page(c, 'Achievements',
    <>
      <PageHead title={own ? 'My achievements' : `Achievements · ${target.full_name}`} sub={`${confirmed} student${confirmed === 1 ? '' : 's'} became Hafiz under ${own ? 'your' : 'their'} supervision`} />
      <Tabs user={user} active={own ? 'mine' : ''} />
      <div class="grid-2">
        <section class="card">
          <div class="card-head"><h2>Huffaz</h2><span class="hafiz-count">🏅 {confirmed}</span></div>
          <HafizList rows={huffaz.results} canDelete={(h) => (own && h.status === 'pending') || covers(user, 'achievements.approve', target!)} review={!own && covers(user, 'achievements.approve', target)} />
          {own || covers(user, 'achievements.approve', target) ? (
            <details class="add-hafiz" open={!huffaz.results.length}>
              <summary>+ Add a student who became Hafiz</summary>
              <form method="post" action="/achievements/hafiz" class="stack">
                {own ? null : <input type="hidden" name="teacher_id" value={String(target.id)} />}
                <div class="form-grid">
                  <label>Student name<input name="student_name" required maxlength={100} /></label>
                  <label>Student ITS <span class="hint">optional</span><input name="student_its" inputmode="numeric" pattern="\d{8}" maxlength={8} /></label>
                  <label>Became Hafiz on<input type="date" name="completed_on" required max={todayISO(tz)} value={todayISO(tz)} /></label>
                  {sections.length ? (
                    <label>Section
                      <select name="section_id"><option value="">—</option>{sections.map((s) => <option value={String(s.id)} selected={sections.length === 1}>{s.name}</option>)}</select>
                    </label>
                  ) : null}
                </div>
                <label>Notes <span class="hint">optional</span><input name="notes" maxlength={200} placeholder="e.g. completed in 3 years" /></label>
                <div><button class="btn btn-primary" type="submit">{own && !covers(user, 'achievements.approve', target) ? 'Send for confirmation' : 'Add'}</button></div>
              </form>
            </details>
          ) : null}
        </section>
        <section class="card">
          <div class="card-head">
            <h2>Scorecard · {fmtMonth(month)}</h2>
            <span class="row-actions"><a class="btn btn-sm" href={q(shiftMonth(month, -1))}>‹</a><a class="btn btn-sm" href={q(shiftMonth(month, 1))}>›</a></span>
          </div>
          <Scorecard items={items} scores={scores} />
        </section>
      </div>
    </>,
  )
})

// ---------- Huffaz: school-wide honour roll + approvals ----------

app.get('/huffaz', async (c) => {
  const user = c.get('user')
  const scope = scopeOf(user, 'achievements.approve')
  const [{ results: roll }, pending] = await Promise.all([
    c.env.DB.prepare(`${HAFIZ_SELECT} WHERE h.status = 'approved' ORDER BY h.completed_on DESC LIMIT 200`).all<Hafiz>(),
    scope ? c.env.DB.prepare(
      `${HAFIZ_SELECT} WHERE h.status = 'pending'${scope === 'all' ? '' : ` AND EXISTS (SELECT 1 FROM user_sections us WHERE us.user_id = h.teacher_id AND us.section_id IN (${scope.map(() => '?').join(',')}))`} ORDER BY h.created_at`,
    ).bind(...(scope === 'all' ? [] : scope)).all<Hafiz>() : Promise.resolve({ results: [] as Hafiz[] }),
  ])
  const year = todayISO(c.env.TIMEZONE).slice(0, 4)
  const byTeacher = new Map<string, number>()
  for (const h of roll) byTeacher.set(h.teacher_name, (byTeacher.get(h.teacher_name) ?? 0) + 1)
  return page(c, 'Huffaz',
    <>
      <PageHead title="Huffaz" sub={`${roll.length} students confirmed as Hafiz · ${roll.filter((h) => h.completed_on.startsWith(year)).length} in ${year}`} />
      <Tabs user={user} active="huffaz" />
      {pending.results.length ? (
        <section class="card">
          <h2>Waiting for confirmation</h2>
          <HafizList rows={pending.results} showTeacher review canDelete={() => true} />
        </section>
      ) : null}
      <div class="grid-2">
        <section class="card">
          <h2>Honour roll</h2>
          <HafizList rows={roll} showTeacher />
        </section>
        <section class="card">
          <h2>Teachers</h2>
          {byTeacher.size === 0 ? <Empty>No Huffaz yet.</Empty> : (
            <ol class="mini-board">
              {[...byTeacher].sort((a, b) => b[1] - a[1]).map(([name, n]) => <li><span class="grow">{name}</span><b>🏅 {n}</b></li>)}
            </ol>
          )}
        </section>
      </div>
    </>,
  )
})

app.post('/hafiz', async (c) => {
  const user = c.get('user')
  const body = await c.req.parseBody()
  const tid = Number(body.teacher_id) || user.id
  const target = tid === user.id ? user : await getUserById(c.env, tid)
  if (!target || !isTeacher(target)) return c.text('Forbidden', 403)
  const approver = covers(user, 'achievements.approve', target)
  if (target.id !== user.id && !approver) return c.text('Forbidden', 403)
  const back_ = target.id === user.id ? '/achievements' : `/achievements?teacher=${target.id}`
  const name = str(body.student_name, 100)
  const its = str(body.student_its, 8)
  const date = str(body.completed_on, 10)
  const section = Number(body.section_id)
  if (!name) return back(c, back_, 'err', "Enter the student's name.")
  if (its && !/^\d{8}$/.test(its)) return back(c, back_, 'err', 'Student ITS must be 8 digits (or leave it empty).')
  if (!isISODate(date) || date > todayISO(c.env.TIMEZONE)) return back(c, back_, 'err', 'Enter a valid date (not in the future).')
  const status = approver ? 'approved' : 'pending'
  await c.env.DB.prepare(
    `INSERT INTO hafiz_records (teacher_id, student_name, student_its, section_id, completed_on, notes, status, submitted_by, reviewed_by, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(target.id, name, its || null, target.section_ids.includes(section) ? section : null, date, str(body.notes, 200) || null, status, user.id,
    approver ? user.id : null, approver ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null).run()
  c.executionCtx.waitUntil((async () => {
    if (status === 'pending') {
      const to = (await usersWithPermission(c.env, 'achievements.approve', target.section_ids)).filter((id) => id !== user.id)
      await notifyUsers(c.env, to, { title: `Hafiz to confirm: ${name}`, body: `${target.full_name} reports ${name} became Hafiz on ${fmtDate(date)}.`, url: '/achievements/huffaz', kind: 'achievement' })
    } else if (target.id !== user.id) {
      await notifyUsers(c.env, [target.id], { title: `Mabrook! ${name} recorded as Hafiz`, body: `Under your supervision · ${fmtDate(date)}`, url: '/achievements', kind: 'achievement' })
    }
  })())
  return back(c, back_, 'ok', status === 'approved' ? `${name} added to the Huffaz.` : `${name} sent for confirmation.`)
})

app.post('/hafiz/:id/review', requirePerm('achievements.approve'), async (c) => {
  const user = c.get('user')
  const h = await c.env.DB.prepare(`${HAFIZ_SELECT} WHERE h.id = ?`).bind(Number(c.req.param('id'))).first<Hafiz>()
  const target = h ? await getUserById(c.env, h.teacher_id) : null
  if (!h || !target || !covers(user, 'achievements.approve', target)) return c.text('Forbidden', 403)
  const decision = (await c.req.parseBody()).decision === 'approved' ? 'approved' : 'rejected'
  await c.env.DB.prepare(`UPDATE hafiz_records SET status = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ? AND status = 'pending'`).bind(decision, user.id, h.id).run()
  c.executionCtx.waitUntil(notifyUsers(c.env, [h.teacher_id], {
    title: decision === 'approved' ? `Mabrook! ${h.student_name} confirmed as Hafiz` : `Hafiz record not confirmed: ${h.student_name}`,
    url: '/achievements', kind: 'achievement',
  }))
  return back(c, c.req.header('Referer')?.includes('/huffaz') ? '/achievements/huffaz' : `/achievements?teacher=${h.teacher_id}`, 'ok', `${h.student_name}: ${decision === 'approved' ? 'confirmed' : 'rejected'}.`)
})

app.post('/hafiz/:id/delete', async (c) => {
  const user = c.get('user')
  const h = await c.env.DB.prepare('SELECT * FROM hafiz_records WHERE id = ?').bind(Number(c.req.param('id'))).first<{ id: number; teacher_id: number; status: string }>()
  if (!h) return c.notFound()
  const target = await getUserById(c.env, h.teacher_id)
  const ok = (h.teacher_id === user.id && h.status === 'pending') || (target && covers(user, 'achievements.approve', target))
  if (!ok) return c.text('Forbidden', 403)
  await c.env.DB.prepare('DELETE FROM hafiz_records WHERE id = ?').bind(h.id).run()
  return back(c, h.teacher_id === user.id ? '/achievements' : '/achievements/huffaz', 'ok', 'Removed.')
})

// ---------- scorecard items (Principal) ----------

app.get('/items', requirePerm('achievements.manage'), async (c) => {
  const user = c.get('user')
  const { results: items } = await c.env.DB.prepare('SELECT * FROM score_items ORDER BY active DESC, sort, id').all<Item>()
  return page(c, 'Scorecard items',
    <>
      <PageHead title="Monthly scorecard items" sub="What every teacher is scored on each month, e.g. Sabaq completed, Murajaat tests, punctuality, class discipline. Each item has a maximum score." />
      <Tabs user={user} active="items" />
      <form method="post" action="/achievements/items" class="card">
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Order</th><th>Item</th><th>Description</th><th>Max</th><th>In use</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr>
                <td><input type="number" name={`sort_${i.id}`} value={String(i.sort)} min={0} max={99} style="width:5em" /></td>
                <td><input name={`name_${i.id}`} value={i.name} required maxlength={80} /></td>
                <td><input name={`desc_${i.id}`} value={i.description ?? ''} maxlength={200} /></td>
                <td><input type="number" name={`max_${i.id}`} value={String(i.max_points)} min={1} max={1000} style="width:6em" /></td>
                <td><label class="check"><input type="checkbox" name={`active_${i.id}`} value="1" checked={!!i.active} /> yes</label></td>
              </tr>
            ))}
            {[0, 1, 2].map((k) => (
              <tr>
                <td><input type="number" name={`sort_new${k}`} value={String(items.length + k + 1)} min={0} max={99} style="width:5em" /></td>
                <td><input name={`name_new${k}`} maxlength={80} placeholder={k === 0 ? 'Add an item, e.g. Sabaq completed' : 'Add an item'} /></td>
                <td><input name={`desc_new${k}`} maxlength={200} /></td>
                <td><input type="number" name={`max_new${k}`} value="10" min={1} max={1000} style="width:6em" /></td>
                <td></td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <p class="hint">Untick "In use" to retire an item; past scores are kept.</p>
        <button class="btn btn-primary" type="submit">Save items</button>
      </form>
    </>,
  )
})

app.post('/items', requirePerm('achievements.manage'), async (c) => {
  const body = await c.req.parseBody()
  const { results: items } = await c.env.DB.prepare('SELECT * FROM score_items').all<Item>()
  const int = (v: unknown, d: number, lo: number, hi: number) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d }
  const stmts: D1PreparedStatement[] = items.map((i) => c.env.DB.prepare('UPDATE score_items SET name = ?, description = ?, max_points = ?, sort = ?, active = ? WHERE id = ?')
    .bind(str(body[`name_${i.id}`], 80) || i.name, str(body[`desc_${i.id}`], 200) || null, int(body[`max_${i.id}`], i.max_points, 1, 1000), int(body[`sort_${i.id}`], i.sort, 0, 99), body[`active_${i.id}`] === '1' ? 1 : 0, i.id))
  for (const k of [0, 1, 2]) {
    const name = str(body[`name_new${k}`], 80)
    if (name) stmts.push(c.env.DB.prepare('INSERT INTO score_items (name, description, max_points, sort) VALUES (?, ?, ?, ?)')
      .bind(name, str(body[`desc_new${k}`], 200) || null, int(body[`max_new${k}`], 10, 1, 1000), int(body[`sort_new${k}`], items.length + k + 1, 0, 99)))
  }
  if (stmts.length) await c.env.DB.batch(stmts)
  return back(c, '/achievements/items', 'ok', 'Scorecard items saved.')
})

// ---------- enter scores (achievements.score; own sections for heads) ----------

async function scoreTeachers(env: Env, user: User, filter: number[] | null) {
  const scope = scopeOf(user, 'achievements.score')
  if (!scope) return []
  const where = [`u.status = 'active'`, `u.role != 'coordinator'`]
  const args: unknown[] = []
  const ids = scope === 'all' ? filter : (filter ? filter.filter((id) => scope.includes(id)) : scope)
  if (ids) { const f = inSections(ids); where.push(f.sql); args.push(...f.args) }
  return (await env.DB.prepare(`SELECT u.id, u.full_name, u.photo_key, ${SECTION_NAMES_SQL} AS section_name FROM users u WHERE ${where.join(' AND ')} ORDER BY section_name COLLATE NOCASE, u.full_name COLLATE NOCASE`)
    .bind(...args).all<{ id: number; full_name: string; photo_key: string | null; section_name: string | null }>()).results
}

app.get('/scores', requirePerm('achievements.score'), async (c) => {
  const user = c.get('user')
  const month = isMonth(c.req.query('month')) ? c.req.query('month')! : currentMonth(c.env.TIMEZONE)
  const all = await listSections(c.env)
  const scope = scopeOf(user, 'achievements.score')
  const sections = scope === 'all' ? all : all.filter((s) => Array.isArray(scope) && scope.includes(s.id))
  const sectionParam = c.req.query('section') ?? ''
  const teachers = await scoreTeachers(c.env, user, parseSectionFilter(sectionParam, all))
  const items = await activeItems(c.env)
  const { results } = await c.env.DB.prepare('SELECT teacher_id, item_id, points, note FROM scores WHERE month = ?').bind(month).all<{ teacher_id: number; item_id: number; points: number; note: string | null }>()
  const val = new Map(results.map((r) => [`${r.teacher_id}_${r.item_id}`, r]))
  const q = (m: string) => `/achievements/scores?month=${m}${sectionParam ? `&section=${sectionParam}` : ''}`
  const max = items.reduce((n, i) => n + i.max_points, 0)

  return page(c, 'Enter scorecards',
    <>
      <PageHead title="Monthly scorecards" sub={`${fmtMonth(month)} · enter each teacher's score per item. Teachers see their own card under Achievements.`} />
      <Tabs user={user} active="scores" />
      <form method="get" class="filters card">
        <a class="btn btn-sm" href={q(shiftMonth(month, -1))}>‹</a>
        <input type="month" name="month" value={month} />
        <a class="btn btn-sm" href={q(shiftMonth(month, 1))}>›</a>
        {sections.length > 1 ? <SectionSelect sections={sections} value={sectionParam} /> : null}
        <button class="btn btn-sm">Show</button>
      </form>
      {!items.length ? <Empty>No scorecard items yet.{can(user, 'achievements.manage') ? <> <a href="/achievements/items">Set them up</a>.</> : ' The Principal sets them up.'}</Empty>
        : !teachers.length ? <Empty>No teachers in the sections you can score.</Empty> : (
          <form method="post" action="/achievements/scores" class="card">
            <input type="hidden" name="month" value={month} />
            <div class="table-wrap"><table class="table score-grid">
              <thead><tr><th>Teacher</th>{items.map((i) => <th class="num" title={i.description ?? ''}>{i.name}<small class="muted"> /{i.max_points}</small></th>)}<th class="num">Total /{max}</th></tr></thead>
              <tbody>
                {teachers.map((t) => {
                  const total = items.reduce((n, i) => n + (val.get(`${t.id}_${i.id}`)?.points ?? 0), 0)
                  return (
                    <tr>
                      <td><div class="who-cell"><Avatar id={t.id} name={t.full_name} photo={t.photo_key} size={28} /><span><a href={`/achievements?teacher=${t.id}&month=${month}`}>{t.full_name}</a><small class="muted"> {t.section_name ?? ''}</small></span></div>
                        <input type="hidden" name="t" value={String(t.id)} /></td>
                      {items.map((i) => {
                        const v = val.get(`${t.id}_${i.id}`)
                        return <td class="num"><input type="number" name={`s_${t.id}_${i.id}`} value={v ? String(v.points) : ''} min={0} max={i.max_points} step="0.5" aria-label={`${t.full_name} ${i.name}`} /></td>
                      })}
                      <td class="num"><b>{Math.round(total * 10) / 10}</b></td>
                    </tr>
                  )
                })}
              </tbody>
            </table></div>
            <label class="check" style="margin-top:10px"><input type="checkbox" name="tell" value="1" checked /> Notify teachers that their scorecard is ready</label>
            <div style="margin-top:8px"><button class="btn btn-primary" type="submit">Save scores</button></div>
          </form>
        )}
    </>,
  )
})

app.post('/scores', requirePerm('achievements.score'), async (c) => {
  const user = c.get('user')
  const body = await c.req.parseBody({ all: true })
  const month = typeof body.month === 'string' && isMonth(body.month) ? body.month : null
  if (!month) return back(c, '/achievements/scores', 'err', 'Pick a month.')
  const allowed = new Set((await scoreTeachers(c.env, user, null)).map((t) => t.id))
  const items = new Map((await activeItems(c.env)).map((i) => [i.id, i]))
  const stmts: D1PreparedStatement[] = []
  const touched = new Set<number>()
  for (const [k, v] of Object.entries(body)) {
    const m = /^s_(\d+)_(\d+)$/.exec(k)
    if (!m) continue
    const tid = Number(m[1]), iid = Number(m[2])
    const item = items.get(iid)
    if (!allowed.has(tid) || !item) continue
    const raw = Array.isArray(v) ? v[0] : v
    if (typeof raw !== 'string') continue
    if (raw.trim() === '') { stmts.push(c.env.DB.prepare('DELETE FROM scores WHERE teacher_id = ? AND month = ? AND item_id = ?').bind(tid, month, iid)); continue }
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0) continue
    stmts.push(c.env.DB.prepare(
      `INSERT INTO scores (teacher_id, month, item_id, points, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(teacher_id, month, item_id) DO UPDATE SET points = excluded.points, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).bind(tid, month, iid, Math.min(n, item.max_points), user.id))
    touched.add(tid)
  }
  for (let i = 0; i < stmts.length; i += 80) await c.env.DB.batch(stmts.slice(i, i + 80))
  if (body.tell === '1' && touched.size) {
    c.executionCtx.waitUntil(notifyUsers(c.env, [...touched], { title: `Your scorecard for ${fmtMonth(month)} is ready`, url: `/achievements?month=${month}`, kind: 'achievement' }))
  }
  return back(c, `/achievements/scores?month=${month}`, 'ok', `Scores saved for ${touched.size} teacher${touched.size === 1 ? '' : 's'}.`)
})

export default app
