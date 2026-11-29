#!/usr/bin/env node
// End-to-end smoke test against a running local dev server (npm run dev).
// Expects a fresh local DB with the coordinator 12345678 / "main" and demo data.
//   node scripts/e2e.mjs [appUrl]
const APP = new URL(process.argv[2] ?? 'http://127.0.0.1:8787/abn')
const BASE = APP.origin
const P = APP.pathname.replace(/\/$/, '') // "/abn"
const strip = (l) => (l && P && l.startsWith(P + '/') ? l.slice(P.length) : l)
let failures = 0
const ok = (cond, msg) => { console.log(`${cond ? '✔' : '✘'} ${msg}`); if (!cond) failures++ }

function client() {
  const jar = new Map()
  async function req(method, path, form) {
    const headers = { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), Origin: BASE }
    let body
    if (form instanceof FormData) body = form
    else if (form) { body = new URLSearchParams(form); headers['Content-Type'] = 'application/x-www-form-urlencoded' }
    const res = await fetch(BASE + P + path, { method, headers, body, redirect: 'manual' })
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';')
      const [k, v] = pair.split('=')
      if (attrs.some((a) => /max-age=0/i.test(a)) || v === '') jar.delete(k); else jar.set(k, v)
    }
    const text = await res.text()
    return { status: res.status, location: strip(res.headers.get('location')), text }
  }
  const c = {
    get: (p) => req('GET', p),
    post: (p, f) => req('POST', p, f),
    async follow(p, f) {
      let r = f ? await c.post(p, f) : await c.get(p)
      for (let i = 0; i < 5 && r.location; i++) r = await c.get(r.location)
      return r
    },
  }
  return c
}

const its = String(Math.floor(20000000 + Math.random() * 9999999))

// Tahfeez section ids (Marhala 1..8 come from the migrations; seed-demo staffs 1..4)
const setup = client()
await setup.post('/login', { its: '12345678', password: 'main' })
const secPage = (await setup.get('/admin/sections')).text
const secId = (name) => secPage.match(new RegExp(`action="[^"]*/admin/sections/(\\d+)"[^>]*><input name="name" value="${name}"`))?.[1]
const S1 = secId('Marhala 1'), S2 = secId('Marhala 2'), S3 = secId('Marhala 3')
if (!S1 || !S2 || !S3) { console.log('✘ demo sections not found — run seed:demo on a fresh DB'); process.exit(1) }

// 1. Join
const guest = client()
let r = await guest.post('/join', { its, full_name: 'M Qasim Test', section_ids: S1 })
ok(r.status === 200 && r.text.includes('Pending Approval') && r.text.includes('qasim'), 'join request shows pending + default password')
r = await guest.post('/login', { its, password: 'qasim' })
ok(r.status === 403 && r.text.includes('Pending Approval'), 'pending user cannot log in')

// 2. Coordinator approves
const admin = client()
r = await admin.post('/login', { its: '12345678', password: 'Main' })
ok(r.status === 303 && r.location === '/dashboard', 'coordinator logs in (case-insensitive default password)')
r = await admin.get('/admin/approvals')
ok(r.text.includes('M Qasim Test'), 'join request appears in approval queue')
const qasimBlock = r.text.split('queue-item').find((b) => b.includes('M Qasim Test'))
const qid = qasimBlock.match(/\/admin\/users\/(\d+)\/approve/)[1]
r = await admin.post(`/admin/users/${qid}/approve`, { section_ids: S1 })
ok(r.status === 303, 'coordinator approves')

// 3. Teacher: consent -> profile
const t = client()
r = await t.post('/login', { its, password: 'qasim' })
ok(r.location === '/dashboard', 'approved teacher logs in')
r = await t.get('/dashboard')
ok(r.location === '/policies', 'first login redirects to policies')
r = await t.follow('/policies', { agree: '1' })
ok(r.text.includes('Complete your profile'), 'consent leads to profile completion')
r = await t.get('/leaderboard')
ok(r.location === '/profile/complete', 'cannot skip profile completion')
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (ch) => ch.charCodeAt(0))
const fd = new FormData()
Object.entries({ full_name: 'M Qasim Test', phone: '9826012345', email: 'qasim@example.com', section_ids: S1, date_of_joining: '2020-07-01', qualification: 'B.Sc. B.Ed.', address: 'Indore' }).forEach(([k, v]) => fd.append(k, v))
fd.append('photo', new Blob([png], { type: 'image/png' }), 'me.png')
r = await t.post('/profile/complete', fd)
ok(r.status === 303 && r.location === '/dashboard', 'profile completed with photo')
r = await t.get('/dashboard')
ok(r.status === 200 && r.text.includes('Final Score') && r.text.includes('Important Update'), 'dashboard shows score + important announcement pop-up')
r = await t.get(`/photo/${qid}`)
ok(r.status === 200, 'photo served from R2')

