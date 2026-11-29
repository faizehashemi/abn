import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { page, PageHead, Avatar, Empty } from '../views/layout'
import { SectionSelect } from '../views/components'
import { attendanceViewScope, canViewTeacher, getUserById, isTeacher } from '../lib/auth'
import { SECTION_NAMES_SQL, distanceMetres, getGeofence, inSections, listSections, parseSectionFilter } from '../lib/queries'
import { back, fmtDate, fmtDateTime, isISODate, todayISO } from '../lib/util'
import { FACE_SET_MAX, descriptorsFrom, faceBest, faceSet, getFaceSettings } from '../lib/face'
import type { Env, User } from '../types'

// Selfie self check-in, geofenced.
//   The page reads the phone's GPS and shows the distance to the school point (Settings → Check-in
//   location). Inside the radius (default 50 m) the front camera unlocks; the live selfie is saved
//   with the location and today's attendance becomes Present. The server re-checks the distance,
//   so the page cannot be bypassed. Photos are kept 90 days (daily clean-up in index.tsx).

const MAX_PHOTO = 300 * 1024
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

  return page(c, 'Self check-in',
    <>
      <PageHead title="Self check-in" sub={fmtDate(today)} />
      <section class="card narrow">
        <form method="post" action="/checkin" enctype="multipart/form-data" class="checkin" id="checkin-form"
          data-lat={String(fence.lat)} data-lng={String(fence.lng)} data-radius={String(fence.radius)} data-max-accuracy={String(MAX_ACCURACY_M)}
          data-enrolled={faceSet(user.face).length ? '1' : '0'}>
          <p class="geo-status" id="geo-status">📍 Finding your location… allow location access when asked.</p>
          {done ? (
            <div class="flash flash-ok">
              You checked in at {fmtDateTime(done.created_at, c.env.TIMEZONE)}{done.distance_m != null ? ` (${Math.round(done.distance_m)} m from school)` : ''}. You can retake it if needed.
              <div><img class="checkin-photo" src={`/checkin/photo/${user.id}/${today}`} alt="Your check-in selfie" /></div>
            </div>
          ) : null}
          <div class="camera" id="camera-box" hidden>
            <video id="cam" autoplay playsinline muted></video>
            <div class="face-oval"></div>
            <img id="preview" alt="" hidden />
          </div>
          <p class="hint" id="cam-msg">Self check-in works only within {fence.radius} m of the school.</p>
          <input type="file" name="photo" id="photo-file" accept="image/*" capture="user" hidden />
          <input type="hidden" name="lat" id="lat" />
          <input type="hidden" name="lng" id="lng" />
          <input type="hidden" name="accuracy" id="accuracy" />
          <div class="cam-actions">
            <button type="button" class="btn btn-merit" id="snap" hidden>{done ? 'Check in again' : 'Check in with face'}</button>
            <button type="button" class="btn" id="retake" hidden>Try again</button>
          </div>
        </form>
      </section>
      <p class="muted small center">{faceSet(user.face).length ? `Face registered${user.face_at ? ` on ${fmtDate(user.face_at.slice(0, 10))}` : ''}.` : 'Your face is not registered yet — your first check-in registers it.'} Your selfie is kept for 90 days.</p>
      <script type="module" src="/checkin.js"></script>
    </>,
  )
})

app.post('/', async (c) => {
  const user = c.get('user')
  if (!isTeacher(user)) return c.redirect('/attendance/checkins', 303)
  const today = todayISO(c.env.TIMEZONE)
  const body = await c.req.parseBody()

  const loc = await checkLocation(c.env, body)
  if ('error' in loc) return back(c, '/checkin', 'err', loc.error)
  const { lat, lng, accuracy, distance } = loc

  const photo = body.photo
  if (!(photo instanceof File) || photo.size === 0) return back(c, '/checkin', 'err', 'Please take a selfie first.')
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)) return back(c, '/checkin', 'err', 'The selfie must be an image.')
  if (photo.size > MAX_PHOTO) return back(c, '/checkin', 'err', 'The selfie is too large. Please retake it.')

  const face = await checkFace(c.env, user, body.descriptors, body.live === '1')
  if ('error' in face) return back(c, '/checkin', 'err', face.error)
  await recordCheckin(c.env, user.id, today, {
    photo: await photo.arrayBuffer(), lat, lng, accuracy, distance, faceDist: face.dist, via: face.via,
    source: /ABNApp\//.test(c.req.header('User-Agent') ?? '') ? 'app' : 'browser',
  })
  const how = face.via === 'enroll' ? ' Your face is now registered.' : ''
  return back(c, '/checkin', 'ok', `Checked in ${Math.round(distance)} m from school — marked Present for ${fmtDate(today)}.${how}`)
})

