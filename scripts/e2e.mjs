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
let r = await guest.get('/join')
ok(!r.text.includes('section_ids') && r.text.includes('Tadreeb ul Huffaz') && r.text.includes('change this later'), 'join form: no section choice, Tadreeb ul Huffaz tick box')
r = await guest.post('/join', { its, full_name: 'M Qasim Test', tadreeb: '1' })
ok(r.status === 200 && r.text.includes('Pending Approval') && r.text.includes('qasim'), 'join request shows pending + default password')
r = await guest.post('/login', { its, password: 'qasim' })
ok(r.status === 403 && r.text.includes('Pending Approval'), 'pending user cannot log in')

// 2. Coordinator approves
const admin = client()
r = await admin.post('/login', { its: '12345678', password: 'Main' })
ok(r.status === 303 && r.location === '/dashboard', 'coordinator logs in (case-insensitive default password)')
r = await admin.get('/admin/approvals')
ok(r.text.includes('M Qasim Test') && r.text.includes('Tadreeb ul Huffaz: done'), 'join request (with Tadreeb) appears in approval queue')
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
ok(r.text.includes('Complete your profile') && !r.text.includes('name="section_ids"') && r.text.includes('name="tadreeb" value="1" checked'), 'profile completion: no section choice, Tadreeb carried over')
r = await t.get('/leaderboard')
ok(r.location === '/profile/complete', 'cannot skip profile completion')
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (ch) => ch.charCodeAt(0))
const fd = new FormData()
Object.entries({ full_name: 'M Qasim Test', phone: '9826012345', email: 'qasim@example.com', tadreeb: '1', date_of_joining: '2020-07-01', qualification: 'B.Sc. B.Ed.', address: 'Indore' }).forEach(([k, v]) => fd.append(k, v))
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

