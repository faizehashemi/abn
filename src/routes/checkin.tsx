import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { page, PageHead, Avatar, Empty } from '../views/layout'
import { SectionSelect } from '../views/components'
import { attendanceViewScope, canViewTeacher, getUserById, isTeacher } from '../lib/auth'
import { SECTION_NAMES_SQL, distanceMetres, getGeofence, inSections, listSections, parseSectionFilter } from '../lib/queries'
import { back, fmtDate, fmtDateTime, isISODate, todayISO } from '../lib/util'
import type { Env } from '../types'

// Geofenced check-in: one button.
//   The page reads the phone's GPS and shows the distance to the school point (School settings →
//   Check-in location). Inside the radius (default 50 m) the "Check in" button unlocks; pressing it
//   records the time and location and today's attendance becomes Present. The server re-checks the
//   distance, so the page cannot be bypassed. The first check-in of the day counts.

/** GPS fixes less precise than this are refused: the distance would be meaningless. */
const MAX_ACCURACY_M = 150

const app = new Hono<AppEnv>()

// ---------- teacher: check in ----------

app.get('/', async (c) => {
  const user = c.get('user')
  if (!isTeacher(user)) return c.redirect('/attendance/checkins', 303)
  const today = todayISO(c.env.TIMEZONE)
  const fence = await getGeofence(c.env)
  const done = await c.env.DB.prepare('SELECT created_at, distance_m FROM checkins WHERE user_id = ? AND date = ?')
    .bind(user.id, today).first<{ created_at: string; distance_m: number | null }>()

  return page(c, 'Check in',
    <>
      <PageHead title="Check in" sub={fmtDate(today)} />
      <section class="card narrow">
        {done ? (
          <div class="checkin-done">
            <div class="checkin-tick">✓</div>
            <h2>Checked in</h2>
            <p>at <b>{fmtDateTime(done.created_at, c.env.TIMEZONE).split(', ').pop()}</b>{done.distance_m != null ? ` · ${Math.round(done.distance_m)} m from school` : ''}</p>
            <p class="muted small">You are marked Present for today.</p>
          </div>
        ) : (
          <form method="post" action="/checkin" class="checkin" id="checkin-form"
            data-lat={String(fence.lat)} data-lng={String(fence.lng)} data-radius={String(fence.radius)} data-max-accuracy={String(MAX_ACCURACY_M)}>
            <p class="geo-status" id="geo-status">📍 Finding your location… allow location access when asked.</p>
            <input type="hidden" name="lat" id="lat" />
            <input type="hidden" name="lng" id="lng" />
            <input type="hidden" name="accuracy" id="accuracy" />
            <button type="submit" class="btn btn-merit btn-block btn-checkin" id="send" disabled>Check in</button>
            <p class="hint center">The button works only within {fence.radius} m of the school.</p>
          </form>
        )}
      </section>
      {done ? null : <script src="/checkin.js" defer></script>}
    </>,
  )
})

app.post('/', async (c) => {
  const user = c.get('user')
  if (!isTeacher(user)) return c.redirect('/attendance/checkins', 303)
  const today = todayISO(c.env.TIMEZONE)
  const body = await c.req.parseBody()
  const already = await c.env.DB.prepare('SELECT 1 FROM checkins WHERE user_id = ? AND date = ?').bind(user.id, today).first()
  if (already) return back(c, '/checkin', 'ok', 'You have already checked in today.')

  const loc = await checkLocation(c.env, body)
  if ('error' in loc) return back(c, '/checkin', 'err', loc.error)
  await recordCheckin(c.env, user.id, today, {
    ...loc, source: /ABNApp\//.test(c.req.header('User-Agent') ?? '') ? 'app' : 'browser',
  })
  return back(c, '/checkin', 'ok', `Checked in ${Math.round(loc.distance)} m from school — marked Present for ${fmtDate(today)}.`)
})

