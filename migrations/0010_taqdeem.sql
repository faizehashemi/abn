-- 0010: Taqdeem (presentation of a memorised portion to the Principal) drives Achievements.
--   A teacher notes the date a student memorised a milestone (Surah al-Balad, Surah al-Inshiqaq,
--   Marhala Ula … Sabea, Hifz). Taqdeem is scheduled 20 days later. The Principal marks it done
--   (→ achievement), replans it, or asks for a reattempt with remarks.

CREATE TABLE taqdeem (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  student_name  TEXT NOT NULL,
  student_its   TEXT,
  teacher_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  section_id    INTEGER REFERENCES sections(id) ON DELETE SET NULL,
  milestone     TEXT NOT NULL,                 -- surah_balad | surah_inshiqaq | marhala_1 … marhala_7 | hafiz
  memorized_on  TEXT NOT NULL,                 -- YYYY-MM-DD
  scheduled_on  TEXT NOT NULL,                 -- YYYY-MM-DD (memorized_on + 20 days, or as replanned)
  status        TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'passed', 'cancelled')),
  attempts      INTEGER NOT NULL DEFAULT 0,    -- reattempts asked for so far
  remarks       TEXT,                          -- latest remarks from the Principal
  passed_on     TEXT,                          -- date the taqdeem was cleared (achievement date)
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_taqdeem_status_date ON taqdeem(status, scheduled_on);
CREATE INDEX idx_taqdeem_passed ON taqdeem(status, passed_on);
CREATE INDEX idx_taqdeem_teacher ON taqdeem(teacher_id);

-- Every step, for the history shown on each taqdeem.
CREATE TABLE taqdeem_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  taqdeem_id  INTEGER NOT NULL REFERENCES taqdeem(id) ON DELETE CASCADE,
  action      TEXT NOT NULL,                   -- noted | replanned | reattempt | passed | cancelled
  on_date     TEXT,                            -- new date (replanned / reattempt) or passed date
  remarks     TEXT,
  by_user     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_taqdeem_events ON taqdeem_events(taqdeem_id);

-- Earlier "became Hafiz" reports move into Taqdeem: confirmed ones become achievements, pending
-- ones wait for their taqdeem, rejected ones are kept as cancelled.
INSERT INTO taqdeem (student_name, student_its, teacher_id, section_id, milestone, memorized_on, scheduled_on, status, passed_on, created_by, decided_by, created_at)
  SELECT student_name, student_its, teacher_id, section_id, 'hafiz', completed_on, date(completed_on, '+20 days'),
         CASE status WHEN 'approved' THEN 'passed' WHEN 'rejected' THEN 'cancelled' ELSE 'scheduled' END,
         CASE status WHEN 'approved' THEN completed_on END, submitted_by, reviewed_by, created_at
    FROM hafiz_records;
INSERT INTO taqdeem_events (taqdeem_id, action, on_date, remarks, by_user, created_at)
  SELECT id, 'noted', scheduled_on, 'Moved from the earlier Hafiz records', created_by, created_at FROM taqdeem;

-- The monthly scorecard and the old Hafiz records are retired.
DROP TABLE scores;
DROP TABLE score_items;
DROP TABLE hafiz_records;

-- Permissions: achievements.* are replaced by taqdeem.conduct (the Principal side of Taqdeem).
DELETE FROM role_permissions WHERE permission IN ('achievements.approve', 'achievements.score', 'achievements.manage');
