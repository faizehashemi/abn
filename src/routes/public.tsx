import { Hono } from 'hono'
import type { AppEnv, Section, User } from '../types'
import { barePage } from '../views/layout'
import { createSession, currentUser, destroySession } from '../lib/auth'
import { defaultPassword, hashPassword, verifyPassword } from '../lib/crypto'
import { ITS_RE, str, flash } from '../lib/util'
import { listSections, setUserSections, getGeofence } from '../lib/queries'
import { clearFailures, descriptorsFrom, getFaceSettings, identify, noteFailure, tooManyTries } from '../lib/face'
import { checkLocation, recordCheckin, MAX_PHOTO } from './checkin'
import { todayISO } from '../lib/util'
import { idList, one } from '../lib/profile'
import { SectionChecks } from '../views/components'

const app = new Hono<AppEnv>()

function AuthCard(props: { children: any; wide?: boolean }) {
  return (
    <div class={`auth-wrap${props.wide ? ' wide' : ''}`}>
      <div class="auth-card">
        <div class="auth-crest">
          <img src="/logo.jpg" alt="Ammar Baughe Nounehaal crest" />
          <h1>ABN Teacher Portal</h1>
          <p class="muted">Ammar Baughe Nounehaal Higher Secondary School, Indore</p>
          <p class="motto" lang="ar" dir="rtl">العلم تاج للفتى</p>
        </div>
        {props.children}
      </div>
    </div>
  )
}

app.get('/', async (c) => {
  const user = await currentUser(c)
  return c.redirect(user ? '/dashboard' : '/login', 303)
})

// ---------- Android app download ----------

// The app is only a full-screen wrapper around this portal; the APK lives in public/abn/app/.
app.get('/app', (c) => barePage(c, 'Get the app',
  <AuthCard>
    <h2 class="auth-title">ABN Portal for Android</h2>
    <p class="center muted">The same portal, opening full-screen like an app — for face check-in at school and signing in with your face.</p>
    <a class="btn btn-primary btn-block" href="/app/abn-portal.apk" download>Download for Android</a>
    <ol class="steps-list" style="margin-top:16px">
      <li>Tap <b>Download for Android</b> and open the downloaded file.</li>
      <li>If asked, allow your browser to <b>install unknown apps</b>, then tap <b>Install</b>.</li>
      <li>Open <b>ABN Portal</b> and log in with your ITS number.</li>
      <li>When you use <b>Self check-in</b>, allow <b>Camera</b> and <b>Location</b>.</li>
    </ol>
    <div class="auth-alt">On iPhone or a computer? Just use <a href="/login">the website</a>.</div>
  </AuthCard>))

// ---------- login ----------

function LoginForm(props: { its?: string; error?: string; info?: string; faceLogin?: boolean }) {
  return (
    <AuthCard>
      {props.error ? <div class="flash flash-err">{props.error}</div> : null}
      {props.info ? <div class="flash flash-info">{props.info}</div> : null}
      <form method="post" action="/login" class="stack">
        <label>
          ITS Number
          <input name="its" inputmode="numeric" pattern="\d{8}" maxlength={8} required autofocus value={props.its ?? ''} placeholder="8-digit ITS" autocomplete="username" />
        </label>
        <label>
          Password
          <input name="password" type="password" required autocomplete="current-password" />
        </label>
        <p class="hint">First login? Your password is your <b>first name</b> in lowercase — for <i>M Huzaifa Master</i> it is <code>huzaifa</code>.</p>
        <button class="btn btn-primary btn-block" type="submit">Log in</button>
      </form>
      {props.faceLogin ? (
        <a href="/login/face" class="btn btn-block btn-face">🙂 Sign in with your face</a>
      ) : null}
      <div class="auth-alt">
        New teacher? <a href="/join" class="btn btn-gold">Join as Teacher</a>
      </div>
    </AuthCard>
  )
}

app.get('/login', async (c) => {
  if (await currentUser(c)) return c.redirect('/dashboard', 303)
  return barePage(c, 'Log in', <LoginForm faceLogin={(await getFaceSettings(c.env)).login} />)
})

// ---------- sign in with your face (PMS HR style) ----------
// The phone reads the face (with a blink) and sends face numbers, plus the location and a selfie
// when it has them. The server finds the one registered face that clearly matches and signs that
// person in; at school (inside the geofence) a teacher is also checked in and marked Present.