// 8c. Deleting merit / demerit
r = await admin.post(`/teachers/${nid}/points`, { kind: 'demerit', points: '3', event_date: today, reason: 'Entered by mistake' })
r = await admin.get(`/teachers/${nid}`)
const delUrl = r.text.split('<li class="point').find((x) => x.includes('Entered by mistake'))?.match(/action="(?:\/abn)?(\/teachers\/\d+\/points\/\d+\/delete)"/)?.[1]
ok(!!delUrl && r.text.includes('Score') , 'Principal sees a Delete button on each entry')
r = await head.post(delUrl, {})
ok(r.status === 403 || r.status === 404, 'a head without approval rights cannot delete an approved entry')
r = await admin.follow(delUrl, {})
ok(r.text.includes('Deleted: −3 demerit (Entered by mistake)') && !r.text.includes('Entered by mistake</div>'), 'Principal deletes an entry')
r = await admin.get('/leaderboard')
ok(r.text.split('<tr').find((x) => x.includes('who-cell') && x.includes(`M Nofile ${its2}`))?.includes('<b>7</b>'), 'score is back to 7 after the delete')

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
ok(['>P<', '>A<', '>CL<', '>EA<', '>HC<', '>U<'].every((x) => r.text.includes(x)), 'marking sheet offers P / A / CL / EA / HC / U')
r = await admin.post('/attendance/mark', { date: yesterday, id: qid, [`s_${qid}`]: 'half_cl' })
r = await admin.post('/attendance/upload', { text: `${its},${addDays(today, -2)},U`, date: today })
r = await admin.get(`/attendance/report?month=${today.slice(0, 7)}&section=${S1}`)
const qRow2 = r.text.split('<tr').find((x) => x.includes('M Qasim Test'))
ok((yesterday.slice(0, 7) !== today.slice(0, 7) || qRow2.includes('>HC<')) && (addDays(today, -2).slice(0, 7) !== today.slice(0, 7) || qRow2.includes('>U<')), 'HC (Half CL) marked and U (Uzur) uploaded by CSV')
r = await admin.get(`/teachers/${qid}`)
ok(!/musaid|huzur/i.test(r.text) && r.text.includes('Uzur'), 'U shown as Uzur, nothing more')
r = await admin.get(`/attendance/export?month=${today.slice(0, 7)}`)
ok(!/musaid|huzur/i.test(r.text) && r.text.includes(',U') && r.text.includes('Present (P + U)'), 'CSV export: U in the days, totals count P + U together')
const u2 = addDays(today, -2)
if (u2.slice(0, 7) === today.slice(0, 7)) {
  r = await admin.get(`/attendance/report?month=${today.slice(0, 7)}&section=${S1}`)
  ok(r.text.includes('Month summary') && r.text.includes('Present (incl. U)') === false && r.text.includes('>P + U<'), 'month summary tiles (P + U together)')
  r = await admin.get(`/attendance/report?month=${today.slice(0, 7)}&section=${S1}&code=u`)
  const drill = r.text.split('att-drill')[1] ?? ''
  ok(drill.includes('M Qasim Test') && drill.includes(String(Number(u2.slice(8)))), 'tap U: who and on which dates')
  r = await admin.get(`/attendance/report?month=${today.slice(0, 7)}&section=${S1}&code=present`)
  ok((r.text.split('att-drill')[1] ?? '').includes('Present (incl. U)') && (r.text.split('att-drill')[1] ?? '').includes('M Qasim Test'), 'tap P: present days include U')
}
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
r = await t2.post('/leave', { start_date: yesterday, end_date: yesterday, reason: 'x' })
r = await t2.get('/leave')
ok(r.text.includes('only be applied for today or later'), 'past-dated leave refused')
r = await t2.get('/leave')
ok(!r.text.includes('name="kind"'), 'leave form has no CL / EA choice')
r = await t2.post('/leave', { start_date: lStart, end_date: lEnd, reason: 'Family wedding' })
ok(r.status === 303, 'teacher applies for leave (from, to, reason)')
r = await t2.post('/leave', { start_date: lStart, end_date: lStart, reason: 'overlap' })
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
ok(!r.text.includes('Family wedding') && !r.text.includes('On leave: M Qasim Test'), 'ordinary staff are not told who is on leave, nor the reason')
const awayCard = r.text.split('On leave · next 7 days')[1]?.split('</section>')[0] ?? ''
ok(awayCard.includes('away-count') && !awayCard.includes('M Qasim Test'), 'dashboard "on leave" board shows only a count to ordinary staff')
r = await head.get('/dashboard')
ok(r.text.split('On leave · next 7 days')[1]?.split('</section>')[0].includes('M Qasim Test'), 'section head sees the name')
r = await head.get('/notifications')
ok(r.text.includes('On leave: M Qasim Test') && !r.text.includes('Family wedding'), 'section head notified of the leave (without the reason)')
r = await t2.get('/notifications')
ok(r.text.includes('Leave approved'), 'teacher notified that leave was approved')
r = await admin.post(`/leave/${lid}/revoke`, {})
ok(r.status === 303, 'coordinator cancels approved leave')
r = await admin.get(`/attendance/mark?date=${lStart}`)
ok(!r.text.includes(`name="s_${qid}" value="casual_leave" checked`), 'cancelled leave removed from attendance')
r = await t2.post('/leave', { start_date: lStart, end_date: lStart, reason: 'Board paper evaluation' })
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
r = await admin.get('/admin/sections')
ok(r.text.includes('Marhala 8') && !r.text.includes('Hadi ashar') && !r.text.includes('awwala alif'), 'Marhala 1–8; old sections removed')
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

