-- 1) Punching machines scrapped: drop machine IDs, punches and devices.
--    checkins is rebuilt without punch_id (it referenced punches).
DROP INDEX IF EXISTS idx_users_device_pin;
ALTER TABLE users DROP COLUMN device_pin;

CREATE TABLE checkins_new (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date         TEXT NOT NULL,
  photo        BLOB,
  lat          REAL,
  lng          REAL,
  accuracy     REAL,
  distance_m   REAL,                           -- distance from the school point at check-in
  face_dist    REAL,                           -- face match distance (lower = closer; ≤ face_max to pass)
  via          TEXT,                           -- 'checkin' page or 'face-login'
  source       TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, date)
);
INSERT INTO checkins_new (user_id, date, photo, lat, lng, accuracy, source, created_at)
  SELECT user_id, date, photo, lat, lng, accuracy, source, created_at FROM checkins;
DROP TABLE checkins;
ALTER TABLE checkins_new RENAME TO checkins;
CREATE INDEX idx_checkins_date ON checkins(date);
DROP TABLE punches;
DROP TABLE devices;

-- 2) Geofence for self check-in: 50 m around the school. Face matching settings (as PMS HR).
INSERT OR REPLACE INTO settings (key, value) VALUES
  ('geofence_lat', '22.7126828'), ('geofence_lng', '75.850801'), ('geofence_radius', '50'),
  ('face_max', '0.5'), ('face_login', '1');

-- Registered face per person: JSON list of 128-number face descriptors (computed in the browser).
ALTER TABLE users ADD COLUMN face TEXT;
ALTER TABLE users ADD COLUMN face_at TEXT;
-- Failed face sign-in attempts per device/IP (lockout).
CREATE TABLE login_fails (
  key    TEXT PRIMARY KEY,
  n      INTEGER NOT NULL DEFAULT 0,
  until  INTEGER                                -- ms epoch; locked until then
);

-- 3) Section heads per section (one person may head several sections).
CREATE TABLE section_heads (
  section_id  INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level       TEXT NOT NULL DEFAULT 'awwal' CHECK (level IN ('awwal', 'saani')),
  PRIMARY KEY (section_id, user_id)
);
CREATE INDEX idx_section_heads_user ON section_heads(user_id);
INSERT OR IGNORE INTO section_heads (section_id, user_id, level)
  SELECT us.section_id, u.id, COALESCE(u.head_level, 'awwal')
    FROM users u JOIN user_sections us ON us.user_id = u.id WHERE u.role = 'head';

-- 4) Roles & permissions. A role is a named set of permissions that applies either to
--    all teachers ('all') or only to the sections the holder heads ('sections').
--    'principal' (everything) and 'section_head' (given automatically to every section head)
--    are built in.
CREATE TABLE roles (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE,
  description  TEXT,
  scope        TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'sections')),
  system       TEXT UNIQUE,                    -- 'principal' | 'section_head' | NULL
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE role_permissions (
  role_id     INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
);
CREATE TABLE user_roles (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id  INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX idx_user_roles_role ON user_roles(role_id);

INSERT INTO roles (name, description, scope, system) VALUES
  ('Principal', 'Full access to everything.', 'all', 'principal'),
  ('Section Head', 'Given automatically to everyone who heads a section; applies to the sections they head.', 'sections', 'section_head'),
  ('Attendance In-charge', 'Marks and edits attendance for all teachers.', 'all', NULL),
  ('Leave Approver', 'Approves or rejects leave applications for all teachers.', 'all', NULL),
  ('Merit Approver', 'Approves merit / demerit requests for all teachers.', 'all', NULL);

INSERT INTO role_permissions (role_id, permission)
  SELECT r.id, p.value FROM roles r, json_each('["teachers.view","points.submit","attendance.view","timetable.view"]') p WHERE r.system = 'section_head';
INSERT INTO role_permissions (role_id, permission)
  SELECT r.id, p.value FROM roles r, json_each('["teachers.view","attendance.mark","attendance.view"]') p WHERE r.name = 'Attendance In-charge';
INSERT INTO role_permissions (role_id, permission)
  SELECT r.id, p.value FROM roles r, json_each('["teachers.view","leave.approve"]') p WHERE r.name = 'Leave Approver';
INSERT INTO role_permissions (role_id, permission)
  SELECT r.id, p.value FROM roles r, json_each('["teachers.view","points.approve"]') p WHERE r.name = 'Merit Approver';

-- Existing coordinators become Principals; existing attendance rights carry over.
INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM users u, roles r WHERE u.role = 'coordinator' AND r.system = 'principal';
INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM users u, roles r WHERE u.attendance_scope = 'all' AND r.name = 'Attendance In-charge';
INSERT OR IGNORE INTO roles (name, description, scope) SELECT 'Section Attendance', 'Marks attendance for the sections the holder heads.', 'sections'
  WHERE EXISTS (SELECT 1 FROM users WHERE attendance_scope = 'section');
INSERT OR IGNORE INTO role_permissions (role_id, permission)
  SELECT r.id, p.value FROM roles r, json_each('["attendance.mark","attendance.view"]') p WHERE r.name = 'Section Attendance';
INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM users u, roles r WHERE u.attendance_scope = 'section' AND r.name = 'Section Attendance';
-- Headship now lives in section_heads; heads are teachers again.
UPDATE users SET role = 'teacher' WHERE role = 'head';

-- 5) Timetable: a school-wide period bell schedule and each teacher's weekly periods.
CREATE TABLE periods (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  start_time  TEXT,                            -- "08:00"
  end_time    TEXT,
  sort        INTEGER NOT NULL DEFAULT 0
);
INSERT INTO periods (name, sort) VALUES
  ('Period 1', 1), ('Period 2', 2), ('Period 3', 3), ('Period 4', 4),
  ('Period 5', 5), ('Period 6', 6), ('Period 7', 7), ('Period 8', 8);

CREATE TABLE timetable (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weekday     INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),   -- 1 = Monday … 7 = Sunday
  period_id   INTEGER NOT NULL REFERENCES periods(id) ON DELETE CASCADE,
  section_id  INTEGER REFERENCES sections(id) ON DELETE SET NULL,
  subject     TEXT,
  room        TEXT,
  UNIQUE (teacher_id, weekday, period_id)
);
CREATE INDEX idx_timetable_slot ON timetable(weekday, period_id);
CREATE INDEX idx_timetable_section ON timetable(section_id);

-- 6) Tahfeez sections: Marhala 1 – 8.
INSERT OR IGNORE INTO sections (name, wing_id, sort)
  SELECT 'Marhala ' || n.value, w.id, n.value FROM wings w, json_each('[1,2,3,4,5,6,7,8]') n WHERE w.name = 'Tahfeez';
