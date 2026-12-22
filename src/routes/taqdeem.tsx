import { Hono } from 'hono'
import type { AppEnv, Env, User } from '../types'
import { page, PageHead, Empty } from '../views/layout'
import { getUserById, isTeacher, requirePerm } from '../lib/auth'
import { can, covers, scopeOf, scopeSql } from '../lib/permissions'
import { listSections } from '../lib/queries'
import { notifyUsers, usersWithPermission } from '../lib/notifications'
import { GRADES, JUZ, JUZ_KEYS, SLOTS, SLOT_KEYS, SLOT_ORDER, TAQDEEM_GAP_DAYS, gradeLabel, latestTaqdeemDate, portionLabel, slotLabel } from '../lib/taqdeem'
import { addDays, back, fmtDate, fmtDateTime, isISODate, str, todayISO } from '../lib/util'

// Taqdeem: a student presents a memorised Juz (Juz 1 … 30) to the Principal.
//   1. The teacher notes the date the student memorised it and picks the Taqdeem day (within 20 days).
//   2. The Principal (taqdeem.conduct) then marks it Done (the Juz is cleared, with a grade), Replans it to another
//      date, or asks for a Reattempt with remarks and a new date. Each step is kept as history.

const app = new Hono<AppEnv>()

type Row = {
  id: number; student_name: string; student_its: string | null; teacher_id: number; teacher_name: string; section_name: string | null
  milestone: string; memorized_on: string; scheduled_on: string; status: string; attempts: number; remarks: string | null; passed_on: string | null; grade: string | null; slot: string | null
}
const SELECT = `SELECT t.*, u.full_name AS teacher_name, s.name AS section_name
  FROM taqdeem t JOIN users u ON u.id = t.teacher_id LEFT JOIN sections s ON s.id = t.section_id`

async function load(env: Env, id: number) {
  return env.DB.prepare(`${SELECT} WHERE t.id = ?`).bind(id).first<Row>()
}
function event(env: Env, id: number, action: string, onDate: string | null, remarks: string | null, by: number) {
  return env.DB.prepare('INSERT INTO taqdeem_events (taqdeem_id, action, on_date, remarks, by_user) VALUES (?, ?, ?, ?, ?)').bind(id, action, onDate, remarks, by)
}
/** May `user` act on this taqdeem as the Principal side? */
async function conducts(env: Env, user: User, t: Row) {
  if (!can(user, 'taqdeem.conduct')) return false
  const teacher = await getUserById(env, t.teacher_id)
  return !!teacher && covers(user, 'taqdeem.conduct', teacher)
}

function when(t: Row, today: string) {
  if (t.status === 'passed') return <span class="pill pill-approved">cleared {fmtDate(t.passed_on)}{t.grade ? ` · ${gradeLabel(t.grade)}` : ''}</span>
  if (t.status === 'cancelled') return <span class="pill pill-rejected">cancelled</span>
  const late = t.scheduled_on < today
  const at = t.slot ? ` · ${slotLabel(t.slot)}` : ''
  return <span class={`pill ${late ? 'pill-rejected' : t.scheduled_on === today ? 'pill-pending' : 'pill-new'}`}>{t.scheduled_on === today ? `today${at}` : late ? `overdue · ${fmtDate(t.scheduled_on)}${at}` : `${fmtDate(t.scheduled_on)}${at}`}</span>
}