// 15. Check-in: a button inside the 50 m geofence (no selfie)
const fence = { lat: '22.7126828', lng: '75.850801' }
const checkin = (loc) => ({ lat: loc.lat, lng: loc.lng, accuracy: '12' })
const tq = client(); await tq.post('/login', { its, password: 'newpass123' })
r = await tq.get('/checkin')
ok(r.text.includes('data-radius="50"') && r.text.includes('22.7126828') && r.text.includes('>Check in</button>') && !r.text.includes('<video'), 'check-in page: one button, 50 m geofence, no camera')
r = await tq.follow('/checkin', checkin({ lat: '22.7196', lng: '75.8577' }))
ok(r.text.includes('m from school'), 'check-in refused far from school')
r = await tq.follow('/checkin', { lat: '', lng: '' })
ok(r.text.includes('Location is required'), 'check-in refused without location')
r = await tq.follow('/checkin', checkin({ lat: '22.71290', lng: '75.85095' }))
ok(r.text.includes('Checked in') && r.text.includes('checkin-done'), 'button inside 50 m checks in')
r = await tq.follow('/checkin', checkin(fence))
ok(r.text.includes('already checked in'), 'first check-in of the day counts')
r = await admin.get(`/attendance/mark?date=${today}`)
ok(r.text.includes(`name="s_${qid}" value="present" checked`), 'check-in marks Present')
r = await admin.get(`/attendance/checkins?date=${today}`)
ok(r.text.includes('maps.google.com/?q=22.7129,75.85095') && !r.text.includes('Selfie'), 'check-ins report shows time and location, no selfie')
r = await fl_noface()
async function fl_noface() { return (await client().get('/login')) }
ok(!r.text.includes('/login/face'), 'no face sign-in on the login page')
// Settings: move the check-in point
r = await admin.post('/admin/settings/geofence', { maps_link: 'https://www.google.com/maps?q=22.7196,75.8577&z=17', radius: '100' })
const tq2 = client(); await tq2.post('/login', { its: '10000004', password: 'murtaza' })
r = await tq2.get('/checkin')
ok(r.text.includes('data-lat="22.7196"') && r.text.includes('data-radius="100"'), 'check-in point set from a Google Maps link')
r = await admin.post('/admin/settings/geofence', { lat: fence.lat, lng: fence.lng, radius: '50' })
r = await fetch(BASE + P + '/app')
ok(r.status === 200 && (await r.text()).includes('abn-portal.apk'), 'public app download page')

// 15b. Profile: photo optional, Tadreeb changeable later
r = await t2.get('/profile')
ok(r.text.includes('name="tadreeb" value="1" checked') && !r.text.includes('name="photo" accept="image/jpeg,image/png,image/webp" required'), 'profile: Tadreeb ticked, photo not required')
r = await t2.post('/profile', { phone: '9826012345', email: 'qasim@example.com', qualification: 'B.Sc.', address: 'Indore' })
r = await admin.get(`/teachers/${qid}`)
ok(r.text.includes('Tadreeb ul Huffaz: not yet'), 'teacher unticks Tadreeb later; Principal sees it')
const its3 = String(Math.floor(40000000 + Math.random() * 9999999))
await guest.post('/join', { its: its3, full_name: 'M Nophoto Test' })
r = await admin.get('/admin/approvals')
const npid = r.text.split('queue-item').find((b) => b.includes('M Nophoto Test')).match(/\/admin\/users\/(\d+)\/approve/)[1]
await admin.post(`/admin/users/${npid}/approve`, { section_ids: S3 })
const np = client(); await np.post('/login', { its: its3, password: 'nophoto' })
await np.post('/policies', { agree: '1' })
r = await np.post('/profile/complete', { full_name: 'M Nophoto Test', phone: '9826099999', email: 'np@example.com', date_of_joining: '2021-01-01', qualification: 'B.A.', address: 'Indore' })
ok(r.status === 303 && r.location === '/dashboard', 'profile completed without a photo')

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

