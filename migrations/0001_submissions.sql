CREATE TABLE IF NOT EXISTS submissions (
  student_code TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL,
  receipt TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  answers_json TEXT NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 5)
) WITHOUT ROWID;