function TaqdeemItem(props: { t: Row; today: string; actions: boolean; showTeacher?: boolean }) {
  const { t, today } = props
  return (
    <li class="tq-item">
      <div class="tq-main">
        <div class="tq-title"><a href={`/taqdeem/${t.id}`}><b>{t.student_name}</b></a>{t.student_its ? <span class="muted small"> · ITS {t.student_its}</span> : null} — <b>{portionLabel(t.milestone)}</b></div>
        <div class="muted small">
          Memorised {fmtDate(t.memorized_on)}{props.showTeacher ? ` · ${t.teacher_name}` : ''}{t.section_name ? ` · ${t.section_name}` : ''}
          {t.attempts ? ` · reattempt ${t.attempts}` : ''}
        </div>
        {t.remarks ? <div class="tq-remarks">Remarks: {t.remarks}</div> : null}
      </div>
      <div class="tq-when">{when(t, today)}</div>
      {props.actions && t.status === 'scheduled' ? (
        <div class="tq-actions">
          <form method="post" action={`/taqdeem/${t.id}/done`} class="tq-done">
            <input type="hidden" name="date" value={today} />
            <select name="grade" required aria-label="Grade">
              <option value="">Grade…</option>
              {GRADES.map((g) => <option value={g.key}>{g.label}</option>)}
            </select>
            <button class="btn btn-sm btn-merit" title="Taqdeem given and the Juz cleared, with this grade">✓ Taqdeem done</button>
          </form>
          <details class="tq-more">
            <summary class="btn btn-sm">Replan</summary>
            <form method="post" action={`/taqdeem/${t.id}/replan`} class="tq-form">
              <label>New date<input type="date" name="date" required min={today} value={addDays(today, 1)} /></label>
              <label>Timing<select name="slot" required>{SLOTS.map((s) => <option value={s.key} selected={s.key === (t.slot ?? 'morning')}>{s.label}</option>)}</select></label>
              <label>Remarks <span class="hint">optional</span><input name="remarks" maxlength={300} /></label>
              <button class="btn btn-sm btn-primary">Replan</button>
            </form>
          </details>
          <details class="tq-more">
            <summary class="btn btn-sm">Reattempt</summary>
            <form method="post" action={`/taqdeem/${t.id}/reattempt`} class="tq-form">
              <label>Remarks<textarea name="remarks" required maxlength={500} rows={2} placeholder="What needs more work"></textarea></label>
              <label>Next Taqdeem on<input type="date" name="date" required min={today} value={addDays(today, TAQDEEM_GAP_DAYS)} /></label>
              <label>Timing<select name="slot" required>{SLOTS.map((s) => <option value={s.key} selected={s.key === (t.slot ?? 'morning')}>{s.label}</option>)}</select></label>
              <button class="btn btn-sm btn-demerit">Ask for reattempt</button>
            </form>
          </details>
        </div>
      ) : null}
    </li>
  )
}

