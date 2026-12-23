-- 0014: the U (Uzur) attendance code is stored as 'u'.
CREATE TABLE attendance_new (
  teacher_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('present', 'absent', 'casual_leave', 'eval_absent', 'half_cl', 'u')),
  note        TEXT,
  marked_by   INTEGER REFERENCES users(id),
  leave_id    INTEGER REFERENCES leave_requests(id) ON DELETE SET NULL,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (teacher_id, date)
);
INSERT INTO attendance_new (teacher_id, date, status, note, marked_by, leave_id, updated_at)
  SELECT teacher_id, date, CASE WHEN status IN ('present', 'absent', 'casual_leave', 'eval_absent', 'half_cl') THEN status ELSE 'u' END,
         note, marked_by, leave_id, updated_at FROM attendance;
DROP TABLE attendance;
ALTER TABLE attendance_new RENAME TO attendance;
CREATE INDEX idx_attendance_date ON attendance(date);