// 4. Section head (Primary) gives a merit
const head = client()
r = await head.post('/login', { its: '10000001', password: 'huzaifa' })
ok(r.location === '/dashboard', 'section head logs in')
r = await head.get('/team')
ok(r.text.includes('M Qasim Test'), 'new teacher appears in head\'s team')
r = await head.post(`/teachers/${qid}/points`, { kind: 'merit', points: '5', event_date: new Date(Date.now() - 86400000).toISOString().slice(0, 10), reason: 'Great PTM' })
ok(r.status === 303, 'head submits merit request')
r = await head.get('/teachers/9999')
ok(r.status === 404, 'unknown teacher 404')
r = await head.get('/admin/approvals')
ok(r.status === 403, 'head without approval rights cannot open approvals')
r = await head.get('/admin/teachers')
ok(r.status === 200 && r.text.includes('M Qasim Test') && !r.text.includes('M Burhanuddin Poonawala'), 'head sees only teachers of the sections they head')
r = await head.get('/admin/roles')
ok(r.status === 403, 'head cannot manage roles')

// 5. Coordinator approves the merit
r = await admin.get('/admin/approvals')
ok(r.text.includes('wants to give') && r.text.includes('Great PTM'), 'merit request in approval queue')
const pid = r.text.split('queue-item').find((b) => b.includes('Great PTM')).match(/name="id" value="(\d+)"/)[1]
r = await admin.post('/admin/points/review', { id: pid, decision: 'approved' })
ok(r.status === 303, 'coordinator approves merit')
r = await t.get('/my/points')
ok(r.text.includes('You got 5 Merits') && r.text.includes('Great PTM'), 'teacher sees "You got 5 Merits … for Great PTM"')
r = await t.get('/leaderboard')
ok(r.text.includes('M Qasim Test') && r.text.includes('Leaderboard'), 'teacher on leaderboard')

// 6. Attendance
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
r = await admin.post('/attendance/mark', { date: today, id: qid, [`s_${qid}`]: 'absent' })
ok(r.status === 303, 'coordinator marks attendance')
r = await admin.post('/attendance/upload', { text: `${its},${today},P`, date: today })
ok(r.status === 303, 'bulk CSV upload')
r = await t.get('/my/attendance')
ok(r.text.includes('Total present this month: 1 day'), 'teacher sees attendance summary')
r = await t.get('/attendance/mark')
ok(r.status === 403, 'teacher cannot mark attendance')
const head2 = client()
await head2.post('/login', { its: '10000002', password: 'taha' })
r = await head2.get('/attendance/mark')
ok(r.status === 403, 'section head without attendance.mark cannot mark')
r = await head2.get('/attendance/report')
ok(r.status === 200 && r.text.includes('M Hussain Lokhandwala') && !r.text.includes('M Qasim Test'), 'section head views attendance of own sections only')
r = await admin.get(`/attendance/report?section=${S1}`)
ok(r.text.includes('M Qasim Test') && r.text.includes('att-matrix'), 'monthly report with section filter')

// 7. Announcement + email log
r = await admin.post('/admin/announcements', { title: 'E2E notice', body: 'Hello', important: '1', email: '1' })
ok(r.status === 303, 'announcement posted')
await new Promise((res) => setTimeout(res, 1500))
r = await admin.get('/admin/email-log')
ok(r.text.includes('New Important Update on Portal'), 'email recorded in email log')
r = await t.get('/dashboard')
ok(r.text.includes('E2E notice') && r.text.includes('announcement-modal'), 'announcement pops up for teacher')
const ids = [...r.text.matchAll(/<input type="hidden" name="id" value="(\d+)"/g)].map((m) => m[1])
for (const i of ids) await t.post('/announcements/read', { id: i })
r = await t.get('/dashboard')
ok(!r.text.includes('announcement-modal'), 'pop-up gone after "I have read this"')

