-- Climbing (Jake, Nov 25: "I need self hub to be able to record climbing. I went to grip it on Monday and attempted a 4, but ran
-- out [of] grip strength. Had to quit after about 28 minutes due to my hands giving out."). One row a session: where, the style,
-- how long, each problem or route tried (grade, attempts, sent), the hardest sent and tried, how hard it felt, why it ended.
-- It counts as training on the figure and in the recovery rules (forearms, lats, biceps), as conditioning time does.
CREATE TABLE IF NOT EXISTS fitness_climbs (
  id SERIAL PRIMARY KEY,
  entry_date DATE NOT NULL,
  place TEXT,
  style TEXT NOT NULL DEFAULT 'boulder',
  minutes SMALLINT,
  problems JSONB NOT NULL DEFAULT '[]',
  hardest_sent TEXT,
  hardest_tried TEXT,
  rpe NUMERIC(3,1),
  ended_because TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_climbs_date ON fitness_climbs (entry_date);