app.get('/login/face', async (c) => {
  if (await currentUser(c)) return c.redirect('/dashboard', 303)
  const s = await getFaceSettings(c.env)
  if (!s.login) return c.redirect('/login', 303)
  const fence = await getGeofence(c.env)
  return barePage(c, 'Sign in with your face',
    <AuthCard>
      <h2 class="auth-title">Sign in with your face</h2>
      <form method="post" action="/login/face" id="face-login" class="checkin"
        data-lat={String(fence.lat)} data-lng={String(fence.lng)} data-radius={String(fence.radius)}>
        <div class="camera" id="camera-box"><video id="cam" autoplay playsinline muted></video><div class="face-oval"></div></div>
        <p class="geo-status" id="face-msg">Allow the camera when asked, look straight at it and blink once.</p>
        <p class="hint" id="geo-msg">At school? Allow location too and you are checked in at the same time.</p>
        <input type="hidden" name="lat" id="lat" />
        <input type="hidden" name="lng" id="lng" />
        <input type="hidden" name="accuracy" id="accuracy" />
        <div class="cam-actions"><button type="button" class="btn btn-primary" id="retry" hidden>Try again</button></div>
        <a href="/dashboard" id="next" hidden>Continue</a>
      </form>
      <p class="hint center">Your face is registered at your first self check-in at school. Not registered yet? <a href="/login">Log in with your password</a>.</p>
      <div class="auth-alt"><a href="/login">Use ITS number and password instead</a></div>
      <script type="module" src="/face-login.js"></script>
    </AuthCard>)
})

app.post('/login/face', async (c) => {
  const json = (status: 200 | 400 | 401 | 403 | 429, body: Record<string, unknown>) => c.json(body, status)
  const s = await getFaceSettings(c.env)
  if (!s.login) return json(403, { ok: false, error: 'Face sign-in is turned off. Use your password.' })
  const ip = c.req.header('CF-Connecting-IP') ?? 'local'
  const key = `face|${ip}`
  if (await tooManyTries(c.env, key)) return json(429, { ok: false, error: 'Too many tries. Wait 10 minutes or log in with your password.' })
  const body = await c.req.parseBody()
  const sent = descriptorsFrom(body.descriptors, 3)
  if (!sent.length) return json(400, { ok: false, error: 'No face was read. Try again.' })
  const who = await identify(c.env, sent, s.max)
  if ('error' in who) { await noteFailure(c.env, key); return json(401, { ok: false, error: who.error }) }
  const user = await c.env.DB.prepare('SELECT id, role, status, full_name FROM users WHERE id = ?').bind(who.id).first<{ id: number; role: string; status: string; full_name: string }>()
  if (!user || user.status !== 'active') return json(403, { ok: false, error: 'This account is not active. Contact the Principal.' })
  await clearFailures(c.env, key)
  await createSession(c, user.id)

  // At school: also check in.
  let checkedIn = false, note = ''
  if (user.role !== 'coordinator' && body.lat) {
    const loc = await checkLocation(c.env, body)
    const photo = body.photo
    if ('error' in loc) note = loc.error
    else if (photo instanceof File && photo.size > 0 && photo.size <= MAX_PHOTO && photo.type === 'image/jpeg') {
      await recordCheckin(c.env, user.id, todayISO(c.env.TIMEZONE), {
        photo: await photo.arrayBuffer(), ...loc, faceDist: Math.round(who.dist * 1000) / 1000, via: 'face-login',
        source: /ABNApp\//.test(c.req.header('User-Agent') ?? '') ? 'app' : 'browser',
      })
      checkedIn = true
    }
  }
  flash(c, 'ok', checkedIn ? `Salaam ${user.full_name} — signed in and checked in (Present today).` : `Salaam ${user.full_name} — signed in with your face.${note ? ` Not checked in: ${note}` : ''}`)
  return json(200, { ok: true, name: user.full_name, checkedIn })
})

app.post('/login', async (c) => {
  const body = await c.req.parseBody()
  const its = str(body.its, 20)
  const password = typeof body.password === 'string' ? body.password : ''
  const user = await c.env.DB.prepare('SELECT * FROM users WHERE its = ?').bind(its).first<User>()

  let ok = false
  if (user) {
    ok = await verifyPassword(password, user.password_hash)
    // Default passwords are case-insensitive so "Huzaifa" works as well as "huzaifa".
    if (!ok && user.using_default_password && password !== password.toLowerCase()) {
      ok = await verifyPassword(password.toLowerCase(), user.password_hash)
    }
  }
  if (!user || !ok) {
    return barePage(c, 'Log in', <LoginForm its={its} error="Incorrect ITS number or password." />, 401)
  }
  if (user.status === 'pending') {
    return barePage(c, 'Pending approval', <LoginForm its={its} info="Your joining request is Pending Approval by the Principal. Please try again once it has been approved." />, 403)
  }
  if (user.status === 'rejected') {
    return barePage(c, 'Log in', <LoginForm its={its} error="Your joining request was not approved. Please contact the Principal." />, 403)
  }
  if (user.status === 'disabled') {
    return barePage(c, 'Log in', <LoginForm its={its} error="This account has been disabled. Please contact the Principal." />, 403)
  }
  await createSession(c, user.id)
  return c.redirect('/dashboard', 303)
})