// 8. Password change
r = await t.post('/settings/password', { current: 'qasim', next: 'newpass123', confirm: 'newpass123' })
ok(r.status === 303, 'password changed')
const t2 = client()
r = await t2.post('/login', { its, password: 'qasim' })
ok(r.status === 401, 'old default password no longer works')
r = await t2.post('/login', { its, password: 'newpass123' })
ok(r.location === '/dashboard', 'new password works')

// 8b. A teacher who hasn't completed their profile still counts on the leaderboard
const its2 = String(Math.floor(30000000 + Math.random() * 9999999))
r = await admin.post('/admin/teachers/new', { its: its2, full_name: `M Nofile ${its2}`, section_ids: S1 })
ok(r.status === 303, 'coordinator adds teacher directly (no profile yet)')
r = await admin.get(`/admin/teachers?q=${its2}`)
const nid = r.text.match(/href="\/abn\/teachers\/(\d+)"|href="\/teachers\/(\d+)"/).slice(1).find(Boolean)
r = await admin.post(`/teachers/${nid}/points`, { kind: 'merit', points: '7', event_date: today, reason: 'Covered extra classes' })
ok(r.status === 303, 'coordinator gives merit (auto-approved)')
r = await admin.get('/leaderboard')
const row = r.text.split('<tr').find((x) => x.includes('who-cell') && x.includes(`M Nofile ${its2}`))
ok(!!row && row.includes('+7') && row.includes('<b>7</b>'), 'leaderboard shows merit for teacher without completed profile')

// 10. Attendance codes: P / A / CL / EA
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)
const yesterday = addDays(today, -1)
r = await admin.post('/attendance/mark', { date: today, id: qid, [`s_${qid}`]: 'casual_leave' })
ok(r.status === 303, 'mark Casual Leave (CL)')
r = await admin.post('/attendance/upload', { text: `${its},${yesterday},EA`, date: today })
ok(r.status === 303, 'CSV upload with EA code')
r = await admin.get(`/attendance/report?month=${today.slice(0, 7)}&section=${S1}`)
const qRow = r.text.split('<tr').find((x) => x.includes('M Qasim Test'))
ok(qRow.includes('>CL<') && (today.slice(0, 7) !== yesterday.slice(0, 7) || qRow.includes('>EA<')), 'monthly report shows CL and EA codes')
r = await admin.get(`/attendance/mark?date=${today}`)
ok(['>P<', '>A<', '>CL<', '>EA<'].every((x) => r.text.includes(x)), 'marking sheet offers P / A / CL / EA')
r = await admin.post('/attendance/mark', { date: addDays(today, 2), id: qid, [`s_${qid}`]: 'present' })
r = await admin.get(`/attendance/mark?date=${addDays(today, 2)}`)
ok(!r.text.includes(`name="s_${qid}" value="present" checked`), 'future P rejected (only CL/EA ahead)')

// 11. Multiple sections per teacher
r = await head2.get(`/teachers/${qid}`)
ok(r.status === 403, 'Marhala 2/3 head cannot see Marhala-1-only teacher')
r = await admin.post(`/admin/teachers/${qid}/access`, [['sections_form', '1'], ['section_ids', S1], ['section_ids', S2]])
ok(r.status === 303, 'coordinator assigns two sections')
r = await head2.get(`/teachers/${qid}`)
ok(r.status === 200 && r.text.includes('Marhala 1, Marhala 2'), 'teacher now visible to Marhala 2 head, shows both sections')
r = await head.get('/team')
ok(r.text.includes('M Qasim Test'), 'still in Marhala 1 head\'s team')
r = await head2.get('/team')
ok(r.text.includes('M Qasim Test'), 'and in Marhala 2 head\'s team')
r = await admin.get(`/leaderboard?section=${S2}`)
ok(r.text.includes('M Qasim Test'), 'leaderboard section filter includes multi-section teacher')