app.get('/', async (c) => {
  const user = c.get('user')
  const tz = c.env.TIMEZONE
  const today = todayISO(tz)
  const teacher = isTeacher(user)
  const conductor = scopeOf(user, 'taqdeem.conduct')
  const view = c.req.query('view') === 'all' ? 'all' : 'due'

  let board: Row[] = []
  if (conductor) {
    const f = scopeSql(user, 'taqdeem.conduct', 'u')
    const horizon = view === 'all' ? '' : ` AND t.scheduled_on <= '${addDays(today, 7)}'`
    board = (await c.env.DB.prepare(`${SELECT} WHERE t.status = 'scheduled'${horizon}${f ? ` AND ${f.sql}` : ''} ORDER BY t.scheduled_on, ${SLOT_ORDER}, u.full_name, t.student_name`)
      .bind(...(f?.args ?? [])).all<Row>()).results
  }
  const mine = teacher
    ? (await c.env.DB.prepare(`${SELECT} WHERE t.teacher_id = ? AND (t.status = 'scheduled' OR (t.status = 'passed' AND t.passed_on >= ?)) ORDER BY t.status DESC, t.scheduled_on`)
      .bind(user.id, addDays(today, -60)).all<Row>()).results
    : []
  const overdue = board.filter((t) => t.scheduled_on < today), todays = board.filter((t) => t.scheduled_on === today), later = board.filter((t) => t.scheduled_on > today)
  const Group = (p: { title: string; rows: Row[] }) => p.rows.length ? (
    <div class="tq-group"><h3>{p.title} <span class="badge">{p.rows.length}</span></h3><ul class="tq-list">{p.rows.map((t) => <TaqdeemItem t={t} today={today} actions showTeacher />)}</ul></div>
  ) : null

  return page(c, 'Taqdeem',
    <>
      <PageHead title="Taqdeem" sub={`When a student has memorised a Juz, note the date and choose the Taqdeem day — any day within ${TAQDEEM_GAP_DAYS} days.`} />

      {conductor ? (
        <section class="card">
          <div class="card-head">
            <h2>Taqdeem schedule</h2>
            <div class="tabs tabs-inline">
              <a href="/taqdeem" class={view === 'due' ? 'active' : ''}>Due &amp; next 7 days</a>
              <a href="/taqdeem?view=all" class={view === 'all' ? 'active' : ''}>All scheduled</a>
            </div>
          </div>
          {board.length === 0 ? <Empty>No Taqdeem scheduled{view === 'due' ? ' for the coming week' : ''}.</Empty> : (
            <>
              <Group title="Overdue" rows={overdue} />
              <Group title={`Today · ${fmtDate(today)}`} rows={todays} />
              <Group title="Upcoming" rows={later} />
            </>
          )}
        </section>
      ) : null}

      {teacher ? (
        <div class="grid-2">
          <section class="card">
            <h2>Note a student for Taqdeem</h2>
            <form method="post" action="/taqdeem" class="stack">
              <label>Juz memorised
                <select name="milestone" required>
                  <option value="">Choose…</option>
                  {JUZ.map((j) => <option value={j.key}>{j.label}</option>)}
                </select>
              </label>
              <div class="form-grid">
                <label>Student name<input name="student_name" required maxlength={100} /></label>
                <label>Student ITS <span class="hint">optional</span><input name="student_its" inputmode="numeric" pattern="\d{8}" maxlength={8} /></label>
                <label>Date memorised<input type="date" name="memorized_on" id="tq-memorized" required max={today} value={today} /></label>
                <label>Taqdeem date <span class="hint">any day within {TAQDEEM_GAP_DAYS} days</span>
                  <input type="date" name="scheduled_on" id="tq-date" required min={today} max={latestTaqdeemDate(today, today)} value={addDays(today, 1)} />
                </label>
                <label>Timing <span class="hint">when in the day</span>
                  <select name="slot" required>
                    <option value="">Choose…</option>
                    {SLOTS.map((s) => <option value={s.key}>{s.label}</option>)}
                  </select>
                </label>
              </div>
              <p class="hint" id="tq-hint">Choose any Taqdeem date from today up to {TAQDEEM_GAP_DAYS} days after the date memorised — a student who is ready need not wait.</p>
              <script dangerouslySetInnerHTML={{ __html: `(function(){var m=document.getElementById('tq-memorized'),d=document.getElementById('tq-date');if(!m||!d)return;var today='${today}';function add(s,n){var t=new Date(s+'T00:00:00Z');t.setUTCDate(t.getUTCDate()+n);return t.toISOString().slice(0,10)}function upd(){if(!m.value)return;var last=add(m.value,${TAQDEEM_GAP_DAYS});if(last<today)last=today;d.min=today;d.max=last;if(!d.value||d.value>last||d.value<today)d.value=last<add(today,1)?last:add(today,1)}m.addEventListener('change',upd);upd()})()` }} />
              <div><button class="btn btn-primary" type="submit">Schedule Taqdeem</button></div>
            </form>
          </section>
          <section class="card">
            <h2>My students</h2>
            {mine.length === 0 ? <Empty>No Taqdeem noted yet.</Empty> : <ul class="tq-list">{mine.map((t) => <TaqdeemItem t={t} today={today} actions={false} />)}</ul>}
          </section>
        </div>
      ) : !conductor ? <Empty>Taqdeem is noted by teachers and taken by the Principal.</Empty> : null}
    </>,
  )
})

