import { Hono } from 'hono'
import type { AppEnv, Env, User } from '../types'
import { page, PageHead, Empty } from '../views/layout'
import { sectionLabel } from '../views/components'
import { getUserById, isTeacher, requirePerm } from '../lib/auth'
import { can, covers, scopeOf } from '../lib/permissions'
import { listSections } from '../lib/queries'
import { back, fmtDate, str, todayISO, weekdayMon0 } from '../lib/util'

// Period timetable
//   periods   – the school's bell schedule (Period 1 … 8, times editable)
//   timetable – one row per teacher × weekday × period: which section, subject and room
// Everyone sees their own timetable; timetable.view / timetable.manage cover other teachers
// (everyone, or the sections the holder heads); periods.manage edits the bell schedule.

const app = new Hono<AppEnv>()

export const WEEKDAYS = [
  { n: 1, short: 'Mon', name: 'Monday' }, { n: 2, short: 'Tue', name: 'Tuesday' }, { n: 3, short: 'Wed', name: 'Wednesday' },
  { n: 4, short: 'Thu', name: 'Thursday' }, { n: 5, short: 'Fri', name: 'Friday' }, { n: 6, short: 'Sat', name: 'Saturday' },
  { n: 7, short: 'Sun', name: 'Sunday' },
]
/** Days shown in grids: Monday–Saturday, plus Sunday when something is scheduled on it. */
const daysFor = (rows: { weekday: number }[]) => WEEKDAYS.filter((d) => d.n <= 6 || rows.some((r) => r.weekday === 7))

type Period = { id: number; name: string; start_time: string | null; end_time: string | null; sort: number }
type Slot = { id: number; teacher_id: number; teacher_name?: string; weekday: number; period_id: number; section_id: number | null; section_name: string | null; subject: string | null; room: string | null }

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const periodTime = (p: Pick<Period, 'start_time' | 'end_time'>) => (p.start_time ? `${p.start_time}${p.end_time ? `–${p.end_time}` : ''}` : '')

export async function listPeriods(env: Env): Promise<Period[]> {
  const { results } = await env.DB.prepare('SELECT * FROM periods ORDER BY sort, id').all<Period>()
  return results
}

const SLOT_SELECT = `SELECT t.*, s.name AS section_name, u.full_name AS teacher_name FROM timetable t
  LEFT JOIN sections s ON s.id = t.section_id JOIN users u ON u.id = t.teacher_id`

/** ISO date → 1 (Mon) … 7 (Sun). */
export const weekdayOf = (iso: string) => weekdayMon0(iso) + 1

/** A teacher's classes on a date, in period order. */
export async function todayClasses(env: Env, teacherId: number, date: string) {
  const { results } = await env.DB.prepare(
    `SELECT p.name AS period, p.start_time, p.end_time, s.name AS section_name, t.subject, t.room
       FROM timetable t JOIN periods p ON p.id = t.period_id LEFT JOIN sections s ON s.id = t.section_id
      WHERE t.teacher_id = ? AND t.weekday = ? ORDER BY p.sort, p.id`,
  ).bind(teacherId, weekdayOf(date)).all<{ period: string; start_time: string | null; end_time: string | null; section_name: string | null; subject: string | null; room: string | null }>()
  return results
}

export function TodayClasses(props: { rows: Awaited<ReturnType<typeof todayClasses>> }) {
  if (!props.rows.length) return <Empty>No classes scheduled for you today.</Empty>
  return (
    <ul class="away-list">
      {props.rows.map((r) => (
        <li>
          <div class="grow"><b>{r.period}</b> <span class="muted small">{periodTime(r)}</span></div>
          <div>{r.section_name ?? '—'}{r.subject ? ` · ${r.subject}` : ''}{r.room ? <span class="muted small"> · {r.room}</span> : null}</div>
        </li>
      ))}
    </ul>
  )
}