/** Saves today's check-in (replacing an earlier one) and marks the teacher Present. */
export async function recordCheckin(env: Env, userId: number, date: string, v: {
  lat: number; lng: number; accuracy: number | null; distance: number; source: string
}) {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO checkins (user_id, date, lat, lng, accuracy, distance_m, via, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'button', ?, datetime('now'))`,
    ).bind(userId, date, v.lat, v.lng, v.accuracy, Math.round(v.distance), v.source),
    env.DB.prepare(
      `INSERT INTO attendance (teacher_id, date, status, marked_by, leave_id, note, updated_at) VALUES (?, ?, 'present', ?, NULL, 'self check-in', datetime('now'))
       ON CONFLICT(teacher_id, date) DO UPDATE SET status = 'present', marked_by = excluded.marked_by, leave_id = NULL, note = excluded.note, updated_at = excluded.updated_at`,
    ).bind(userId, date, userId),
  ])
}

/** Parses lat/lng/accuracy and checks the geofence. */
export async function checkLocation(env: Env, body: Record<string, unknown>): Promise<{ lat: number; lng: number; accuracy: number | null; distance: number } | { error: string }> {
  const num = (v: unknown, min: number, max: number) => {
    const n = Number(v)
    return typeof v === 'string' && v !== '' && Number.isFinite(n) && n >= min && n <= max ? n : null
  }
  const lat = num(body.lat, -90, 90), lng = num(body.lng, -180, 180), accuracy = num(body.accuracy, 0, 100000)
  if (lat == null || lng == null) return { error: 'Location is required for check-in. Please allow location access and try again.' }
  if (accuracy != null && accuracy > MAX_ACCURACY_M) return { error: `GPS signal too weak (±${Math.round(accuracy)} m). Step outside or near a window and try again.` }
  const fence = await getGeofence(env)
  const distance = distanceMetres(lat, lng, fence.lat, fence.lng)
  if (distance > fence.radius) return { error: `You are ${Math.round(distance)} m from school. Check-in works only within ${fence.radius} m.` }
  return { lat, lng, accuracy, distance }
}


// ---------- check-ins report (mounted under /attendance/checkins) ----------

export const checkinsReport = new Hono<AppEnv>()

checkinsReport.get('/', async (c) => {
  const user = c.get('user')
  const scope = attendanceViewScope(user)
  if (scope == null) return c.text('Forbidden', 403)
  const tz = c.env.TIMEZONE
  const date = isISODate(c.req.query('date')) ? c.req.query('date')! : todayISO(tz)
  const fence = await getGeofence(c.env)
  const all = await listSections(c.env)
  const sections = scope === 'all' ? all : all.filter((s) => scope.includes(s.id))
  const sectionParam = c.req.query('section') ?? ''
  const picked = parseSectionFilter(sectionParam, sections)
  const ids = scope === 'all' ? picked : (picked ? picked.filter((id) => scope.includes(id)) : scope)
  const where = [`u.status = 'active'`, `u.role != 'coordinator'`]
  const args: unknown[] = [date, date]
  if (ids) { const f = inSections(ids); where.push(f.sql); args.push(...f.args) }

  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.full_name, u.its, u.photo_key, ${SECTION_NAMES_SQL} AS section_name,
            ch.created_at AS checkin_at, ch.lat, ch.lng, ch.accuracy, ch.distance_m, ch.source,
            (SELECT status FROM attendance a WHERE a.teacher_id = u.id AND a.date = ?) AS att
       FROM users u LEFT JOIN checkins ch ON ch.user_id = u.id AND ch.date = ?
      WHERE ${where.join(' AND ')}
      ORDER BY (ch.created_at IS NULL), ch.created_at, u.full_name COLLATE NOCASE`,
  ).bind(...args).all<any>()
  const checked = results.filter((r) => r.checkin_at).length

  return page(c, 'Check-ins',
    <>
      <PageHead title="Check-ins" sub={`${fmtDate(date)} · ${checked} of ${results.length} teachers checked in within ${fence.radius} m of school`} />
      <div class="tabs">
        <a href="/attendance/mark">Mark / Edit</a>
        <a href="/attendance/report">Monthly Report</a>
        <a href="/attendance/checkins" class="active">Check-ins</a>
      </div>
      <form method="get" class="filters card">
        <input type="date" name="date" value={date} />
        {sections.length > 1 ? <SectionSelect sections={sections} value={sectionParam} /> : null}
        <button class="btn btn-sm">Show</button>
      </form>
      <div class="card table-wrap">
        {results.length === 0 ? <Empty>No teachers in scope.</Empty> : (
          <table class="table">
            <thead><tr><th>Teacher</th><th>Check-in</th><th>Distance</th><th>Location</th></tr></thead>
            <tbody>
              {results.map((r) => (
                <tr>
                  <td><div class="who-cell"><Avatar id={r.id} name={r.full_name} photo={r.photo_key} size={30} /><span><a href={`/teachers/${r.id}`}>{r.full_name}</a><small class="muted"> {r.section_name ?? ''}</small></span></div></td>
                  <td>{r.checkin_at ? <>{fmtDateTime(r.checkin_at, tz).split(', ').pop()} <small class="muted">{r.source}</small></> : <span class="muted">{r.att === 'casual_leave' ? 'CL' : r.att === 'eval_absent' ? 'EA' : r.att === 'absent' ? 'A' : '—'}</span>}</td>
                  <td>{r.distance_m != null ? `${Math.round(r.distance_m)} m` : <span class="muted">—</span>}</td>
                  <td>{r.lat != null ? <a href={`https://maps.google.com/?q=${r.lat},${r.lng}`} target="_blank" rel="noopener">Map</a> : <span class="muted">—</span>}{r.accuracy != null ? <small class="muted"> ±{Math.round(r.accuracy)} m</small> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>,
  )
})

export default app