app.post('/', async (c) => {
  const user = c.get('user')
  if (!isTeacher(user)) return back(c, '/taqdeem', 'err', 'Only teachers note students for Taqdeem.')
  const body = await c.req.parseBody()
  const milestone = String(body.milestone ?? '')
  const name = str(body.student_name, 100).replace(/\s+/g, ' ')
  const its = str(body.student_its, 8)
  const memorized = str(body.memorized_on, 10)
  const slot = String(body.slot ?? '')
  const today = todayISO(c.env.TIMEZONE)
  if (!JUZ_KEYS.has(milestone)) return back(c, '/taqdeem', 'err', 'Choose the Juz memorised (Juz 1 to 30).')
  if (!SLOT_KEYS.has(slot)) return back(c, '/taqdeem', 'err', 'Choose the timing: Morning or Period 1 to 4.')
  if (!name) return back(c, '/taqdeem', 'err', "Enter the student's name.")
  if (its && !/^\d{8}$/.test(its)) return back(c, '/taqdeem', 'err', 'Student ITS must be 8 digits (or leave it empty).')
  if (!isISODate(memorized) || memorized > today) return back(c, '/taqdeem', 'err', 'Enter the date memorised (not in the future).')
  const dup = await c.env.DB.prepare(
    `SELECT status FROM taqdeem WHERE milestone = ? AND status IN ('scheduled', 'passed') AND (${its ? 'student_its = ?' : 'student_its IS NULL AND lower(student_name) = lower(?) AND teacher_id = ?'})`,
  ).bind(milestone, ...(its ? [its] : [name, user.id])).first<{ status: string }>()
  if (dup) return back(c, '/taqdeem', 'err', `${name} already ${dup.status === 'passed' ? 'cleared' : 'has a Taqdeem scheduled for'} ${portionLabel(milestone)}.`)
  // The teacher picks the Taqdeem day: any date from today up to 20 days after the date memorised.
  const last = latestTaqdeemDate(memorized, today)
  const picked = str(body.scheduled_on, 10)
  if (picked && (!isISODate(picked) || picked < today || picked > last)) return back(c, '/taqdeem', 'err', `Choose a Taqdeem date between ${fmtDate(today)} and ${fmtDate(last)} (within ${TAQDEEM_GAP_DAYS} days of the date memorised).`)
  const on = picked || last
  const row = await c.env.DB.prepare(
    `INSERT INTO taqdeem (student_name, student_its, teacher_id, section_id, milestone, memorized_on, scheduled_on, slot, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(name, its || null, user.id, user.section_ids.length === 1 ? user.section_ids[0] : null, milestone, memorized, on, slot, user.id).first<{ id: number }>()
  await event(c.env, row!.id, 'noted', on, null, user.id).run()
  c.executionCtx.waitUntil((async () => {
    const to = (await usersWithPermission(c.env, 'taqdeem.conduct', user.section_ids)).filter((id) => id !== user.id)
    await notifyUsers(c.env, to, { title: `Taqdeem on ${fmtDate(on)} · ${slotLabel(slot)}: ${name}`, body: `${portionLabel(milestone)} · ${user.full_name}`, url: '/taqdeem', kind: 'taqdeem' })
  })())
  return back(c, '/taqdeem', 'ok', `Taqdeem scheduled for ${name} (${portionLabel(milestone)}) on ${fmtDate(on)} · ${slotLabel(slot)}.`)
})

// ---------- one taqdeem: details and history ----------

app.get('/:id', async (c) => {
  const user = c.get('user')
  const t = await load(c.env, Number(c.req.param('id')))
  if (!t) return c.notFound()
  const conductor = await conducts(c.env, user, t)
  if (t.teacher_id !== user.id && !conductor) return c.text('Forbidden', 403)
  const today = todayISO(c.env.TIMEZONE)
  const { results: events } = await c.env.DB.prepare(
    `SELECT e.*, u.full_name AS by_name FROM taqdeem_events e LEFT JOIN users u ON u.id = e.by_user WHERE e.taqdeem_id = ? ORDER BY e.created_at, e.id`,
  ).bind(t.id).all<any>()
  const label: Record<string, string> = { noted: 'Noted — Taqdeem scheduled for', replanned: 'Replanned to', reattempt: 'Reattempt asked — next Taqdeem on', passed: 'Taqdeem done — cleared on', cancelled: 'Cancelled' }
  return page(c, 'Taqdeem',
    <>
      <PageHead title={`${t.student_name} · ${portionLabel(t.milestone)}`} sub={`Teacher: ${t.teacher_name}${t.section_name ? ` · ${t.section_name}` : ''} · memorised ${fmtDate(t.memorized_on)}`} />
      <section class="card">
        <ul class="tq-list"><TaqdeemItem t={t} today={today} actions={conductor} /></ul>
      </section>
      <section class="card">
        <h2>History</h2>
        <ol class="tq-history">
          {events.map((e) => (
            <li><b>{label[e.action] ?? e.action}</b>{e.on_date ? ` ${fmtDate(e.on_date)}` : ''}
              {e.remarks ? <div class="tq-remarks">{e.remarks}</div> : null}
              <div class="muted small">{fmtDateTime(e.created_at, c.env.TIMEZONE)}{e.by_name ? ` · ${e.by_name}` : ''}</div></li>
          ))}
        </ol>
        {t.status === 'scheduled' && (conductor || (t.teacher_id === user.id && !t.attempts)) ? (
          <form method="post" action={`/taqdeem/${t.id}/cancel`} data-confirm="Cancel this Taqdeem?"><button class="btn btn-sm linklike">Cancel this Taqdeem (noted by mistake)</button></form>
        ) : null}
      </section>
      <p><a href="/taqdeem">← Taqdeem</a></p>
    </>,
  )
})

// ---------- Principal side ----------

async function guard(c: any): Promise<{ t: Row; user: User } | Response> {
  const user = c.get('user') as User
  const t = await load(c.env, Number(c.req.param('id')))
  if (!t) return c.notFound()
  if (!(await conducts(c.env, user, t))) return c.text('Forbidden', 403)
  if (t.status !== 'scheduled') return back(c, `/taqdeem/${t.id}`, 'err', 'This Taqdeem is no longer scheduled.')
  return { t, user }
}
const backTo = (c: any, id: number) => (c.req.header('Referer') ?? '').includes(`/taqdeem/${id}`) ? `/taqdeem/${id}` : '/taqdeem'

app.post('/:id/done', requirePerm('taqdeem.conduct'), async (c) => {
  const g = await guard(c); if (g instanceof Response) return g
  const { t, user } = g
  const body = await c.req.parseBody()
  const today = todayISO(c.env.TIMEZONE)
  const date = isISODate(body.date) && String(body.date) <= today ? String(body.date) : today
  const remarks = str(body.remarks, 300) || null
  const grade = GRADES.find((g) => g.key === body.grade)
  if (!grade) return back(c, backTo(c, t.id), 'err', `Choose the grade (${GRADES.map((g) => g.label).join(', ')}) to mark the Taqdeem done.`)
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE taqdeem SET status = 'passed', passed_on = ?, grade = ?, remarks = COALESCE(?, remarks), decided_by = ?, updated_at = datetime('now') WHERE id = ? AND status = 'scheduled'`).bind(date, grade.key, remarks, user.id, t.id),
    event(c.env, t.id, 'passed', date, [`Grade: ${grade.label}`, remarks].filter(Boolean).join(' · '), user.id),
  ])
  c.executionCtx.waitUntil(notifyUsers(c.env, [t.teacher_id], { title: `Mabrook! ${t.student_name} cleared ${portionLabel(t.milestone)} · ${grade.label}`, body: `Taqdeem done on ${fmtDate(date)}`, url: `/taqdeem/${t.id}`, kind: 'taqdeem' }))
  return back(c, backTo(c, t.id), 'ok', `Taqdeem done: ${t.student_name} cleared ${portionLabel(t.milestone)} — ${grade.label}.`)
})