// 17. Notifications
r = await admin.get('/admin/notify')
ok(r.status === 200 && r.text.includes('Send a notification'), 'Principal opens the notification sender')
r = await other.get('/admin/notify')
ok(r.status === 403, 'teachers cannot send notifications')
r = await t2.post('/notifications/subscribe', JSON.stringify({ endpoint: 'not a url', keys: {} }))
ok(r.status === 400, 'invalid push subscription refused')
r = await admin.post('/admin/notify', [['title', 'E2E staff meeting'], ['body', 'At 1:30 pm in the hall'], ['to', 'people'], ['user_ids', qid], ['remind', '1'], ['days', '2'], ['url', '/timetable'], ['email', '1']])
ok(r.status === 303, 'notification sent to a chosen person')
await new Promise((res) => setTimeout(res, 1200))
r = await admin.get('/admin/email-log')
ok(r.text.includes('New notification on the ABN Teacher Portal: E2E staff meeting'), 'the teacher is also emailed: open the app to see it')
r = await t2.get('/dashboard')
ok(r.text.includes('New notifications') && r.text.includes('E2E staff meeting'), 'notification on the dashboard')
ok(/Notifications<span class="badge">\d+<\/span>/.test(r.text), 'unread badge in the menu')
ok(r.text.includes('id="notify-ask"') && r.text.includes('name="push-key"') && r.text.includes('manifest.webmanifest'), 'pages offer "Allow notifications" with the push key')
r = await other.get('/notifications')
ok(!r.text.includes('E2E staff meeting'), 'not sent to others')
r = await t2.get('/notifications')
const notifId = r.text.match(/\/notifications\/(\d+)\/open"[^>]*>[\s\S]{0,120}?E2E staff meeting/)?.[1]
r = await t2.get(`/notifications/${notifId}/open`)
ok(r.location === '/timetable', 'opening a notification goes to its page')
r = await admin.get(`/admin/notify/${notifId}`)
ok(r.text.includes('read by 1 of 1'), 'Principal sees who read it')
r = await admin.post('/admin/notify', { title: 'E2E to Marhala 3', to: 'sections', section_ids: S3 })
r = await np.get('/notifications')
ok(r.text.includes('E2E to Marhala 3'), 'notification to a section reaches its teachers')
r = await admin.post('/admin/announcements', { title: 'E2E announcement push', body: 'x' })
await new Promise((res) => setTimeout(res, 1000))
r = await other.get('/notifications')
ok(r.text.includes('E2E announcement push'), 'announcements also arrive as notifications')
for (const f of ['sw.js', 'manifest.webmanifest', 'icon-192.png']) { const x = await fetch(`${BASE}${P}/${f}`); ok(x.status === 200, `${f} served`) }

// 18. Taqdeem → Achievements
const addD = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)
r = await t2.get('/taqdeem')
ok(r.status === 200 && r.text.includes('>Juz 1</option>') && r.text.includes('>Juz 30</option>') && !r.text.includes('>Marhala Ula</option>') && !r.text.includes('Taqdeem schedule'), 'teacher: Taqdeem form lists Juz 1–30 (no Marhala / Surah milestones), no Principal schedule')
const mem = addD(today, -5)
r = await t2.follow('/taqdeem', { milestone: 'juz_5', student_name: 'Abdullah E2E', student_its: '30405060', memorized_on: mem, slot: 'period_2' })
ok(r.text.includes(`Taqdeem scheduled for Abdullah E2E (Juz 5)`) , 'teacher notes a student who memorised Juz 5')
const due = addD(mem, 10)
const fmt = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}` }
ok(r.text.includes(fmt(due)), 'with no date picked, Taqdeem is on the last day (10 days after memorised)')
ok(r.text.includes(`${fmt(due)} · Period 2`) || r.text.includes('· Period 2'), 'timing (Period 2) shown with the date')
r = await t2.get('/taqdeem')
ok(r.text.includes('name="scheduled_on"'), 'teacher form has a Taqdeem date picker')
r = await t2.follow('/taqdeem', { milestone: 'juz_8', student_name: 'NoSlot E2E', memorized_on: mem })
ok(r.text.includes('Choose the timing'), 'timing is required')
r = await t2.get('/taqdeem')
ok(['Morning', 'Period 1', 'Period 2', 'Period 3', 'Period 4'].every((x) => r.text.includes(`>${x}</option>`)) && !r.text.includes('name="section_id"'), 'timing options replace the section field')
r = await t2.follow('/taqdeem', { milestone: 'juz_6', student_name: 'Early E2E', memorized_on: mem, scheduled_on: addD(today, 1), slot: 'morning' })
ok(r.text.includes(`Taqdeem scheduled for Early E2E (Juz 6) on ${fmt(addD(today, 1))}`), 'teacher picks an earlier Taqdeem date (tomorrow)')
r = await t2.follow('/taqdeem', { milestone: 'juz_7', student_name: 'Late E2E', memorized_on: mem, scheduled_on: addD(mem, 15), slot: 'morning' })
ok(r.text.includes('Choose a Taqdeem date between'), 'a date beyond 20 days is refused')
r = await t2.follow('/taqdeem', { milestone: 'juz_5', student_name: 'Abdullah E2E', student_its: '30405060', memorized_on: mem, slot: 'period_2' })
ok(r.text.includes('already has a Taqdeem scheduled'), 'duplicate refused')
r = await t2.follow('/taqdeem', { milestone: 'juz_30', student_name: 'Fatema E2E', memorized_on: addD(today, -30), slot: 'period_4' })
ok(r.text.includes('Fatema E2E'), 'memorised 30 days ago → Taqdeem due today')
r = await admin.get('/notifications')
ok(r.text.includes('Taqdeem on') && r.text.includes('Abdullah E2E'), 'Principal notified of the scheduled Taqdeem')
r = await other.get('/taqdeem/1')
ok(r.status === 403 || r.status === 404, "other teachers cannot open someone's Taqdeem")
r = await admin.get('/taqdeem?view=all')
ok(r.text.includes('Taqdeem schedule') && r.text.includes('Abdullah E2E') && r.text.includes('Fatema E2E'), 'Principal sees the schedule')
const tqId = (name) => r.text.split('tq-item').find((x) => x.includes(name))?.match(/\/taqdeem\/(\d+)\/done/)?.[1]
const A1 = tqId('Abdullah E2E'), F1 = tqId('Fatema E2E')
r = await admin.post(`/taqdeem/${A1}/replan`, { date: addD(today, 3), remarks: 'Principal travelling' })
r = await t2.get('/notifications')
ok(r.text.includes('Taqdeem moved to') , 'replanned: teacher notified')
r = await admin.follow(`/taqdeem/${A1}/reattempt`, { remarks: '', date: addD(today, 10) })
ok(r.text.includes('Write remarks'), 'reattempt needs remarks')
r = await admin.post(`/taqdeem/${A1}/reattempt`, { remarks: 'Juz 2 needs more murajaat', date: addD(today, 10) })
r = await t2.get(`/taqdeem/${A1}`)
ok(r.text.includes('Juz 2 needs more murajaat') && r.text.includes('reattempt 1') && r.text.includes('Replanned to') && r.text.includes('Reattempt asked'), 'reattempt with remarks; history kept')
r = await other.get('/achievements')
const before = r.text.match(/<b>(\d+)<\/b><small>Marhala<\/small><small>Ula<\/small>/)?.[1]
r = await admin.follow(`/taqdeem/${A1}/done`, {})
ok(r.text.includes('Choose the grade'), 'Taqdeem done needs a grade')
r = await admin.get('/taqdeem?view=all')
ok(['Mumtaz', 'First grade', 'Second grade', 'Third grade'].every((g) => r.text.includes(`>${g}</option>`)), 'grade options: Mumtaz, First, Second, Third')
r = await admin.follow(`/taqdeem/${A1}/done`, { grade: 'mumtaz' })
ok(r.text.includes('cleared Juz 5 — Mumtaz'), 'Taqdeem done with grade Mumtaz')
r = await admin.post(`/taqdeem/${F1}/done`, { grade: 'second' })
r = await t2.get(`/taqdeem/${A1}`)
ok(r.text.includes('· Mumtaz') && r.text.includes('Grade: Mumtaz'), 'grade shown on the Taqdeem and in its history')
r = await other.get('/achievements')
ok(Number(r.text.match(/<b>(\d+)<\/b><small>Marhala<\/small><small>Ula<\/small>/)?.[1]) === Number(before ?? 0), 'Taqdeem done does NOT change Achievements (internal vs external assessment)')
r = await t2.get('/notifications')
ok(r.text.includes('Mabrook! Abdullah E2E cleared Juz 5 · Mumtaz'), 'teacher congratulated on the Taqdeem, with the grade')

// 18b. Achievements: external assessments — submit → Principal approves → stars + latest 3
r = await other.get('/achievements')
ok(!r.text.includes('Submit an achievement'), 'teachers cannot submit achievements without the right')
r = await admin.get('/admin/roles')
const SUB = r.text.match(/id="role-(\d+)"[\s\S]{0,200}?<h2>Achievement Submitter/)?.[1]
const musId = r.text.match(/<option value="(\d+)">M Mustafa Kapadia/)?.[1]
await admin.post(`/admin/roles/${SUB}/members`, { user_id: musId })
const sb = client(); await sb.post('/login', { its: '10000003', password: 'mustafa' })
r = await sb.get('/achievements')
ok(r.text.includes('Submit an achievement') && r.text.includes('Submit for approval'), 'Achievement Submitter role gives the submit form')
r = await sb.follow('/achievements', { milestone: 'marhala_1', achieved_on: addD(today, -2), student_name: 'Yusuf Ext', student_its: '30405061', teacher_id: qid })
ok(r.text.includes('Sent for approval: Marhala Ula cleared by Yusuf Ext under the guidance of M Qasim Test'), 'achievement submitted for approval')
r = await other.get('/achievements')
const ulaBefore = Number(r.text.match(/<b>(\d+)<\/b><small>Marhala<\/small><small>Ula<\/small>/)?.[1])
ok(!r.text.split('id="list"')[1].includes('Yusuf Ext') && r.text.includes('awaiting approval'), 'not counted or listed until approved (submitter sees it as awaiting approval)')
r = await admin.get('/notifications')
ok(r.text.includes('Achievement to approve: Yusuf Ext'), 'Principal notified to approve')
r = await admin.get('/achievements')
ok(r.text.includes('Waiting for approval') && /Achievements<span class="badge">1<\/span>/.test(r.text), 'approval queue + menu badge')
const achId = r.text.match(/\/achievements\/(\d+)\/review/)?.[1]
r = await sb.post(`/achievements/${achId}/review`, { decision: 'approved' })
ok(r.status === 403, 'a submitter cannot approve')
r = await admin.post(`/achievements/${achId}/review`, { decision: 'approved' })
r = await other.get('/achievements')
ok(Number(r.text.match(/<b>(\d+)<\/b><small>Marhala<\/small><small>Ula<\/small>/)?.[1]) === ulaBefore + 1 && r.text.includes('Marhala Ula cleared by Yusuf Ext under the guidance of M Qasim Test'), 'approved → Marhala Ula star +1 and listed')
await admin.post('/achievements', { milestone: 'surah_balad', achieved_on: addD(today, -1), student_name: 'Fatema Ext', teacher_id: qid })
await admin.post('/achievements', { milestone: 'hafiz', achieved_on: today, student_name: 'Huzaifa Ext', teacher_id: qid })
await admin.post('/achievements', { milestone: 'marhala_2', achieved_on: addD(today, -30), student_name: 'Older Ext', teacher_id: qid })
r = await other.get('/achievements?range=custom&from=2000-01-01&to=2000-12-31')
ok(r.text.includes('<b>0</b><small>Marhala</small><small>Ula</small>') && r.text.includes('No achievements in this period'), 'range filters the counts')
r = await other.get('/achievements?milestone=surah_balad#list')
ok(r.text.includes('Fatema Ext') && !r.text.split('id="list"')[1].includes('Yusuf Ext'), 'tap a star to list that stage')
r = await t2.get('/notifications')
ok(r.text.includes('Mabrook! Marhala Ula cleared by Yusuf Ext'), 'teacher congratulated on the achievement')
r = await other.get('/dashboard')
const cards = r.text.split('latest3-card').slice(2)
ok(r.text.includes('stars-board') && cards.length === 3 && cards[0].includes('Huzaifa Ext') && cards[0].includes('Hifz ul Quran') && cards[0].includes('M Qasim Test') && !r.text.includes('Older Ext'), 'dashboard: latest 3 achievements as cards (student, stage, teacher), newest first')
r = await admin.get('/achievements')
const delA = r.text.match(/action="(?:\/abn)?(\/achievements\/\d+\/delete)"/)?.[1]
r = await admin.follow(delA, {})
ok(r.text.includes('Deleted:'), 'Principal deletes a wrong achievement')
r = await other.get('/dashboard?range=month')
ok(r.text.includes('This month') && r.text.includes('class="active">This month'), 'dashboard range picker')
r = await admin.get('/taqdeem')
const tqMain = r.text.split('<main')[1] ?? ''
ok(!tqMain.includes('stars-board') && !tqMain.includes('href="/abn/achievements"') && !tqMain.includes('href="/achievements"') && !/Achievements?</.test(tqMain.replace(/<nav[\s\S]*?<\/nav>/, '')), 'Taqdeem page shows only Taqdeem')
r = await admin.get('/achievements')
const achMain = r.text.split('<main')[1] ?? ''
ok(!/taqdeem/i.test(achMain), 'Achievements page shows only achievements')
ok(/href="[^"]*\/taqdeem"[^>]*>Taqdeem/.test(r.text) && /href="[^"]*\/achievements"[^>]*>Achievements/.test(r.text), 'Taqdeem and Achievements are separate menu items')
r = await other.get('/achievements/scores')
ok(r.status === 404, 'monthly scorecard removed')
r = await head.post(`/taqdeem/${A1}/done`, { grade: 'first' })
ok(r.status === 403, 'section heads cannot take Taqdeem unless given the permission')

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
