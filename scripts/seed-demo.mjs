#!/usr/bin/env node
// Fills the LOCAL database with demo sections, teachers, points and attendance
// so every screen can be tried out. Never run this against production.
//
//   npm run seed:demo
//
// Demo logins (password = first name, "M" prefix skipped):
//   Mas'ool Awwal of Marhala 1 and 2:          10000001 / huzaifa   (M Huzaifa Master)
//   Mas'ool Saani of Marhala 2, Awwal of 3:    10000002 / taha      (M Taha Kamlapur)
//   Teacher:                                   10000003 / mustafa   (M Mustafa Kapadia)
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { webcrypto as crypto } from 'node:crypto'
import { defaultPassword } from './names.mjs'

async function hash(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 50_000 }, key, 256)
  return `pbkdf2$50000$${Buffer.from(salt).toString('base64')}$${Buffer.from(bits).toString('base64')}`
}
const q = (s) => (s == null ? 'NULL' : `'${String(s).replace(/'/g, "''")}'`)

// Tahfeez sections Marhala 1 – 8 come from migrations (as do Junior / Middle / Senior under Academics).
const sections = ['Marhala 1', 'Marhala 2', 'Marhala 3', 'Marhala 4']
const uid = (its) => `(SELECT id FROM users WHERE its = '${its}')`
const sid = (n) => `(SELECT id FROM sections WHERE name = '${sections[n - 1]}')`
const people = [
  ['10000001', 'M Huzaifa Master', 1, 'teacher'],
  ['10000002', 'M Taha Kamlapur', 2, 'teacher'],
  ['10000003', 'M Mustafa Kapadia', 1, 'teacher'],
  ['10000004', 'M Murtaza Rangwala', 1, 'teacher'],
  ['10000005', 'M Hussain Lokhandwala', 2, 'teacher'],
  ['10000006', 'M Qaidjohar Jamali', 2, 'teacher'],
  ['10000007', 'M Burhanuddin Poonawala', 3, 'teacher'],
  ['10000008', 'M Aliasgar Saifee', 3, 'teacher'],
  ['10000009', 'M Moiz Hakimuddin', 4, 'teacher'],
  ['10000010', 'M Yusuf Ezzi', 2, 'teacher'],
]
const pending = [['10000011', 'M Shabbir Bohra', 1], ['10000012', 'M Juzer Taher', null]]

const lines = []
sections.forEach((s) => lines.push(`INSERT OR IGNORE INTO sections (name, wing_id) VALUES (${q(s)}, (SELECT id FROM wings WHERE name = 'Tahfeez'));`))
for (const [its, name, sec, role] of people) {
  const pw = defaultPassword(name)
  lines.push(`INSERT OR IGNORE INTO users (its, full_name, password_hash, role, status, section_id, consent_at, profile_complete, phone, email, date_of_joining, qualification, designation, subjects, address, approved_at)
VALUES (${q(its)}, ${q(name)}, ${q(await hash(pw))}, ${q(role)}, 'active', ${sid(sec)}, datetime('now'), 1, '98260${its.slice(-5)}', ${q(pw + '@example.com')}, '2019-06-1${its.slice(-1)}', 'M.A. B.Ed.', ${q(['10000001', '10000002'].includes(its) ? "Mas'ool" : 'Teacher')}, 'English', 'Saifee Nagar, Indore', datetime('now'));`)
}
for (const [its, name, sec] of pending) {
  lines.push(`INSERT OR IGNORE INTO users (its, full_name, password_hash, status, section_id) VALUES (${q(its)}, ${q(name)}, ${q(await hash(defaultPassword(name)))}, 'pending', ${sec ? sid(sec) : 'NULL'});`)
}
// Sections live in user_sections; some teachers teach in two sections.
lines.push(`INSERT OR IGNORE INTO user_sections (user_id, section_id) SELECT id, section_id FROM users WHERE section_id IS NOT NULL;`)
lines.push(`INSERT OR IGNORE INTO user_sections (user_id, section_id) SELECT id, ${sid(2)} FROM users WHERE its IN ('10000001', '10000004');`)
lines.push(`INSERT OR IGNORE INTO user_sections (user_id, section_id) SELECT id, ${sid(3)} FROM users WHERE its IN ('10000002', '10000006');`)
// Section heads: one person can head several sections (Mas'ool Awwal = 1st in charge, Saani = 2nd).
for (const [its, sec, level] of [['10000001', 1, 'awwal'], ['10000001', 2, 'awwal'], ['10000002', 2, 'saani'], ['10000002', 3, 'awwal']]) {
  lines.push(`INSERT OR IGNORE INTO section_heads (section_id, user_id, level) SELECT ${sid(sec)}, id, '${level}' FROM users WHERE its = '${its}';`)
}
// A few weekly timetables (Mon–Sat, periods 1–4).
const tt = [['10000001', [1, 2, 1, 2]], ['10000003', [1, 1, 4, 1]], ['10000004', [2, 1, 2, 2]], ['10000005', [2, 2, 3, 3]]]
for (const [its, secs] of tt) {
  for (let wd = 1; wd <= 6; wd++) secs.forEach((sec, i) => lines.push(`INSERT OR IGNORE INTO timetable (teacher_id, weekday, period_id, section_id, subject, room)
SELECT ${uid(its)}, ${wd}, (SELECT id FROM periods ORDER BY sort, id LIMIT 1 OFFSET ${(i + wd) % 4}), ${sid(sec)}, ${q(['Hifz', 'Tajweed', 'Murajaat', 'Lisan ud-Dawat'][i])}, ${q('Room ' + (sec * 10 + i))};`))
}