// 12. Leave: apply -> approve -> attendance + broadcast -> revoke
let lStart = addDays(today, 1)
if (new Date(lStart + 'T00:00:00Z').getUTCDay() === 0) lStart = addDays(lStart, 1) // skip Sunday
const lEnd = addDays(lStart, 1)
r = await t2.post('/leave', { kind: 'casual_leave', start_date: yesterday, end_date: yesterday, reason: 'x' })
r = await t2.get('/leave')
ok(r.text.includes('only be applied for today or later'), 'past-dated leave refused')
r = await t2.post('/leave', { kind: 'casual_leave', start_date: lStart, end_date: lEnd, reason: 'Family wedding' })
ok(r.status === 303, 'teacher applies for CL')
r = await t2.post('/leave', { kind: 'eval_absent', start_date: lEnd, end_date: lEnd, reason: 'overlap' })
r = await t2.get('/leave')
ok(r.text.includes('overlaps these dates'), 'overlapping application refused')
r = await admin.get('/admin/approvals')
const leaveBlock = r.text.split('queue-item').find((b) => b.includes('M Qasim Test') && b.includes('/leave/'))
ok(!!leaveBlock && leaveBlock.includes('Family wedding'), 'leave application in coordinator queue with reason')
const lid = leaveBlock.match(/\/leave\/(\d+)\/review/)[1]
r = await admin.post(`/leave/${lid}/review`, { decision: 'approved', note: 'OK' })
ok(r.status === 303, 'coordinator approves leave')
await new Promise((res) => setTimeout(res, 1500))
r = await admin.get(`/attendance/mark?date=${lStart}`)
ok(r.text.includes(`name="s_${qid}" value="casual_leave" checked`) && r.text.includes('approved leave'), 'approved leave marked CL on attendance sheet')
const other = client()
await other.post('/login', { its: '10000003', password: 'mustafa' })
r = await other.get('/dashboard')
ok(r.text.includes('On leave: M Qasim Test') && r.text.includes('announcement-modal'), 'leave broadcast pops up for other staff')
ok(!r.text.includes('Family wedding'), 'private leave reason not broadcast')
ok(r.text.includes('On leave · next 7 days') && r.text.split('away-list')[1]?.includes('M Qasim Test'), 'dashboard "who\'s away" board lists the teacher')
r = await admin.get('/admin/email-log')
ok(r.text.includes('On leave: M Qasim Test'), 'leave broadcast emailed')
r = await admin.post(`/leave/${lid}/revoke`, {})
ok(r.status === 303, 'coordinator cancels approved leave')
r = await admin.get(`/attendance/mark?date=${lStart}`)
ok(!r.text.includes(`name="s_${qid}" value="casual_leave" checked`), 'cancelled leave removed from attendance')
r = await t2.post('/leave', { kind: 'eval_absent', start_date: lStart, end_date: lStart, reason: 'Board paper evaluation' })
r = await t2.get('/leave')
const pendId = r.text.match(/\/leave\/(\d+)\/cancel/)?.[1]
r = await t2.post(`/leave/${pendId}/cancel`, {})
r = await t2.get('/leave')
ok(r.text.includes('pill-cancelled') && !r.text.includes('/cancel"'), 'teacher withdraws pending application')