app.post('/:id/replan', requirePerm('taqdeem.conduct'), async (c) => {
  const g = await guard(c); if (g instanceof Response) return g
  const { t, user } = g
  const body = await c.req.parseBody()
  const date = String(body.date ?? '')
  const remarks = str(body.remarks, 300) || null
  if (!isISODate(date) || date < todayISO(c.env.TIMEZONE)) return back(c, backTo(c, t.id), 'err', 'Choose a new date (today or later).')
  const slot = SLOT_KEYS.has(String(body.slot)) ? String(body.slot) : t.slot
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE taqdeem SET scheduled_on = ?, slot = ?, remarks = COALESCE(?, remarks), updated_at = datetime('now') WHERE id = ?`).bind(date, slot, remarks, t.id),
    event(c.env, t.id, 'replanned', date, [slot ? slotLabel(slot) : null, remarks].filter(Boolean).join(' · ') || null, user.id),
  ])
  c.executionCtx.waitUntil(notifyUsers(c.env, [t.teacher_id], { title: `Taqdeem moved to ${fmtDate(date)}${slot ? ` · ${slotLabel(slot)}` : ''}: ${t.student_name}`, body: `${portionLabel(t.milestone)}${remarks ? ` · ${remarks}` : ''}`, url: `/taqdeem/${t.id}`, kind: 'taqdeem' }))
  return back(c, backTo(c, t.id), 'ok', `Taqdeem for ${t.student_name} replanned to ${fmtDate(date)}.`)
})

app.post('/:id/reattempt', requirePerm('taqdeem.conduct'), async (c) => {
  const g = await guard(c); if (g instanceof Response) return g
  const { t, user } = g
  const body = await c.req.parseBody()
  const date = String(body.date ?? '')
  const remarks = str(body.remarks, 500)
  if (!remarks) return back(c, backTo(c, t.id), 'err', 'Write remarks for the reattempt.')
  if (!isISODate(date) || date < todayISO(c.env.TIMEZONE)) return back(c, backTo(c, t.id), 'err', 'Choose the date of the next Taqdeem (today or later).')
  const slot = SLOT_KEYS.has(String(body.slot)) ? String(body.slot) : t.slot
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE taqdeem SET scheduled_on = ?, slot = ?, attempts = attempts + 1, remarks = ?, updated_at = datetime('now') WHERE id = ?`).bind(date, slot, remarks, t.id),
    await event(c.env, t.id, 'reattempt', date, remarks, user.id),
  ])
  c.executionCtx.waitUntil(notifyUsers(c.env, [t.teacher_id], { title: `Reattempt on ${fmtDate(date)}: ${t.student_name} · ${portionLabel(t.milestone)}`, body: `Remarks: ${remarks}`, url: `/taqdeem/${t.id}`, kind: 'taqdeem' }))
  return back(c, backTo(c, t.id), 'ok', `Reattempt for ${t.student_name} on ${fmtDate(date)}; the teacher has been told.`)
})