/** Face check for a signed-in teacher: registers the face the first time, otherwise it must match. */
async function checkFace(env: Env, user: User, raw: unknown, live: boolean): Promise<{ dist: number | null; via: string } | { error: string }> {
  const sent = descriptorsFrom(raw, 3)
  if (!sent.length) return { error: 'No face was read. Look straight at the camera in good light and try again.' }
  const stored = faceSet(user.face)
  if (!stored.length) {
    if (!live) return { error: 'To register your face, use the live camera (allow camera access), not a photo.' }
    await env.DB.prepare(`UPDATE users SET face = ?, face_at = datetime('now') WHERE id = ? AND face IS NULL`).bind(JSON.stringify(sent), user.id).run()
    return { dist: null, via: 'enroll' }
  }
  const { max } = await getFaceSettings(env)
  const dist = faceBest(stored, sent)
  if (dist > max) return { error: 'Your face did not match the registered face. More light, look straight at the camera and try again. If it keeps failing, ask the Principal to reset your face registration.' }
  // Learn gradually: keep a few more good live samples (beards, glasses, light) up to FACE_SET_MAX.
  if (live && stored.length < FACE_SET_MAX && dist > 0.25 && dist <= max - 0.08) {
    await env.DB.prepare('UPDATE users SET face = ? WHERE id = ?').bind(JSON.stringify([...stored, sent[0]!]), user.id).run()
  }
  return { dist: Math.round(dist * 1000) / 1000, via: live ? 'checkin' : 'checkin-photo' }
}

/** Saves today's check-in (replacing an earlier one) and marks the teacher Present. */
export async function recordCheckin(env: Env, userId: number, date: string, v: {
  photo: ArrayBuffer; lat: number; lng: number; accuracy: number | null; distance: number; faceDist: number | null; via: string; source: string
}) {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO checkins (user_id, date, photo, lat, lng, accuracy, distance_m, face_dist, via, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, date) DO UPDATE SET photo = excluded.photo, lat = excluded.lat, lng = excluded.lng, accuracy = excluded.accuracy,
         distance_m = excluded.distance_m, face_dist = excluded.face_dist, via = excluded.via, source = excluded.source, created_at = excluded.created_at`,
    ).bind(userId, date, v.photo, v.lat, v.lng, v.accuracy, Math.round(v.distance), v.faceDist, v.via, v.source),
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

export { MAX_PHOTO }

app.get('/photo/:id/:date', async (c) => {
  const viewer = c.get('user')
  const date = c.req.param('date')
  const target = await getUserById(c.env, Number(c.req.param('id')))
  if (!target || !isISODate(date)) return c.notFound()
  const scope = attendanceViewScope(viewer)
  const allowed = viewer.id === target.id || canViewTeacher(viewer, target) ||
    scope === 'all' || (Array.isArray(scope) && target.section_ids.some((id) => scope.includes(id)))
  if (!allowed) return c.notFound()
  const row = await c.env.DB.prepare('SELECT photo FROM checkins WHERE user_id = ? AND date = ?').bind(target.id, date).first<{ photo: number[] | ArrayBuffer | null }>()
  if (!row?.photo) return c.notFound()
  return new Response(new Uint8Array(row.photo as ArrayBuffer), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=600' } })
})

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
            ch.created_at AS checkin_at, ch.lat, ch.lng, ch.accuracy, ch.distance_m, ch.source, ch.face_dist, ch.via, (ch.photo IS NOT NULL) AS has_photo,
            (SELECT status FROM attendance a WHERE a.teacher_id = u.id AND a.date = ?) AS att
       FROM users u LEFT JOIN checkins ch ON ch.user_id = u.id AND ch.date = ?
      WHERE ${where.join(' AND ')}
      ORDER BY (ch.created_at IS NULL), ch.created_at, u.full_name COLLATE NOCASE`,
  ).bind(...args).all<any>()
  const checked = results.filter((r) => r.checkin_at).length

  return page(c, 'Check-ins',
    <>
      <PageHead title="Self check-ins" sub={`${fmtDate(date)} · ${checked} of ${results.length} teachers checked in within ${fence.radius} m of school`} />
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
            <thead><tr><th>Teacher</th><th>Check-in</th><th>Selfie</th><th>Face</th><th>Distance</th><th>Location</th></tr></thead>
            <tbody>
              {results.map((r) => (
                <tr>
                  <td><div class="who-cell"><Avatar id={r.id} name={r.full_name} photo={r.photo_key} size={30} /><span><a href={`/teachers/${r.id}`}>{r.full_name}</a><small class="muted"> {r.section_name ?? ''}</small></span></div></td>
                  <td>{r.checkin_at ? <>{fmtDateTime(r.checkin_at, tz).split(', ').pop()} <small class="muted">{r.source}</small></> : <span class="muted">{r.att === 'casual_leave' ? 'CL' : r.att === 'eval_absent' ? 'EA' : r.att === 'absent' ? 'A' : '—'}</span>}</td>
                  <td>{r.has_photo ? <a href={`/checkin/photo/${r.id}/${date}`} target="_blank"><img class="selfie-thumb" src={`/checkin/photo/${r.id}/${date}`} alt={`Selfie of ${r.full_name}`} loading="lazy" /></a> : r.checkin_at ? <span class="muted small">expired</span> : null}</td>
                  <td>{!r.checkin_at ? null : r.via === 'enroll' ? <span class="pill pill-pending">registered</span> : r.face_dist != null ? <span class={`pill ${r.via === 'checkin-photo' ? 'pill-pending' : 'pill-approved'}`} title={`face distance ${r.face_dist}${r.via === 'checkin-photo' ? ' · from a photo, no blink' : ''}`}>{r.via === 'face-login' ? 'face sign-in' : r.via === 'checkin-photo' ? 'photo match' : 'match'}</span> : <span class="muted">—</span>}</td>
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
