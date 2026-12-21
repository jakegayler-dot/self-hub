-- The morning check-in and illness episodes (Andrew #526/#527, Dec 20): one row per America/Regina date with the morning's
-- temperature (deg C) and the night before's sleep (hours), both left empty when not taken; the morning resting heart rate stays
-- in fitness_tests as resting_hr (one a date, the check-in edits it). An illness episode: when it began, where the symptoms are
-- (above the neck, below the neck, both, unknown), fever (yes, no, unknown) and when it ended (empty while it lasts). A day can
-- point at the episode it belongs to. Nothing is filled in for past days.
CREATE TABLE IF NOT EXISTS fitness_illness_episodes (
  id SERIAL PRIMARY KEY,
  started_on DATE NOT NULL,
  ended_on DATE,
  symptoms TEXT NOT NULL DEFAULT 'unknown',
  fever TEXT NOT NULL DEFAULT 'unknown',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT illness_symptoms_kind CHECK (symptoms IN ('above_neck', 'below_neck', 'both', 'unknown')),
  CONSTRAINT illness_fever_kind CHECK (fever IN ('yes', 'no', 'unknown')),
  CONSTRAINT illness_end_after_start CHECK (ended_on IS NULL OR ended_on >= started_on)
);
CREATE TABLE IF NOT EXISTS fitness_daily_checkin (
  entry_date DATE PRIMARY KEY,
  temperature_c NUMERIC(4,1),
  sleep_hours NUMERIC(4,2),
  illness_episode_id INTEGER REFERENCES fitness_illness_episodes(id),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