// 13. Hierarchy: Principal → Wings (Tahfeez pilot, Academics later) → Sections → Teachers
r = await admin.get('/admin/sections')
ok(r.text.includes('Tahfeez') && r.text.includes('Academics') && r.text.includes('In development'), 'Tahfeez and Academics wings, Academics in development')
const academicsCard = r.text.slice(r.text.lastIndexOf('In development'))
ok(['Junior', 'Nursery – 2nd', 'Middle', '3rd – 10th', 'Senior', '11th – 12th'].every((x) => academicsCard.includes(x)), 'Junior / Middle / Senior school sections sit under Academics')
const tahfeezId = r.text.match(/section=w(\d+)">Teachers in Tahfeez/)?.[1]
r = await guest.get('/join')
ok(r.text.includes('Tahfeez') && r.text.includes('Marhala 8') && !r.text.includes('Junior (Nursery'), 'join form offers Tahfeez sections, not Academics (in development)')
r = await admin.get(`/leaderboard?section=w${tahfeezId}`)
ok(r.text.includes('All of Tahfeez') && r.text.includes('M Qasim Test'), 'filter by whole wing')
r = await admin.get('/dashboard')
ok(r.text.includes('Principal'), 'top role shown as Principal')
// 13b. Roles & permissions
r = await admin.get('/admin/roles')
const roleId = (name) => r.text.match(new RegExp(`id="role-(\\d+)"[\\s\\S]{0,200}?<h2>${name}`))?.[1]
const PR = roleId('Principal'), LA = roleId('Leave Approver'), MAP = roleId('Merit Approver')
ok(PR && LA && MAP && r.text.includes('Section Head'), 'roles page lists Principal, Section Head, Leave Approver, Merit Approver')
const roleCard = (html, id) => html.split(`id="role-${id}"`)[1].split('id="role-')[0].split('Add a person')[0]
r = await admin.post(`/admin/roles/${PR}/members`, { user_id: qid })
r = await admin.get('/admin/roles')
ok(roleCard(r.text, PR).includes('M Qasim Test'), 'teacher given the Principal role')
r = await admin.post(`/admin/roles/${PR}/members/${qid}/remove`, {})
r = await admin.get('/admin/roles')
ok(!roleCard(r.text, PR).includes('M Qasim Test'), 'Principal role removed again')
ok(!/members\/\d+\/remove/.test(roleCard((await admin.get('/admin/roles')).text, PR)), 'last Principal cannot be removed (no remove button)')
r = await admin.follow('/admin/roles/' + PR + '/members/1/remove', {})
ok(r.text.includes('must keep the Principal role'), 'server refuses to remove the last Principal')
// Leave Approver via the teacher page
r = await admin.post(`/admin/teachers/${qid}/access`, [['roles_form', '1'], ['role_ids', LA], ['kind', 'teacher']])
const tl = client(); await tl.post('/login', { its, password: 'newpass123' })
r = await tl.get('/admin/approvals')
ok(r.status === 200 && r.text.includes('Leave'), 'Leave Approver can open the leave queue')
r = await tl.get('/admin/roles')
ok(r.status === 403, 'Leave Approver cannot manage roles')
// A custom role: merit / demerit submitter for all teachers
r = await admin.post('/admin/roles/new', [['name', 'E2E Merit Submitter'], ['scope', 'all'], ['perm', 'points.submit'], ['perm', 'teachers.view']])
r = await admin.get('/admin/roles')
const CR = roleId('E2E Merit Submitter')
ok(!!CR, 'custom role created')
const mustafaId = r.text.match(/<option value="(\d+)">M Mustafa Kapadia/)?.[1]
await admin.post(`/admin/roles/${CR}/members`, { user_id: mustafaId })
const mus = client(); await mus.post('/login', { its: '10000003', password: 'mustafa' })
r = await mus.post(`/teachers/${qid}/points`, { kind: 'merit', points: '2', event_date: today, reason: 'E2E custom role merit' })
ok(r.status === 303, 'holder of custom role submits merit for any teacher')
r = await admin.get('/admin/approvals')
ok(r.text.includes('E2E custom role merit'), 'it waits for approval')
r = await admin.post(`/admin/roles/${CR}/delete`, {})
const mus2 = client(); await mus2.post('/login', { its: '10000003', password: 'mustafa' })
r = await mus2.post(`/teachers/${qid}/points`, { kind: 'merit', points: '2', event_date: today, reason: 'after delete' })
ok(r.status === 403, 'role deleted: permission gone')

// 14. Section heads: Mas'ool Awwal / Saani; one person can head several sections
const MA = /Mas(&#39;|')ool Awwal/, MS = /Mas(&#39;|')ool Saani/
r = await head.get('/dashboard')
ok(MA.test(r.text) && r.text.includes('Marhala 1, Marhala 2'), "Mas'ool Awwal of two sections (Marhala 1 and 2)")
r = await head2.get('/dashboard')
ok(MS.test(r.text) && MA.test(r.text), "head2 is Saani of one section and Awwal of another")
r = await admin.get('/admin/sections')
ok(MA.test(r.text) && MS.test(r.text) && r.text.includes('name="awwal"'), 'sections page has head pickers')
const headId = r.text.match(/<option value="(\d+)" selected="">M Huzaifa Master/)?.[1]
r = await admin.post(`/admin/sections/${S1}/heads`, { awwal: headId, saani: qid })
r = await admin.get(`/teachers/${qid}`)
ok(/Heads: Marhala 1 \(Mas(&#39;|')ool Saani\)/.test(r.text), "teacher made Mas'ool Saani of Marhala 1")
const tqh = client(); await tqh.post('/login', { its, password: 'newpass123' })
r = await tqh.get('/team')
ok(r.text.includes('M Mustafa Kapadia'), 'new head sees their team')
r = await admin.post(`/admin/sections/${S1}/heads`, { awwal: headId, saani: '' })
r = await tqh.get('/team')
ok(r.text.includes('do not head any section'), 'headship removed')

// 15. Geofenced face check-in (selfie + face numbers)
const fence = { lat: '22.7126828', lng: '75.850801' }
const rnd = (seed) => { let x = seed; return () => ((x = (x * 16807) % 2147483647) / 2147483647 - 0.5) * 0.3 }
const vec = (seed) => { const g = rnd(seed); return Array.from({ length: 128 }, g) }
const A = vec(7), B = vec(99)
const near = (v, e = 0.01) => v.map((x, i) => x + (i % 2 ? e : -e))
const jpeg = () => new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 0xff, 0xd9])], { type: 'image/jpeg' })
const checkin = (loc, desc, live = '1') => {
  const f = new FormData()
  f.append('photo', jpeg(), 'selfie.jpg')
  f.append('lat', loc.lat); f.append('lng', loc.lng); f.append('accuracy', '12')
  if (desc) f.append('descriptors', JSON.stringify(desc))
  f.append('live', live)
  return f
}
const tq = client(); await tq.post('/login', { its, password: 'newpass123' })
r = await tq.get('/checkin')
ok(r.text.includes('data-radius="50"') && r.text.includes('data-enrolled="0"') && r.text.includes('22.7126828'), 'check-in page: 50 m geofence, face not yet registered')
r = await tq.follow('/checkin', checkin({ lat: '22.7196', lng: '75.8577' }, [A]))
ok(r.text.includes('m from school'), 'check-in refused far from school')
r = await tq.follow('/checkin', checkin(fence, null))
ok(r.text.includes('No face was read'), 'check-in refused without a face')
r = await tq.follow('/checkin', checkin(fence, [A], '0'))
ok(r.text.includes('use the live camera'), 'face cannot be registered from a photo')
r = await tq.follow('/checkin', checkin(fence, [A, near(A)]))
ok(r.text.includes('Your face is now registered') && r.text.includes('data-enrolled="1"'), 'first check-in registers the face')
r = await tq.follow('/checkin', checkin(fence, [B]))
ok(r.text.includes('did not match'), "someone else's face is refused")
r = await tq.follow('/checkin', checkin({ lat: '22.71290', lng: '75.85095' }, [near(A, 0.02)]))
ok(r.text.includes('Checked in') && r.text.includes('m from school'), 'matching face inside 50 m checks in')
r = await admin.get(`/attendance/mark?date=${today}`)
ok(r.text.includes(`name="s_${qid}" value="present" checked`), 'face check-in marks Present')
r = await admin.get(`/attendance/checkins?date=${today}`)
ok(r.text.includes(`/checkin/photo/${qid}/${today}`) && r.text.includes('maps.google.com/?q=22.7129,75.85095') && r.text.includes('>match<'), 'check-ins report shows selfie, location and face match')
r = await admin.get(`/checkin/photo/${qid}/${today}`)
ok(r.status === 200, 'Principal can open the selfie')
r = await other.get(`/checkin/photo/${qid}/${today}`)
ok(r.status === 404, 'other teachers cannot open the selfie')
// Sign in with your face
const fl = client()
r = await fl.get('/login')
ok(r.text.includes('/login/face'), 'login page offers face sign-in')
const faceLogin = (desc, loc) => {
  const f = new FormData(); f.append('descriptors', JSON.stringify(desc))
  if (loc) { f.append('lat', loc.lat); f.append('lng', loc.lng); f.append('accuracy', '10'); f.append('photo', jpeg(), 'selfie.jpg') }
  return f
}
r = await fl.post('/login/face', faceLogin([B]))
ok(r.status === 401 && JSON.parse(r.text).ok === false, 'unknown face cannot sign in')
r = await fl.post('/login/face', faceLogin([near(A, 0.015)], fence))
let j = JSON.parse(r.text)
ok(r.status === 200 && j.ok && j.name === 'M Qasim Test' && j.checkedIn, 'face sign-in at school signs in and checks in')
r = await fl.get('/dashboard')
ok(r.status === 200 && r.text.includes('signed in and checked in'), 'face-signed-in session works')
r = await admin.post(`/admin/teachers/${qid}/reset-face`, {})
r = await tq.get('/checkin')
ok(r.text.includes('data-enrolled="0"'), 'Principal resets face registration')
// Settings: move the check-in point
r = await admin.post('/admin/settings/geofence', { maps_link: 'https://www.google.com/maps?q=22.7196,75.8577&z=17', radius: '100' })
r = await tq.get('/checkin')
ok(r.text.includes('data-lat="22.7196"') && r.text.includes('data-radius="100"'), 'check-in point set from a Google Maps link')
r = await admin.post('/admin/settings/geofence', { lat: fence.lat, lng: fence.lng, radius: '50' })
r = await fetch(BASE + P + '/app')
ok(r.status === 200 && (await r.text()).includes('abn-portal.apk'), 'public app download page')

// 16. Timetable
r = await admin.get('/timetable/periods')
const per = [...r.text.matchAll(/name="name_(\d+)" value="Period (\d)"/g)].map((m) => m[1])
ok(per.length === 8, '8 periods in the bell schedule')
await admin.post('/timetable/periods', { [`name_${per[0]}`]: 'Period 1', [`start_${per[0]}`]: '08:00', [`end_${per[0]}`]: '08:40', [`sort_${per[0]}`]: '1' })
const wd = ((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1
r = await admin.post(`/timetable/edit/${qid}`, { [`sec_${wd}_${per[0]}`]: S1, [`sub_${wd}_${per[0]}`]: 'Tajweed E2E', [`room_${wd}_${per[0]}`]: 'R9' })
ok(r.status === 303, 'Principal saves a timetable')
r = await tq.get('/timetable')
ok(r.text.includes('Tajweed E2E') && r.text.includes('08:00'), 'teacher sees own timetable with times')
r = await tq.get('/dashboard')
ok(r.text.includes('My classes today') && r.text.includes('Tajweed E2E'), "today's classes on the dashboard")
r = await head.get(`/timetable?teacher=${qid}`)
ok(r.status === 200 && r.text.includes('Tajweed E2E'), 'section head views a team member\'s timetable')
r = await other.get(`/timetable?teacher=${qid}`)
ok(r.status === 403, "teachers cannot view others' timetables")
r = await admin.get(`/timetable?section=${S1}`)
ok(r.text.includes('M Qasim Test') && r.text.includes('Tajweed E2E'), 'section view lists the teacher')
r = await admin.follow(`/timetable/edit/${mustafaId}`, { [`sec_${wd}_${per[0]}`]: S1, [`room_${wd}_${per[0]}`]: 'R9' })
ok(r.text.includes('clashes'), 'clash warning for the same section / room in a slot')
await admin.post('/attendance/mark', { date: today, id: qid, [`s_${qid}`]: 'absent' })
r = await admin.get('/timetable')
ok(r.text.includes('Cover needed today') && r.text.includes('Tajweed E2E'), 'cover needed for an absent teacher')
r = await head.get('/timetable/edit')
ok(r.status === 403, 'section head cannot edit timetables by default')

// 9. CSRF guard
r = await fetch(BASE + P + '/login', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'its=1&password=1', redirect: 'manual' })
ok(r.status === 403, 'cross-site POST blocked')

// 10. Sub-path hosting
if (P) {
  r = await fetch(BASE + P + '/styles.css')
  ok(r.status === 200 && (await r.text()).includes('--navy'), `static assets served under ${P}/`)
  r = await fetch(BASE + '/', { redirect: 'manual' })
  ok(r.status === 302 && r.headers.get('location').endsWith(P + '/'), `root redirects into ${P}/`)
  const login = await (await fetch(BASE + P + '/login')).text()
  ok(login.includes(`action="${P}/login"`) && login.includes(`href="${P}/styles.css"`), 'links and forms carry the prefix')
  const res = await fetch(BASE + P + '/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'its=12345678&password=main', redirect: 'manual' })
  ok(res.headers.get('location') === P + '/dashboard' && /Path=\/abn/i.test(res.headers.get('set-cookie')), 'redirect + cookie scoped to prefix')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