app.post('/:id/cancel', async (c) => {
  const user = c.get('user')
  const t = await load(c.env, Number(c.req.param('id')))
  if (!t || t.status !== 'scheduled') return back(c, '/taqdeem', 'err', 'Only a scheduled Taqdeem can be cancelled.')
  const ok = (await conducts(c.env, user, t)) || (t.teacher_id === user.id && !t.attempts)
  if (!ok) return c.text('Forbidden', 403)
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE taqdeem SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?`).bind(t.id),
    await event(c.env, t.id, 'cancelled', null, null, user.id),
  ])
  return back(c, '/taqdeem', 'ok', `Taqdeem for ${t.student_name} cancelled.`)
})

export default app

/** Cron (08:30 IST): remind the Principal side and the teachers about today's Taqdeem. */
export async function taqdeemMorning(env: Env) {
  const today = todayISO(env.TIMEZONE)
  const { results } = await env.DB.prepare(`${SELECT} WHERE t.status = 'scheduled' AND t.scheduled_on = ?`).bind(today).all<Row>()
  if (!results.length) return
  const byTeacher = new Map<number, Row[]>()
  for (const t of results) byTeacher.set(t.teacher_id, [...(byTeacher.get(t.teacher_id) ?? []), t])
  for (const [tid, rows] of byTeacher) {
    await notifyUsers(env, [tid], { title: `Taqdeem today: ${rows.map((r) => r.student_name).join(', ')}`, body: rows.map((r) => `${r.student_name} · ${portionLabel(r.milestone)}`).join('\n'), url: '/taqdeem', kind: 'taqdeem' })
  }
  const conductors = new Map<number, number>()
  for (const t of results) {
    const teacher = await getUserById(env, t.teacher_id)
    for (const id of await usersWithPermission(env, 'taqdeem.conduct', teacher?.section_ids ?? [])) conductors.set(id, (conductors.get(id) ?? 0) + 1)
  }
  for (const [id, n] of conductors) {
    await notifyUsers(env, [id], { title: `${n} Taqdeem today`, body: 'Open Taqdeem to mark them done, replan or ask for a reattempt.', url: '/taqdeem', kind: 'taqdeem' })
  }
}