app.post('/logout', async (c) => {
  await destroySession(c)
  flash(c, 'ok', 'You have been logged out.')
  return c.redirect('/login', 303)
})

// ---------- join (registration request) ----------

function JoinForm(props: { sections: Section[]; values?: { its?: string; full_name?: string; section_ids?: number[] }; error?: string }) {
  const v = props.values ?? {}
  return (
    <AuthCard>
      <h2 class="auth-title">Join as Teacher</h2>
      {props.error ? <div class="flash flash-err">{props.error}</div> : null}
      <form method="post" action="/join" class="stack">
        <label>
          ITS Number
          <input name="its" inputmode="numeric" pattern="\d{8}" maxlength={8} required value={v.its ?? ''} placeholder="8-digit ITS" />
        </label>
        <label>
          Full Name
          <input name="full_name" required minlength={3} maxlength={100} value={v.full_name ?? ''} placeholder="e.g. M Huzaifa Master" />
        </label>
        {props.sections.length ? (
          <fieldset class="fieldset">
            <legend>Section(s) / Department <span class="hint">optional · tick all that apply</span></legend>
            <SectionChecks sections={props.sections} selected={v.section_ids ?? []} />
          </fieldset>
        ) : null}
        <p class="hint">
          Your login ID will be your ITS number and your initial password will be your <b>first name in lowercase</b> (M / Mulla / Shk prefixes are skipped — <i>M Taha Kamlapur</i> → <code>taha</code>).
          You can change it later from Settings.
        </p>
        <button class="btn btn-primary btn-block" type="submit">Submit joining request</button>
      </form>
      <div class="auth-alt">Already approved? <a href="/login">Log in</a></div>
    </AuthCard>
  )
}

app.get('/join', async (c) => {
  if (await currentUser(c)) return c.redirect('/dashboard', 303)
  return barePage(c, 'Join as Teacher', <JoinForm sections={await listSections(c.env)} />)
})

app.post('/join', async (c) => {
  const body = await c.req.parseBody({ all: true })
  const its = str(one(body, 'its'), 20)
  const fullName = str(one(body, 'full_name'), 100).replace(/\s+/g, ' ')
  const sections = await listSections(c.env)
  const sectionIds = idList(body, 'section_ids')
  const values = { its, full_name: fullName, section_ids: sectionIds }

  const fail = (error: string) => barePage(c, 'Join as Teacher', <JoinForm sections={sections} values={values} error={error} />, 400)
  if (!ITS_RE.test(its)) return fail('ITS number must be exactly 8 digits.')
  if (fullName.length < 3) return fail('Please enter your full name.')
  if (sectionIds.some((id) => !sections.some((s) => s.id === id))) return fail('Please choose valid sections.')

  const existing = await c.env.DB.prepare('SELECT id, status FROM users WHERE its = ?').bind(its).first<{ id: number; status: string }>()
  const hash = await hashPassword(defaultPassword(fullName, its))
  if (existing) {
    if (existing.status !== 'rejected') {
      return fail(existing.status === 'pending'
        ? 'A joining request for this ITS number is already pending approval.'
        : 'This ITS number is already registered. Please log in.')
    }
    // A previously rejected person may request again.
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE users SET status = 'pending', full_name = ?, password_hash = ?, using_default_password = 1, created_at = datetime('now') WHERE id = ?`,
      ).bind(fullName, hash, existing.id),
      ...setUserSections(c.env, existing.id, sectionIds),
    ])
  } else {
    const res = await c.env.DB.prepare(
      `INSERT INTO users (its, full_name, password_hash, role, status) VALUES (?, ?, ?, 'teacher', 'pending')`,
    ).bind(its, fullName, hash).run()
    await c.env.DB.batch(setUserSections(c.env, Number(res.meta.last_row_id), sectionIds))
  }

  return barePage(
    c,
    'Request submitted',
    <AuthCard>
      <div class="status-block">
        <span class="pill pill-pending">Pending Approval</span>
        <h2>Request submitted</h2>
        <p>
          Thank you, <b>{fullName}</b>. Your joining request has been sent to the Principal.
        </p>
        <p>Once approved, log in with:</p>
        <table class="kv">
          <tr><th>ITS Number</th><td>{its}</td></tr>
          <tr><th>Password</th><td><code>{defaultPassword(fullName, its)}</code></td></tr>
        </table>
        <a href="/login" class="btn btn-primary btn-block">Go to login</a>
      </div>
    </AuthCard>,
  )
})

export default app
