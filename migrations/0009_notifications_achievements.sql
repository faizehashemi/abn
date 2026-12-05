-- 0009: tidy sections, Tadreeb ul Huffaz, simple check-in, notifications (web push), achievements.

-- 1) Retire the two old Tahfeez sections (Marhala 1 – 8 replace them).
UPDATE users SET section_id = NULL WHERE section_id IN (SELECT id FROM sections WHERE name IN ('Hadi ashar', 'awwala alif'));
UPDATE timetable SET section_id = NULL WHERE section_id IN (SELECT id FROM sections WHERE name IN ('Hadi ashar', 'awwala alif'));
DELETE FROM user_sections WHERE section_id IN (SELECT id FROM sections WHERE name IN ('Hadi ashar', 'awwala alif'));
DELETE FROM section_heads WHERE section_id IN (SELECT id FROM sections WHERE name IN ('Hadi ashar', 'awwala alif'));
DELETE FROM sections WHERE name IN ('Hadi ashar', 'awwala alif');

-- 2) Tadreeb ul Huffaz training: ticked at joining, changeable later in the profile.
ALTER TABLE users ADD COLUMN tadreeb INTEGER NOT NULL DEFAULT 0;

-- 3) Check-in is now a button inside the geofence: no selfie, no face.
UPDATE checkins SET photo = NULL;
UPDATE users SET face = NULL, face_at = NULL;
UPDATE settings SET value = '0' WHERE key = 'face_login';

-- 4) Notifications: in-app inbox + browser (web push) pop-ups.
CREATE TABLE push_subs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  user_agent  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  last_ok_at  TEXT,
  fails       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_push_subs_user ON push_subs(user_id);

CREATE TABLE notifications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL DEFAULT '',
  url          TEXT,                                -- portal path opened on click, e.g. /leave
  kind         TEXT NOT NULL DEFAULT 'message',     -- message | announcement | leave | points | achievement | system
  audience     TEXT,                                -- description, e.g. "Everyone", "Marhala 1"
  remind       INTEGER NOT NULL DEFAULT 0,          -- 1 = repeat the pop-up through the day until read
  remind_until TEXT,                                -- date (YYYY-MM-DD) reminders stop
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE notification_recipients (
  notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at         TEXT,
  pushed          INTEGER NOT NULL DEFAULT 0,       -- times sent as a browser pop-up
  last_pushed_at  TEXT,
  PRIMARY KEY (notification_id, user_id)
);
CREATE INDEX idx_notif_rcpt_user ON notification_recipients(user_id, read_at);

-- 5) Achievements: students who became Hafiz under a teacher, and a monthly scorecard.
CREATE TABLE hafiz_records (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_name  TEXT NOT NULL,
  student_its   TEXT,
  section_id    INTEGER REFERENCES sections(id) ON DELETE SET NULL,
  completed_on  TEXT NOT NULL,                      -- YYYY-MM-DD
  notes         TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at   TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_hafiz_teacher ON hafiz_records(teacher_id, status);

CREATE TABLE score_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  description  TEXT,
  max_points   INTEGER NOT NULL DEFAULT 10,
  sort         INTEGER NOT NULL DEFAULT 0,
  active       INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE scores (
  teacher_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month       TEXT NOT NULL,                        -- YYYY-MM
  item_id     INTEGER NOT NULL REFERENCES score_items(id) ON DELETE CASCADE,
  points      REAL NOT NULL,
  note        TEXT,
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (teacher_id, month, item_id)
);
CREATE INDEX idx_scores_month ON scores(month);
