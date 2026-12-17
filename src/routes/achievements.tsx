import { Hono } from 'hono'
import type { AppEnv, Env, User } from '../types'
import { page, PageHead, Empty } from '../views/layout'
import { AchievementList, StarsBoard } from '../views/stars'
import { getUserById, requirePerm } from '../lib/auth'
import { can, covers, scopeOf, scopeSql } from '../lib/permissions'
import { listSections } from '../lib/queries'
import { notifyUsers, usersWithPermission } from '../lib/notifications'
import { MILESTONES, MILESTONE_KEYS, milestoneLabel } from '../lib/milestones'
import { achievementSentence, latestAchievements, milestoneCounts, parseRange, type Achievement } from '../lib/achievements'
import { back, fmtDate, isISODate, str, todayISO } from '../lib/util'

// Achievements = EXTERNAL assessments (separate from Taqdeem, the internal assessment).
//   1. Someone with "Submit achievements" records that a student cleared a stage under a teacher.
//   2. The Principal (or "Approve achievements") approves or rejects it.
//   3. Only approved achievements count in the gold stars and appear in the lists.

const app = new Hono<AppEnv>()

const SELECT = `SELECT a.*, u.full_name AS teacher_name, s.name AS section_name, sb.full_name AS submitter
  FROM achievements a JOIN users u ON u.id = a.teacher_id LEFT JOIN sections s ON s.id = a.section_id LEFT JOIN users sb ON sb.id = a.submitted_by`

/** Teachers someone may submit achievements for. */
async function submitTeachers(env: Env, user: User) {
  const f = scopeSql(user, 'achievements.submit', 'u')
  if (!can(user, 'achievements.submit')) return []
  return (await env.DB.prepare(`SELECT u.id, u.full_name FROM users u WHERE u.status = 'active' AND u.role != 'coordinator'${f ? ` AND ${f.sql}` : ''} ORDER BY u.full_name COLLATE NOCASE`)
    .bind(...(f?.args ?? [])).all<{ id: number; full_name: string }>()).results
}

/** Achievements waiting for approval that `user` may decide. */
export async function pendingAchievements(env: Env, user: User): Promise<Achievement[]> {
  if (!can(user, 'achievements.approve')) return []
  const f = scopeSql(user, 'achievements.approve', 'u')
  return (await env.DB.prepare(`${SELECT} WHERE a.status = 'pending'${f ? ` AND ${f.sql}` : ''} ORDER BY a.created_at`).bind(...(f?.args ?? [])).all<Achievement>()).results
}

