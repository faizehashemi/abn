-- 0013: two more attendance codes, and the time of day for a Taqdeem.
--   HC = Half CL (left partway through the day) · U = Musaid Huzur duty.

CREATE TABLE attendance_new (
  teacher_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('present', 'absent', 'casual_leave', 'eval_absent', 'half_cl', 'huzur')),
  note        TEXT,
  marked_by   INTEGER REFERENCES users(id),
  leave_id    INTEGER REFERENCES leave_requests(id) ON DELETE SET NULL,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (teacher_id, date)
);
INSERT INTO attendance_new (teacher_id, date, status, note, marked_by, leave_id, updated_at)
  SELECT teacher_id, date, status, note, marked_by, leave_id, updated_at FROM attendance;
DROP TABLE attendance;
ALTER TABLE attendance_new RENAME TO attendance;
CREATE INDEX idx_attendance_date ON attendance(date);

-- When in the day the Taqdeem is taken: morning | period_1 … period_4.
ALTER TABLE taqdeem ADD COLUMN slot TEXT;
