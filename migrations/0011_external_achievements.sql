-- 0011: Achievements are EXTERNAL assessments, separate from Taqdeem (the internal assessment).
--   Someone given "Submit achievements" records that a student cleared a stage (Surah al-Balad …
--   Marhala Sabea, Hifz) under a teacher; the Principal (or "Approve achievements") approves it,
--   and only approved achievements count in the gold stars and the latest list.

CREATE TABLE achievements (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  student_name  TEXT NOT NULL,
  student_its   TEXT,
  teacher_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  section_id    INTEGER REFERENCES sections(id) ON DELETE SET NULL,
  milestone     TEXT NOT NULL,                 -- surah_balad | surah_inshiqaq | marhala_1 … marhala_7 | hafiz
  achieved_on   TEXT NOT NULL,                 -- YYYY-MM-DD, date of the external assessment
  notes         TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at   TEXT,
  review_note   TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_achievements_status_date ON achievements(status, achieved_on);
CREATE INDEX idx_achievements_teacher ON achievements(teacher_id);

-- A ready-made role the Principal can give to whoever submits achievements.
INSERT OR IGNORE INTO roles (name, description, scope) VALUES
  ('Achievement Submitter', 'Submits external achievements (a student cleared a stage) for the Principal to approve.', 'all');
INSERT OR IGNORE INTO role_permissions (role_id, permission)
  SELECT r.id, 'achievements.submit' FROM roles r WHERE r.name = 'Achievement Submitter';