const coord = `(SELECT user_id FROM user_roles WHERE role_id = (SELECT id FROM roles WHERE system = 'principal') ORDER BY user_id LIMIT 1)`
const pts = [
  ['10000003', 'merit', 5, 'Excellent board exam results', '10000001', 'approved'],
  ['10000003', 'demerit', 2, 'late coming', '10000001', 'approved'],
  ['10000004', 'merit', 3, 'Organised the science exhibition', '10000001', 'approved'],
  ['10000005', 'merit', 8, '100% syllabus completion before time', '10000002', 'approved'],
  ['10000006', 'demerit', 1, 'Register not submitted on time', '10000002', 'approved'],
  ['10000006', 'merit', 4, 'Parent feedback appreciation', '10000002', 'approved'],
  ['10000010', 'merit', 2, 'Covered substitution classes', '10000002', 'pending'],
  ['10000004', 'demerit', 1, 'late coming', '10000001', 'pending'],
]
pts.forEach(([t, kind, n, reason, by, status], i) => {
  lines.push(`INSERT INTO points (teacher_id, kind, points, reason, event_date, status, requested_by, reviewed_by, reviewed_at)
SELECT ${uid(t)}, '${kind}', ${n}, ${q(reason)}, date('now', '-${i + 2} days'), '${status}', ${uid(by)}, ${status === 'approved' ? coord : 'NULL'}, ${status === 'approved' ? "datetime('now')" : 'NULL'}
WHERE NOT EXISTS (SELECT 1 FROM points WHERE reason = ${q(reason)} AND teacher_id = ${uid(t)});`)
})

// ~3 weeks of attendance, skipping Sundays
for (let d = 1; d <= 21; d++) {
  for (const [its] of people) {
    const r = (Number(its.slice(-2)) * 7 + d * 13) % 20
    const status = r === 0 ? 'absent' : r === 1 ? 'casual_leave' : r === 2 ? 'eval_absent' : 'present'
    lines.push(`INSERT OR IGNORE INTO attendance (teacher_id, date, status, marked_by)
SELECT ${uid(its)}, date('now', '-${d} days'), '${status}', ${coord} WHERE strftime('%w', date('now', '-${d} days')) != '0';`)
  }
}
// One pending leave application for the Coordinator to try out.
lines.push(`INSERT INTO leave_requests (teacher_id, kind, start_date, end_date, reason)
SELECT ${uid('10000005')}, 'casual_leave', date('now', '+3 days'), date('now', '+4 days'), 'Family function'
WHERE NOT EXISTS (SELECT 1 FROM leave_requests);`)
lines.push(`INSERT INTO announcements (title, body, important, created_by)
SELECT 'Welcome to the new Teacher Portal', 'Assalamu Alaikum. All updates, attendance and merit records will now be shared here instead of WhatsApp. Please complete your profile and change your password from Settings.', 1, ${coord}
WHERE NOT EXISTS (SELECT 1 FROM announcements) AND ${coord} IS NOT NULL;`)

const dir = mkdtempSync(join(tmpdir(), 'abn-seed-'))
const file = join(dir, 'seed.sql')
writeFileSync(file, lines.join('\n'))
execFileSync('npx', ['wrangler', 'd1', 'execute', 'abn-teacher-portal-db', '--local', '--file', file], { stdio: 'inherit' })
console.log('\n✔ Demo data loaded. Try 10000001 / huzaifa (Mas\'ool of Marhala 1 & 2) or 10000003 / mustafa (Teacher).')