app.get('/', async (c) => {
  const user = c.get('user')
  const today = todayISO(c.env.TIMEZONE)
  const range = parseRange({ range: c.req.query('range'), from: c.req.query('from'), to: c.req.query('to') }, today)
  const m = c.req.query('milestone')
  const milestone = m && MILESTONE_KEYS.has(m) ? m : null
  const keep = `range=${range.key}${range.key === 'custom' ? `&from=${range.from ?? ''}&to=${range.to ?? ''}` : ''}`
  const [counts, rows, pending, teachers, sections, mine] = await Promise.all([
    milestoneCounts(c.env, range),
    latestAchievements(c.env, range, 200, milestone),
    pendingAchievements(c.env, user),
    submitTeachers(c.env, user),
    listSections(c.env),
    can(user, 'achievements.submit')
      ? c.env.DB.prepare(`${SELECT} WHERE a.submitted_by = ? AND a.status != 'approved' ORDER BY a.created_at DESC LIMIT 20`).bind(user.id).all<Achievement & { status: string; review_note: string | null }>()
      : Promise.resolve({ results: [] as (Achievement & { status: string; review_note: string | null })[] }),
  ])
  const approver = can(user, 'achievements.approve')
  return page(c, 'Achievements',
    <>
      <PageHead title="Achievements" sub="External assessments cleared by our students, under the guidance of their teachers." />
      {pending.length ? (
        <section class="card" id="approve">
          <h2>Waiting for approval <span class="badge">{pending.length}</span></h2>
          <ul class="ach-list">
            {pending.map((a) => (
              <li>
                <span class="ach-dot">★</span>
                <div class="grow">
                  <div>{achievementSentence(a)}</div>
                  <div class="muted small">{fmtDate(a.achieved_on)}{a.section_name ? ` · ${a.section_name}` : ''}{a.student_its ? ` · ITS ${a.student_its}` : ''} · submitted by {a.submitter ?? '—'}{a.notes ? ` · ${a.notes}` : ''}</div>
                </div>
                <span class="row-actions">
                  <form method="post" action={`/achievements/${a.id}/review`}><input type="hidden" name="decision" value="approved" /><button class="btn btn-sm btn-merit">Approve</button></form>
                  <form method="post" action={`/achievements/${a.id}/review`}><input type="hidden" name="decision" value="rejected" /><button class="btn btn-sm">Reject</button></form>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {teachers.length ? (
        <details class="card ach-submit" open={!pending.length && !mine.results.length}>
          <summary><h2 style="display:inline">Submit an achievement</h2></summary>
          <form method="post" action="/achievements" class="stack">
            <div class="form-grid">
              <label>Stage cleared
                <select name="milestone" required>
                  <option value="">Choose…</option>
                  {MILESTONES.map((x) => <option value={x.key}>{x.label}</option>)}
                </select>
              </label>
              <label>Date of the assessment<input type="date" name="achieved_on" required max={today} value={today} /></label>
              <label>Student name<input name="student_name" required maxlength={100} /></label>
              <label>Student ITS <span class="hint">optional</span><input name="student_its" inputmode="numeric" pattern="\d{8}" maxlength={8} /></label>
              <label>Under the guidance of (teacher)
                <select name="teacher_id" required>
                  <option value="">Choose…</option>
                  {teachers.map((t) => <option value={String(t.id)}>{t.full_name}</option>)}
                </select>
              </label>
              <label>Section <span class="hint">optional</span>
                <select name="section_id"><option value="">—</option>{sections.map((s) => <option value={String(s.id)}>{s.name}</option>)}</select>
              </label>
            </div>
            <label>Notes <span class="hint">optional</span><input name="notes" maxlength={200} placeholder="e.g. external examiner, marks" /></label>
            <div><button class="btn btn-primary" type="submit">{approver ? 'Add achievement' : 'Submit for approval'}</button></div>
          </form>
          {mine.results.length ? (
            <>
              <h3 class="small-h">My submissions</h3>
              <ul class="ach-list">
                {mine.results.map((a) => (
                  <li><div class="grow"><div>{achievementSentence(a)}</div><div class="muted small">{fmtDate(a.achieved_on)}{a.review_note ? ` · ${a.review_note}` : ''}</div></div>
                    <span class={`pill pill-${a.status}`}>{a.status === 'pending' ? 'awaiting approval' : a.status}</span></li>
                ))}
              </ul>
            </>
          ) : null}
        </details>
      ) : null}
      <StarsBoard counts={counts} range={range} base="/achievements" starHref={(k) => `/achievements?${keep}&milestone=${k}#list`} />
      <section class="card" id="list">
        <div class="card-head">
          <h2>{milestone ? milestoneLabel(milestone) : 'All achievements'} · {range.label}</h2>
          {milestone ? <a href={`/achievements?${keep}#list`}>Show all</a> : null}
        </div>
        <AchievementList rows={rows} deleteUrl={approver ? (a) => `/achievements/${a.id}/delete` : undefined} />
      </section>
    </>,
  )
})

app.post('/', requirePerm('achievements.submit'), async (c) => {
  const user = c.get('user')
  const body = await c.req.parseBody()
  const milestone = String(body.milestone ?? '')
  const name = str(body.student_name, 100).replace(/\s+/g, ' ')
  const its = str(body.student_its, 8)
  const date = str(body.achieved_on, 10)
  const teacher = await getUserById(c.env, Number(body.teacher_id))
  const today = todayISO(c.env.TIMEZONE)
  if (!MILESTONE_KEYS.has(milestone)) return back(c, '/achievements', 'err', 'Choose the stage cleared.')
  if (!name) return back(c, '/achievements', 'err', "Enter the student's name.")
  if (its && !/^\d{8}$/.test(its)) return back(c, '/achievements', 'err', 'Student ITS must be 8 digits (or leave it empty).')
  if (!isISODate(date) || date > today) return back(c, '/achievements', 'err', 'Enter the date of the assessment (not in the future).')
  if (!teacher || !covers(user, 'achievements.submit', teacher)) return back(c, '/achievements', 'err', 'Choose a teacher you may submit achievements for.')
  const sid = Number(body.section_id)
  const section = (await listSections(c.env)).some((s) => s.id === sid) ? sid : (teacher.section_ids.length === 1 ? teacher.section_ids[0]! : null)
  const approved = covers(user, 'achievements.approve', teacher)
  await c.env.DB.prepare(
    `INSERT INTO achievements (student_name, student_its, teacher_id, section_id, milestone, achieved_on, notes, status, submitted_by, reviewed_by, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${approved ? "datetime('now')" : 'NULL'})`,
  ).bind(name, its || null, teacher.id, section, milestone, date, str(body.notes, 200) || null, approved ? 'approved' : 'pending', user.id, approved ? user.id : null).run()
  const a = { milestone, student_name: name, teacher_name: teacher.full_name }
  c.executionCtx.waitUntil((async () => {
    if (approved) await notifyUsers(c.env, [teacher.id], { title: `Mabrook! ${achievementSentence(a)}`, url: '/achievements', kind: 'achievement' })
    else {
      const to = (await usersWithPermission(c.env, 'achievements.approve', teacher.section_ids)).filter((id) => id !== user.id)
      await notifyUsers(c.env, to, { title: `Achievement to approve: ${name}`, body: `${achievementSentence(a)} · submitted by ${user.full_name}`, url: '/achievements#approve', kind: 'achievement' })
    }
  })())
  return back(c, '/achievements', 'ok', approved ? `Added: ${achievementSentence(a)}.` : `Sent for approval: ${achievementSentence(a)}.`)
})

async function load(c: any) {
  const user = c.get('user') as User
  const a = await c.env.DB.prepare(`${SELECT} WHERE a.id = ?`).bind(Number(c.req.param('id'))).first() as (Achievement & { status: string }) | null
  if (!a) return null
  const teacher = await getUserById(c.env, a.teacher_id)
  if (!teacher || !covers(user, 'achievements.approve', teacher)) return null
  return a
}

app.post('/:id/review', requirePerm('achievements.approve'), async (c) => {
  const user = c.get('user')
  const a = await load(c)
  if (!a) return c.text('Forbidden', 403)
  if (a.status !== 'pending') return back(c, '/achievements', 'err', 'This achievement is no longer waiting for approval.')
  const body = await c.req.parseBody()
  const decision = body.decision === 'approved' ? 'approved' : 'rejected'
  await c.env.DB.prepare(`UPDATE achievements SET status = ?, reviewed_by = ?, reviewed_at = datetime('now'), review_note = ? WHERE id = ? AND status = 'pending'`)
    .bind(decision, user.id, str(body.note, 200) || null, a.id).run()
  c.executionCtx.waitUntil((async () => {
    if (decision === 'approved') await notifyUsers(c.env, [a.teacher_id], { title: `Mabrook! ${achievementSentence(a)}`, url: '/achievements', kind: 'achievement' })
    const sub = (a as any).submitted_by as number | null
    if (sub && sub !== a.teacher_id) await notifyUsers(c.env, [sub], { title: `Achievement ${decision}: ${a.student_name} · ${milestoneLabel(a.milestone)}`, url: '/achievements', kind: 'achievement' })
  })())
  return back(c, '/achievements#approve', 'ok', `${decision === 'approved' ? 'Approved' : 'Rejected'}: ${achievementSentence(a)}.`)
})

app.post('/:id/delete', requirePerm('achievements.approve'), async (c) => {
  const a = await load(c)
  if (!a) return c.text('Forbidden', 403)
  await c.env.DB.prepare('DELETE FROM achievements WHERE id = ?').bind(a.id).run()
  return back(c, '/achievements', 'ok', `Deleted: ${achievementSentence(a)}.`)
})

export default app

