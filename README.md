# ABN Teacher Portal

Teacher management portal for **Ammar Baughe Nounehaal Higher Secondary School, Indore**. It replaces WhatsApp groups and Google Sheets for staff onboarding, profiles, merit and demerit scoring, the leaderboard, attendance and announcements.

Built on Cloudflare Workers + D1 (SQLite, which also stores photos), using [Hono](https://hono.dev) with pages rendered on the server. There is no frontend build step.

---

## Roles & permissions

Access is set on **Roles** (`/admin/roles`). A role is a named set of permissions that applies either to **all teachers** or **only to the sections the holder heads**. One person can hold several roles; the widest grant wins.

| Role | Notes |
|---|---|
| **Principal** (built in) | Everything. At least one active person always keeps it. Administration-only accounts (not teachers) hold it too. |
| **Section Head** (automatic) | Held by everyone named Mas'ool Awwal / Saani of a section on the **Sections** page. One person can head two or three sections. By default it views records, attendance and timetables of their sections and submits merit/demerit; its permissions are editable. |
| **Attendance In-charge**, **Leave Approver**, **Merit Approver** | Ready-made examples. Create more, e.g. "Merit submitter", "Timetable in-charge". |
| **Teacher** (everyone) | Own profile, points, attendance, leave, timetable, face check-in, leaderboard, announcements. |

Permissions: view teachers · manage teachers · approve joining · assign sections & heads · manage sections · submit merit/demerit · approve merit/demerit · approve leave · mark attendance · view attendance & check-ins · view timetables · edit timetables · edit periods · announcements · policies · school settings · manage roles.

## Workflow

1. **Join.** A new teacher clicks *Join as Teacher* and enters their 8-digit ITS number, full name and (optionally) section. The request shows as **Pending Approval**.
2. **Approve.** The Coordinator approves it (choosing section and role) under *Approvals*. Teachers can also be added directly or bulk-imported by CSV under *Teachers → Add teachers*.
3. **Login.** The login ID is the **ITS number** and the default password is the **first name in lowercase**, skipping prefixes like M / Mulla / Shk (*M Huzaifa Master* → `huzaifa`, *M Taha Kamlapur* → `taha`). Default passwords are case-insensitive. Users change their password in *Settings*, and the Coordinator can reset it to the default.
4. **Consent.** On first login the teacher sees the Organization Policies and must click *I Agree & Give Consent*. The Coordinator edits the text under *Policies* and can require everyone to consent again.
5. **Profile.** Mandatory fields are: photo, contact number, email, section, date of joining, qualification and address. Designation and subjects are optional. Approved teachers appear on the leaderboard straight away, even before their profile is complete.
6. **Merit / Demerit.** A Section Head picks a teacher and submits *+ Merit* or *− Demerit* (points, date, reason). The Coordinator sees "Section Head X wants to give +5 Merit to Teacher Y for …" and approves or rejects it. **Final Score = approved merits − approved demerits.** An entry the Coordinator adds directly is approved immediately. The teacher gets an email when points are approved.
7. **Leaderboard.** All teachers ranked by Final Score, with a section filter. Teachers see "You got 2 Demerits on 10 Sep 2026 for late coming".
8. **Announcements.** The Coordinator posts. Important ones appear as a pop-up on every teacher's dashboard until acknowledged, and an email goes to all teachers: *"New Important Update on Portal - Please check"*.
9. **Attendance.** Six codes: **P** Present, **A** Absent, **CL** Casual Leave, **EA** Evaluation Absent, **HC** Half CL (left partway through the day), **U** Uzur. In all totals **U counts as Present** (P + U together). The monthly report has a **month summary**: tap a code to see who and on which dates. Mark any date (so past days can be edited); CL and EA can also be recorded ahead of time. The page has *All Present* shortcuts and a CSV bulk upload (`ITS,Date,Status` with P / A / CL / EA). The monthly report can be filtered by section and exported to CSV. Teachers see a colour-coded calendar with totals.
10. **Sections.** A teacher or Section Head can belong to several sections (tick boxes on the join form, profile, approval queue and the teacher's *Account & permissions*; CSV import accepts `Primary;Secondary`). A Section Head manages everyone who shares any of their sections.
11. **Leave.** Teachers and Section Heads apply under *Leave* for CL or EA over a date range (today onwards, up to 31 days, Sundays not counted), with a reason. The Coordinator approves or rejects it on *Approvals*. Approval:
    - marks those days CL / EA on the attendance sheet automatically (tagged "approved leave"),
    - posts an Important announcement (dashboard pop-up + email to all staff) saying who is away and when, so classes can be covered — the private reason is not shared,
    - shows the teacher on everyone's *On leave · next 7 days* board.

    The Coordinator can cancel approved leave (attendance entries removed, staff told); a teacher can withdraw a pending application.

---

## Run locally

Requires Node 18+.

```bash
npm install
npm run db:migrate:local                          # create tables in a local SQLite DB
node scripts/create-admin.mjs --local --its 12345678 --name "M Your Name"
npm run seed:demo                                 # optional: demo sections, teachers, points, attendance
npm run dev                                       # http://localhost:8787/abn
```

Demo logins (after `seed:demo`), password = first name:

| ITS | Password | Role |
|---|---|---|
| 12345678 | *(first name you gave)* | Main Coordinator |
| 10000001 | `huzaifa` | M Huzaifa Master: Section Head (Primary) |
| 10000002 | `taha` | M Taha Kamlapur: Section Head (Secondary), with attendance rights |
| 10000003 | `mustafa` | M Mustafa Kapadia: Teacher |

End-to-end smoke test (with `npm run dev` running on a freshly seeded DB, coordinator `12345678` named "M Main …"):

```bash
node scripts/e2e.mjs
```

To reset local data: `rm -rf .wrangler/state`, then run the setup again.

---

## Deploy to Cloudflare at raajsoftware.com/abn

Everything uses its own names (`abn-teacher-portal`, `abn-teacher-portal-db`). It shares **no** Worker, database or secret with other projects on the account. The Worker only receives requests for `raajsoftware.com/abn` and `raajsoftware.com/abn/*`. The rest of raajsoftware.com is untouched.

Prerequisites:
- `raajsoftware.com` is an active zone on the same Cloudflare account.
- A **proxied** (orange-cloud) DNS record exists for `raajsoftware.com`. If nothing is hosted at the root yet, add `AAAA @ 100::` (proxied).

```bash
npx wrangler login
# The live database already exists (abn-teacher-portal-db, id in wrangler.jsonc)
# and has all tables. For future schema changes: npm run db:migrate:remote
node scripts/create-admin.mjs --remote --its <your ITS> --name "M <Your Name>"   # once
npx wrangler deploy                                 # attaches the raajsoftware.com/abn routes
```

The sub-path is controlled by `BASE_PATH` (`/abn`) and `APP_URL` in `wrangler.jsonc`. Static files live in `public/abn/`. To move the portal to a different path or its own subdomain, change those two values, rename that folder and update `routes`.

## Check-in (geofenced)

Teachers tap **Check in**. The button only unlocks within **50 m** of the school point (22.7126828, 75.850801); the server re-checks the GPS position, and fixes worse than ±150 m are refused. The first check-in of the day counts and marks the teacher **Present**. Change the point or radius under **School settings** (paste a Google Maps link or enter lat/lng). The **Check-ins** report shows time, distance and a map link.

## Notifications

Every message lands in the person's **Notifications** inbox (menu badge + dashboard card) and pops up as a **browser notification** on each phone/computer where they allowed it (web push; `public/abn/sw.js`, `src/lib/webpush.ts`).

- Until someone allows notifications, the portal asks again ("Remind me later" = in 3 hours), so several times a day. On iPhone, push needs the portal added to the Home Screen; the Android APK's WebView cannot show pop-ups (use Chrome).
- **Send notification** (Principal, or anyone with *Send notifications*): to all staff, teachers, chosen sections or chosen people; optional **remind until read** (pops up again at 8:30, 11:30, 14:30, 17:30 IST for up to a week); see who has read it and pop it up again.
- Sent automatically: announcements, leave requests (to approvers) and decisions (to the teacher; the teacher's section heads and the Principal are told who is away), merit/demerit requests and approvals, joining requests, Hafiz confirmations, monthly scorecards.
- Keys: `VAPID_PUBLIC_KEY` in `wrangler.jsonc`, `VAPID_PRIVATE_KEY` as a Worker secret (`node scripts/vapid-keys.mjs` makes a pair).

## Taqdeem (internal assessment)

- When a student has memorised a **Juz (Juz 1 – 30)**, the teacher notes the student, the Juz and the date memorised. They then **choose the Taqdeem day**: any date from today up to **10 days** after the date memorised. They also choose the **timing**: Morning, Period 1, Period 2, Period 3 or Period 4.
- The Principal (or anyone given *Take Taqdeem*) sees the schedule (overdue / today / upcoming) and can:
  - **✓ Taqdeem done**, with a **grade**: Mumtaz, First grade, Second grade or Third grade.
  - **Replan** to another date.
  - **Reattempt**, with remarks and the next date.
- Every step is kept in the history. Teachers are notified, and the 8:30 am cron reminds everyone of the day's Taqdeem.

## Achievements (external assessments)

- Separate from Taqdeem: a Taqdeem marked done does **not** count here.
- Someone given *Submit achievements* (role **Achievement Submitter**) records that a student cleared a stage under a teacher: Surah al-Balad, Surah al-Inshiqaq, Marhala Ula … Sabea, or Hifz.
- The Principal (*Approve achievements*) approves or rejects it. Only approved achievements count.
- **Gold stars** per stage with a range (all time, this year, this month, last 30 days, custom).
- The dashboard shows the **latest 3** as cards (student, stage, teacher). Approvers can delete wrong entries.

## Joining & profile

Joining asks only for ITS, name and the **Tadreeb ul Huffaz training** tick box (changeable later in the Profile). Sections are assigned by the Principal when approving. The profile photo is optional.

Leave applications are just dates and a reason (recorded as CL when approved). On the dashboard, ordinary staff see only how many teachers are on leave; the Principal and section heads see names.

## Timetable

**Periods** are the bell schedule (8 by default, times editable). For each teacher, **Edit** sets the section, subject and room for every weekday × period. The editor warns on clashes, i.e. the same section or room in a slot. Teachers see their week and today's classes on the dashboard. People with *view timetables* can open any teacher or a whole section, and see **Cover needed today** for classes whose teacher is absent or on leave.

Tahfeez sections are **Marhala 1 – 8**.

- **Android app.** `android/` is a thin WebView shell around the portal (see `android/README.md`). The APK is served from `public/abn/app/abn-portal.apk`; the download page is **https://raajsoftware.com/abn/app**.

## Email

Configure one of these. With neither, emails are only recorded on the admin **Email Log** page, which is handy locally.

- **SMTP** (Gmail app password, Google Workspace, Zoho…):
  `npx wrangler secret put SMTP_HOST`, then `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` (and `SMTP_SECURE=true` for port 465). Set `MAIL_FROM` in `wrangler.jsonc`.
- **Resend** HTTP API: `npx wrangler secret put RESEND_API_KEY` and set `MAIL_FROM` to an address on a verified domain.

Locally, put the same keys in `.dev.vars` (see `.dev.vars.example`).

## Project layout

```
migrations/0001_init.sql     database schema + default policy text
src/index.tsx                app entry, middleware, route mounting, daily session clean-up cron
src/lib/                     auth & access rules, password hashing, email, queries, helpers
src/routes/public.tsx        login, join, logout
src/routes/me.tsx            consent, profile, dashboard, leaderboard, my points/attendance, announcements, settings
src/routes/teachers.tsx      Section Head team view, teacher detail, merit/demerit submission
src/routes/admin.tsx         approvals, teachers, bulk import, sections, announcements, policies, email log
src/routes/attendance.tsx    mark/edit, CSV upload, monthly report, CSV export
src/routes/checkin.tsx       geofenced face check-in + check-ins report
src/routes/roles.tsx         roles & permissions
src/routes/timetable.tsx     periods, weekly timetables, cover needed
src/routes/taqdeem.tsx       Taqdeem: note → scheduled 20 days later → done / replan / reattempt (lib/taqdeem.ts)
src/routes/achievements.tsx  Achievements: gold stars per milestone + list (lib/achievements.ts, views/stars.tsx)
src/lib/milestones.ts        the Tahfeez milestones shared by both
src/lib/permissions.ts       permission list and scope checks
public/abn/face.js           face scanning in the browser
public/                      logo, CSS, small JS enhancements
scripts/                     create-admin, seed-demo, e2e smoke test
```

## Security notes

- Passwords are hashed with PBKDF2-SHA256 and a random salt. Sessions are random tokens, stored hashed, in HttpOnly SameSite cookies.
- Cross-site form posts are rejected. Every page checks the viewer's role and section on the server.
- Photos are resized in the browser (max 480 px, ~50 KB), stored in D1, and only served to logged-in users. R2 is not needed.
- Because the default password is guessable (the first name), teachers see a reminder until they change it.