function Grid(props: { periods: Period[]; slots: Slot[]; show: 'section' | 'teacher'; today?: number }) {
  const days = daysFor(props.slots)
  const at = (d: number, p: number) => props.slots.filter((s) => s.weekday === d && s.period_id === p)
  return (
    <div class="table-wrap">
      <table class="table timetable">
        <thead><tr><th>Period</th>{days.map((d) => <th class={props.today === d.n ? 'tt-today' : ''}>{d.short}</th>)}</tr></thead>
        <tbody>
          {props.periods.map((p) => (
            <tr>
              <th><b>{p.name}</b><small class="muted">{periodTime(p)}</small></th>
              {days.map((d) => (
                <td class={props.today === d.n ? 'tt-today' : ''}>
                  {at(d.n, p.id).map((s) => (
                    <div class="tt-cell">
                      <b>{props.show === 'section' ? (s.section_name ?? '—') : s.teacher_name}</b>
                      {s.subject ? <span>{s.subject}</span> : null}
                      {s.room ? <small class="muted">{s.room}</small> : null}
                    </div>
                  ))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Teachers whose timetable `user` may see with `perm`. */
async function teachersInScope(env: Env, user: User, perm: 'timetable.view' | 'timetable.manage') {
  const scope = scopeOf(user, perm)
  if (scope == null) return []
  const where = [`u.status = 'active'`, `u.role != 'coordinator'`]
  const args: number[] = []
  if (scope !== 'all') {
    where.push(`EXISTS (SELECT 1 FROM user_sections us WHERE us.user_id = u.id AND us.section_id IN (${scope.map(() => '?').join(',')}))`)
    args.push(...scope)
  }
  const { results } = await env.DB.prepare(`SELECT u.id, u.full_name FROM users u WHERE ${where.join(' AND ')} ORDER BY u.full_name COLLATE NOCASE`).bind(...args).all<{ id: number; full_name: string }>()
  return results
}

function Tabs(props: { user: User; active: string }) {
  const t = [
    { href: '/timetable', label: 'Timetable', key: 'view' },
    can(props.user, 'timetable.manage') ? { href: '/timetable/edit', label: 'Edit', key: 'edit' } : null,
    can(props.user, 'periods.manage') ? { href: '/timetable/periods', label: 'Periods', key: 'periods' } : null,
  ].filter(Boolean) as { href: string; label: string; key: string }[]
  if (t.length < 2) return null
  return <div class="tabs">{t.map((x) => <a href={x.href} class={props.active === x.key ? 'active' : ''}>{x.label}</a>)}</div>
}

// ---------- view ----------

app.get('/', async (c) => {
  const user = c.get('user')
  const tz = c.env.TIMEZONE
  const today = todayISO(tz)
  const wd = weekdayOf(today)
  const periods = await listPeriods(c.env)
  const viewScope = scopeOf(user, 'timetable.view') ?? scopeOf(user, 'timetable.manage')
  const teachers = viewScope ? await teachersInScope(c.env, user, scopeOf(user, 'timetable.view') ? 'timetable.view' : 'timetable.manage') : []
  const allSections = await listSections(c.env)
  const sections = viewScope === 'all' ? allSections : allSections.filter((s) => Array.isArray(viewScope) && viewScope.includes(s.id))

  const qTeacher = Number(c.req.query('teacher')) || null
  const qSection = Number(c.req.query('section')) || null
  let title = 'My timetable'
  let slots: Slot[] = []
  let show: 'section' | 'teacher' = 'section'
  let editLink: string | null = null

  if (qSection) {
    if (!sections.some((s) => s.id === qSection)) return c.text('Forbidden: you cannot view this section’s timetable.', 403)
    const sec = sections.find((s) => s.id === qSection)!
    title = `Section · ${sec.name}`
    show = 'teacher'
    slots = (await c.env.DB.prepare(`${SLOT_SELECT} WHERE t.section_id = ?`).bind(qSection).all<Slot>()).results
  } else {
    const targetId = qTeacher ?? (isTeacher(user) ? user.id : null)
    if (targetId) {
      const target = targetId === user.id ? user : await getUserById(c.env, targetId)
      if (!target) return c.notFound()
      if (target.id !== user.id && !teachers.some((t) => t.id === target.id)) return c.text('Forbidden: this teacher is not in the sections you can see.', 403)
      title = target.id === user.id ? 'My timetable' : `Timetable · ${target.full_name}`
      slots = (await c.env.DB.prepare(`${SLOT_SELECT} WHERE t.teacher_id = ?`).bind(target.id).all<Slot>()).results
      if (covers(user, 'timetable.manage', target)) editLink = `/timetable/edit?teacher=${target.id}`
    } else title = 'Timetable'
  }

  // Cover needed: classes today whose teacher is on leave or absent.
  let cover: (Slot & { period_name: string; status: string })[] = []
  if (viewScope) {
    const { results } = await c.env.DB.prepare(
      `SELECT t.*, s.name AS section_name, u.full_name AS teacher_name, p.name AS period_name, a.status
         FROM timetable t JOIN users u ON u.id = t.teacher_id JOIN periods p ON p.id = t.period_id
         JOIN attendance a ON a.teacher_id = t.teacher_id AND a.date = ? AND a.status IN ('absent', 'casual_leave', 'eval_absent')
         LEFT JOIN sections s ON s.id = t.section_id
        WHERE t.weekday = ? ORDER BY p.sort, u.full_name`,
    ).bind(today, wd).all<any>()
    cover = viewScope === 'all' ? results : results.filter((r) => teachers.some((t) => t.id === r.teacher_id))
  }

  return page(c, 'Timetable',
    <>
      <PageHead title={title} sub={`Today is ${WEEKDAYS[wd - 1]!.name}, ${fmtDate(today)}`} actions={editLink ? <a class="btn btn-sm" href={editLink}>Edit timetable</a> : null} />
      <Tabs user={user} active="view" />
      {viewScope ? (
        <form method="get" class="filters card">
          <select name="teacher" onchange="this.form.submit()">
            <option value="">{isTeacher(user) ? 'My timetable' : 'Pick a teacher…'}</option>
            {teachers.map((t) => <option value={String(t.id)} selected={qTeacher === t.id}>{t.full_name}</option>)}
          </select>
          <span class="muted small">or</span>
          <select name="section">
            <option value="">Section view…</option>
            {sections.map((s) => <option value={String(s.id)} selected={qSection === s.id}>{sectionLabel(s)}</option>)}
          </select>
          <button class="btn btn-sm">Show</button>
        </form>
      ) : null}
      {viewScope && cover.length ? (
        <section class="card">
          <h2>Cover needed today</h2>
          <p class="muted small">Classes today whose teacher is marked absent or on leave.</p>
          <ul class="away-list">
            {cover.map((r) => (
              <li><div class="grow"><b>{r.period_name}</b> · {r.section_name ?? '—'}{r.subject ? ` · ${r.subject}` : ''}</div><div>{r.teacher_name} <span class="pill pill-rejected">{r.status === 'absent' ? 'A' : r.status === 'casual_leave' ? 'CL' : 'EA'}</span></div></li>
            ))}
          </ul>
        </section>
      ) : null}
      <section class="card">
        {!qSection && !qTeacher && !isTeacher(user) ? <Empty>Pick a teacher or a section above.</Empty>
          : slots.length === 0 ? <Empty>No classes scheduled yet.{editLink ? <> <a href={editLink}>Add them</a>.</> : ' The timetable is set by the Principal or your section head.'}</Empty>
          : <Grid periods={periods} slots={slots} show={show} today={wd} />}
      </section>
    </>,
  )
})

// ---------- edit a teacher's week ----------

app.get('/edit', requirePerm('timetable.manage'), async (c) => {
  const user = c.get('user')
  const teachers = await teachersInScope(c.env, user, 'timetable.manage')
  const id = Number(c.req.query('teacher')) || null
  const target = id ? await getUserById(c.env, id) : null
  if (id && (!target || !teachers.some((t) => t.id === id))) return c.text('Forbidden: this teacher is not in the sections you manage.', 403)
  const periods = await listPeriods(c.env)
  const sections = await listSections(c.env)
  const slots = target ? (await c.env.DB.prepare(`${SLOT_SELECT} WHERE t.teacher_id = ?`).bind(target.id).all<Slot>()).results : []
  const days = WEEKDAYS.filter((d) => d.n <= 6 || slots.some((s) => s.weekday === 7) || c.req.query('sunday') === '1')
  const at = (d: number, p: number) => slots.find((s) => s.weekday === d && s.period_id === p)

  return page(c, 'Edit timetable',
    <>
      <PageHead title={target ? `Edit timetable · ${target.full_name}` : 'Edit timetable'} sub="Pick the section for each period the teacher takes; leave a period blank if free." />
      <Tabs user={user} active="edit" />
      <form method="get" class="filters card">
        <select name="teacher" onchange="this.form.submit()">
          <option value="">Pick a teacher…</option>
          {teachers.map((t) => <option value={String(t.id)} selected={id === t.id}>{t.full_name}</option>)}
        </select>
        <button class="btn btn-sm">Open</button>
      </form>
      {target ? (
        periods.length === 0 ? <Empty>No periods defined yet. <a href="/timetable/periods">Add periods</a> first.</Empty> : (
          <form method="post" action={`/timetable/edit/${target.id}`} class="card">
            <div class="table-wrap">
              <table class="table timetable tt-edit">
                <thead><tr><th>Period</th>{days.map((d) => <th>{d.short}</th>)}</tr></thead>
                <tbody>
                  {periods.map((p) => (
                    <tr>
                      <th><b>{p.name}</b><small class="muted">{periodTime(p)}</small></th>
                      {days.map((d) => {
                        const s = at(d.n, p.id)
                        const k = `${d.n}_${p.id}`
                        return (
                          <td>
                            <select name={`sec_${k}`} aria-label={`${d.name} ${p.name} section`}>
                              <option value="">— free —</option>
                              {sections.map((x) => <option value={String(x.id)} selected={s?.section_id === x.id}>{x.name}</option>)}
                            </select>
                            <input name={`sub_${k}`} value={s?.subject ?? ''} placeholder="Subject" maxlength={60} aria-label={`${d.name} ${p.name} subject`} />
                            <input name={`room_${k}`} value={s?.room ?? ''} placeholder="Room" maxlength={30} aria-label={`${d.name} ${p.name} room`} />
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div class="row-actions" style="margin-top:12px">
              <button class="btn btn-primary" type="submit">Save timetable</button>
              {days.length < 7 ? <a class="btn btn-sm" href={`/timetable/edit?teacher=${target.id}&sunday=1`}>Add Sunday</a> : null}
              <a class="btn btn-sm" href={`/timetable?teacher=${target.id}`}>View</a>
            </div>
          </form>
        )
      ) : null}
    </>,
  )
})

app.post('/edit/:id', requirePerm('timetable.manage'), async (c) => {
  const user = c.get('user')
  const target = await getUserById(c.env, Number(c.req.param('id')))
  if (!target || !isTeacher(target) || !covers(user, 'timetable.manage', target)) return c.text('Forbidden', 403)
  const body = await c.req.parseBody()
  const periods = new Set((await listPeriods(c.env)).map((p) => p.id))
  const sections = new Map((await listSections(c.env)).map((s) => [s.id, s.name]))
  const rows: { weekday: number; period: number; section: number | null; subject: string; room: string }[] = []
  for (const key of Object.keys(body)) {
    const m = /^sec_([1-7])_(\d+)$/.exec(key)
    if (!m) continue
    const weekday = Number(m[1]), period = Number(m[2])
    if (!periods.has(period)) continue
    const sec = Number(body[key])
    const section = sections.has(sec) ? sec : null
    const subject = str(body[`sub_${weekday}_${period}`], 60)
    const room = str(body[`room_${weekday}_${period}`], 30)
    if (section || subject) rows.push({ weekday, period, section, subject, room })
  }
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM timetable WHERE teacher_id = ?').bind(target.id),
    ...rows.map((r) => c.env.DB.prepare('INSERT INTO timetable (teacher_id, weekday, period_id, section_id, subject, room) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(target.id, r.weekday, r.period, r.section, r.subject || null, r.room || null)),
  ])
  // Clashes: another teacher already has the same section, or the same room, in that slot.
  const { results: clashes } = await c.env.DB.prepare(
    `SELECT t.weekday, p.name AS period, u.full_name, s.name AS section_name, t.room, mine.section_id = t.section_id AS same_section
       FROM timetable mine JOIN timetable t ON t.weekday = mine.weekday AND t.period_id = mine.period_id AND t.teacher_id != mine.teacher_id
       JOIN users u ON u.id = t.teacher_id JOIN periods p ON p.id = t.period_id LEFT JOIN sections s ON s.id = t.section_id
      WHERE mine.teacher_id = ? AND ((mine.section_id IS NOT NULL AND mine.section_id = t.section_id) OR (mine.room IS NOT NULL AND mine.room = t.room))
      ORDER BY t.weekday, p.sort`,
  ).bind(target.id).all<any>()
  const url = `/timetable/edit?teacher=${target.id}`
  if (clashes.length) {
    const list = clashes.slice(0, 5).map((x) => `${WEEKDAYS[x.weekday - 1]!.short} ${x.period}: ${x.full_name} also has ${x.same_section ? x.section_name : `room ${x.room}`}`).join('; ')
    return back(c, url, 'err', `Saved ${rows.length} classes, but check these clashes — ${list}${clashes.length > 5 ? ` (+${clashes.length - 5} more)` : ''}.`)
  }
  return back(c, url, 'ok', `Saved ${rows.length} class${rows.length === 1 ? '' : 'es'} for ${target.full_name}.`)
})

// ---------- periods (bell schedule) ----------

app.get('/periods', requirePerm('periods.manage'), async (c) => {
  const user = c.get('user')
  const periods = await listPeriods(c.env)
  return page(c, 'Periods',
    <>
      <PageHead title="Periods" sub="The bell schedule used by every timetable. Times are optional (24-hour, e.g. 08:00)." />
      <Tabs user={user} active="periods" />
      <form method="post" action="/timetable/periods" class="card">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Order</th><th>Name</th><th>Starts</th><th>Ends</th><th>Remove</th></tr></thead>
            <tbody>
              {periods.map((p) => (
                <tr>
                  <td><input type="number" name={`sort_${p.id}`} value={String(p.sort)} min={0} max={99} style="width:5em" /></td>
                  <td><input name={`name_${p.id}`} value={p.name} required maxlength={40} /></td>
                  <td><input type="time" name={`start_${p.id}`} value={p.start_time ?? ''} /></td>
                  <td><input type="time" name={`end_${p.id}`} value={p.end_time ?? ''} /></td>
                  <td><label class="check"><input type="checkbox" name={`del_${p.id}`} value="1" /> remove</label></td>
                </tr>
              ))}
              <tr>
                <td><input type="number" name="sort_new" value={String((periods.at(-1)?.sort ?? 0) + 1)} min={0} max={99} style="width:5em" /></td>
                <td><input name="name_new" placeholder="Add a period, e.g. Break" maxlength={40} /></td>
                <td><input type="time" name="start_new" /></td>
                <td><input type="time" name="end_new" /></td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="hint">Removing a period also removes every class scheduled in it.</p>
        <button class="btn btn-primary" type="submit">Save periods</button>
      </form>
    </>,
  )
})

app.post('/periods', requirePerm('periods.manage'), async (c) => {
  const body = await c.req.parseBody()
  const periods = await listPeriods(c.env)
  const time = (v: unknown) => (typeof v === 'string' && TIME_RE.test(v) ? v : null)
  const sort = (v: unknown, d: number) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 99 ? n : d }
  const stmts: D1PreparedStatement[] = []
  for (const p of periods) {
    if (body[`del_${p.id}`] === '1') { stmts.push(c.env.DB.prepare('DELETE FROM timetable WHERE period_id = ?').bind(p.id), c.env.DB.prepare('DELETE FROM periods WHERE id = ?').bind(p.id)); continue }
    const name = str(body[`name_${p.id}`], 40) || p.name
    stmts.push(c.env.DB.prepare('UPDATE periods SET name = ?, start_time = ?, end_time = ?, sort = ? WHERE id = ?')
      .bind(name, time(body[`start_${p.id}`]), time(body[`end_${p.id}`]), sort(body[`sort_${p.id}`], p.sort), p.id))
  }
  const newName = str(body.name_new, 40)
  if (newName) stmts.push(c.env.DB.prepare('INSERT INTO periods (name, start_time, end_time, sort) VALUES (?, ?, ?, ?)')
    .bind(newName, time(body.start_new), time(body.end_new), sort(body.sort_new, periods.length + 1)))
  if (stmts.length) await c.env.DB.batch(stmts)
  return back(c, '/timetable/periods', 'ok', 'Periods saved.')
})

export default app
