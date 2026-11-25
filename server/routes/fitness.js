const express = require('express');
const { pool } = require('../db');
const { buildSummary: buildSentinelSummary } = require('../lib/sentinel');
const { computeWeeklyLoad: computeWeeklyLoadFor } = require('../lib/weeklyLoad');
const { e1rmOf } = require('../lib/strength');

// The week turns over at midnight in Regina (UTC-6, no DST), not at midnight UTC (6 pm his Sunday).
const computeWeeklyLoad = () => computeWeeklyLoadFor(pool, new Date(Date.now() - 6 * 3600e3));

const router = express.Router();

function isValidDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
}
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
const MEASUREMENT_FIELDS = ['arm_length', 'bust', 'shoulder', 'shoulder_circ', 'length', 'waist', 'seat_hips', 'neck', 'sleeve', 'inseam_low', 'inseam_high', 'thigh', 'calf', 'upper_arm'];
const physique = require('../lib/physique');

// ---- profile / phase ----
router.get('/profile', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM fitness_profile WHERE id = 1');
  res.json(rows[0]);
});

router.put('/profile', async (req, res) => {
  const { phase, body_fat_target, bodyweight_goal_lb, leaderboard_goal, weekly_strength_sessions_goal, weekly_conditioning_sessions_goal, height_in } = req.body;
  if (phase !== undefined && (phase < 0 || phase > 4)) {
    return res.status(400).json({ error: 'phase must be 0-4' });
  }
  // The look he's after and his own read of where he is: free text the trainer works from.
  const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 1000) : null);
  const physique_target = text(req.body.physique_target), physique_assessment = text(req.body.physique_assessment);
  // The target in numbers (Nov 3): any of weight_lb, body_fat_pct, bust, waist, shoulder_circ, upper_arm, neck, thigh, calf.
  if (req.body.physique_targets && typeof req.body.physique_targets === 'object') {
    const cur = physique.targetsOf((await pool.query('SELECT physique_targets FROM fitness_profile WHERE id = 1')).rows[0]);
    for (const [k, v] of Object.entries(req.body.physique_targets)) {
      if (!(k in physique.DEFAULT_TARGETS)) return res.status(400).json({ error: `unknown target ${k}` });
      if (num(v) === null || num(v) <= 0) return res.status(400).json({ error: `${k} must be a positive number` });
      cur[k] = num(v);
    }
    await pool.query('UPDATE fitness_profile SET physique_targets = $1::jsonb, updated_at = now() WHERE id = 1', [JSON.stringify(cur)]);
  }
  if (physique_target !== null || physique_assessment !== null) {
    await pool.query(`UPDATE fitness_profile SET physique_target = COALESCE($1, physique_target),
      physique_assessment = COALESCE($2, physique_assessment), updated_at = now() WHERE id = 1`, [physique_target, physique_assessment]);
  }
  const { rows } = await pool.query(
    `UPDATE fitness_profile SET
       phase = COALESCE($1, phase),
       body_fat_target = COALESCE($2, body_fat_target),
       bodyweight_goal_lb = COALESCE($3, bodyweight_goal_lb),
       leaderboard_goal = COALESCE($4, leaderboard_goal),
       weekly_strength_sessions_goal = COALESCE($5, weekly_strength_sessions_goal),
       weekly_conditioning_sessions_goal = COALESCE($6, weekly_conditioning_sessions_goal),
       height_in = COALESCE($7, height_in),
       updated_at = now()
     WHERE id = 1 RETURNING *`,
    [phase ?? null, body_fat_target ?? null, bodyweight_goal_lb ?? null, leaderboard_goal ?? null,
     weekly_strength_sessions_goal ?? null, weekly_conditioning_sessions_goal ?? null, num(height_in)]
  );
  res.json(rows[0]);
});

// ---- bodyweight ----
router.get('/bodyweight', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, entry_date, weight_lb, body_fat_pct FROM fitness_bodyweight ORDER BY entry_date ASC'
  );
  res.json(rows);
});

router.post('/bodyweight', async (req, res) => {
  const { entry_date, weight_lb, body_fat_pct } = req.body;
  if (!isValidDate(entry_date) || num(weight_lb) === null) {
    return res.status(400).json({ error: 'entry_date (YYYY-MM-DD) and weight_lb are required' });
  }
  // How it was measured (Nov 3), so body fat is compared like with like: scale, calipers, tape, DEXA or estimate.
  const method = ['scale', 'calipers', 'tape', 'dexa', 'estimate'].includes(req.body.body_fat_method) ? req.body.body_fat_method : null;
  const { rows } = await pool.query(
    `INSERT INTO fitness_bodyweight (entry_date, weight_lb, body_fat_pct, body_fat_method)
     VALUES ($1, $2, $3, $4) RETURNING id, entry_date, weight_lb, body_fat_pct, body_fat_method`,
    [entry_date, num(weight_lb), num(body_fat_pct), num(body_fat_pct) == null ? null : method]
  );
  res.status(201).json(rows[0]);
});

router.delete('/bodyweight/:id', async (req, res) => {
  await pool.query('DELETE FROM fitness_bodyweight WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

// ---- lifts ----
router.get('/lifts', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, entry_date, lift, load_lb, reps, rpe, notes FROM fitness_lifts ORDER BY entry_date ASC'
  );
  res.json(rows);
});

router.post('/lifts', async (req, res) => {
  const { entry_date, lift, load_lb, reps, rpe } = req.body;
  if (!isValidDate(entry_date) || !lift || num(load_lb) === null || num(reps) === null) {
    return res.status(400).json({ error: 'entry_date, lift, load_lb and reps are required' });
  }
  const { rows } = await pool.query(
    `INSERT INTO fitness_lifts (entry_date, lift, load_lb, reps, rpe)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, entry_date, lift, load_lb, reps, rpe`,
    [entry_date, lift, num(load_lb), num(reps), num(rpe)]
  );
  res.status(201).json(rows[0]);
});

router.delete('/lifts/:id', async (req, res) => {
  await pool.query('DELETE FROM fitness_lifts WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

// rename/merge a lift name across all logged entries (e.g. merge "Shoulder Press" into "Strict Press")
router.put('/lifts/rename', async (req, res) => {
  const { from, to } = req.body;
  if (!from || !to || typeof from !== 'string' || typeof to !== 'string') {
    return res.status(400).json({ error: 'from and to are required' });
  }
  if (from === to) {
    return res.json({ renamed: 0 });
  }
  const { rowCount } = await pool.query(
    'UPDATE fitness_lifts SET lift = $1 WHERE lift = $2',
    [to, from]
  );
  res.json({ renamed: rowCount });
});

// ---- benchmarks ----
router.get('/benchmarks', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, entry_date, name, result, rx FROM fitness_benchmarks ORDER BY entry_date ASC'
  );
  res.json(rows.map((r) => ({ ...r, rx: r.rx !== false }))); // NULL (older rows) = Rx
});

router.post('/benchmarks', async (req, res) => {
  const { entry_date, name, result } = req.body;
  if (!isValidDate(entry_date) || !name || !result) {
    return res.status(400).json({ error: 'entry_date, name and result are required' });
  }
  const rx = req.body.rx === false ? false : true;
  const { rows } = await pool.query(
    `INSERT INTO fitness_benchmarks (entry_date, name, result, rx)
     VALUES ($1, $2, $3, $4) RETURNING id, entry_date, name, result, rx`,
    [entry_date, name, result, rx]
  );
  res.status(201).json(rows[0]);
});

router.delete('/benchmarks/:id', async (req, res) => {
  await pool.query('DELETE FROM fitness_benchmarks WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

// ---- benchmark lifts: which lifts count as indicator lifts for the strength profile ----
router.get('/benchmark-lifts', async (req, res) => {
  const { rows } = await pool.query('SELECT lift FROM fitness_benchmark_lifts ORDER BY lift ASC');
  res.json(rows.map((r) => r.lift));
});

router.post('/benchmark-lifts', async (req, res) => {
  const { lift } = req.body;
  if (typeof lift !== 'string' || !lift.trim()) {
    return res.status(400).json({ error: 'lift is required' });
  }
  await pool.query('INSERT INTO fitness_benchmark_lifts (lift) VALUES ($1) ON CONFLICT (lift) DO NOTHING', [lift.trim()]);
  res.status(201).json({ lift: lift.trim() });
});

router.delete('/benchmark-lifts/:lift', async (req, res) => {
  await pool.query('DELETE FROM fitness_benchmark_lifts WHERE lift = $1', [req.params.lift]);
  res.status(204).end();
});

// ---- summary: the computed dashboard state, and the future Sentinel read surface ----

router.get('/weekly-load', async (req, res) => {
  res.json(await computeWeeklyLoad());
});

router.get('/summary', async (req, res) => {
  const profile = (await pool.query('SELECT * FROM fitness_profile WHERE id = 1')).rows[0];
  const bw = (await pool.query(
    'SELECT entry_date, weight_lb, body_fat_pct FROM fitness_bodyweight ORDER BY entry_date ASC'
  )).rows;
  const lifts = (await pool.query(
    'SELECT entry_date, lift, load_lb, reps, rpe FROM fitness_lifts ORDER BY entry_date ASC'
  )).rows;

  const last7 = bw.slice(-7);
  const avg7 = last7.length
    ? Math.round((last7.reduce((s, x) => s + Number(x.weight_lb), 0) / last7.length) * 10) / 10
    : null;

  let weeklyRate = null;
  if (bw.length >= 2) {
    const first = bw[0];
    const last = bw[bw.length - 1];
    const days = (new Date(last.entry_date) - new Date(first.entry_date)) / 86400000;
    if (days > 0) {
      weeklyRate = Math.round(((Number(last.weight_lb) - Number(first.weight_lb)) / (days / 7)) * 100) / 100;
    }
  }

  const latestBf = [...bw].reverse().find((x) => x.body_fat_pct !== null);
  const lastByLift = {};
  for (const l of lifts) lastByLift[l.lift] = l;

  const benchmarkLiftNames = (await pool.query('SELECT lift FROM fitness_benchmark_lifts')).rows.map((r) => r.lift);
  const bestByLift = {};
  for (const l of lifts) {
    if (!benchmarkLiftNames.includes(l.lift)) continue;
    const e = e1rmOf(l.load_lb, l.reps, l.rpe);
    if (e == null) continue;
    const e1rm = Math.round(e * 10) / 10;
    if (!bestByLift[l.lift] || e1rm > bestByLift[l.lift].e1rm) {
      bestByLift[l.lift] = { entry_date: l.entry_date, load_lb: Number(l.load_lb), reps: l.reps, e1rm };
    }
  }

  // Every entry, and the latest value of each measurement on its own (Nov 3: an entry with only calf and arm used to
  // blank the rest). Shoulders:waist is shoulders all the way round against the waist (it was back width / waist, ~0.6).
  const measurements = (await pool.query(
    `SELECT entry_date, ${MEASUREMENT_FIELDS.join(', ')} FROM fitness_measurements ORDER BY entry_date ASC, id ASC`
  )).rows;
  const each = physique.latestEach(measurements, MEASUREMENT_FIELDS);
  const latestMeasurement = measurements.length ? { entry_date: measurements[measurements.length - 1].entry_date, ...each } : null;
  const today = new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
  const physiqueNow = physique.physiqueStatus({ profile, measurements, bodyweight: bw, today });
  const shoulderWaistRatio = physiqueNow.ratios.shoulder_to_waist.current;

  const weeklyLoad = await computeWeeklyLoad();

  res.json({
    phase: profile.phase,
    targets: {
      body_fat_pct: Number(profile.body_fat_target),
      bodyweight_goal_lb: profile.bodyweight_goal_lb ? Number(profile.bodyweight_goal_lb) : null,
      leaderboard_goal: profile.leaderboard_goal,
    },
    bodyweight_7day_avg_lb: avg7,
    bodyweight_weekly_rate_lb: weeklyRate,
    latest_body_fat_pct: latestBf ? Number(latestBf.body_fat_pct) : null,
    latest_lifts: lastByLift,
    benchmark_lift_bests: bestByLift,
    latest_measurements: latestMeasurement,
    shoulder_waist_ratio: shoulderWaistRatio,
    physique: physiqueNow,
    weekly_load: weeklyLoad,
    entry_counts: { bodyweight: bw.length, lifts: lifts.length, measurements: measurements.length },
  });
});

// ---- Sentinel: exactly what the Fitness tile push sends (dry run, nothing is sent) ----
router.get('/sentinel-preview', async (req, res) => {
  res.json(await buildSentinelSummary(pool));
});

// ---- conditioning: non-strength movements tracked by distance/duration ----
router.get('/conditioning', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, entry_date, movement, distance_m, duration_seconds, notes FROM fitness_conditioning ORDER BY entry_date ASC'
  );
  res.json(rows);
});

router.post('/conditioning', async (req, res) => {
  const { entry_date, movement, notes } = req.body;
  const distance_m = num(req.body.distance_m);
  const duration_seconds = num(req.body.duration_seconds);
  if (!isValidDate(entry_date) || typeof movement !== 'string' || !movement.trim()) {
    return res.status(400).json({ error: 'entry_date and movement are required' });
  }
  if (distance_m === null && duration_seconds === null) {
    return res.status(400).json({ error: 'distance_m or duration_seconds is required' });
  }
  const { rows } = await pool.query(
    `INSERT INTO fitness_conditioning (entry_date, movement, distance_m, duration_seconds, notes)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, entry_date, movement, distance_m, duration_seconds, notes`,
    [entry_date, movement.trim(), distance_m, duration_seconds, notes || null]
  );
  res.status(201).json(rows[0]);
});

router.delete('/conditioning/:id', async (req, res) => {
  await pool.query('DELETE FROM fitness_conditioning WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

// ---- climbing (Nov 25, lib/climbing.js): a session a row; counts on the figure and in recovery as forearm, lat and biceps work ----
router.get('/climbs', async (req, res) => {
  const { rows } = await pool.query('SELECT id, entry_date, place, style, minutes, problems, hardest_sent, hardest_tried, rpe, ended_because, notes FROM fitness_climbs ORDER BY entry_date ASC, id ASC');
  res.json(rows.map((r) => ({ ...r, rpe: r.rpe == null ? null : Number(r.rpe) })));
});
router.post('/climbs', async (req, res) => {
  const { checkClimb } = require('../lib/climbing');
  const { errors, row } = checkClimb(req.body || {});
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  const { rows } = await pool.query(
    `INSERT INTO fitness_climbs (entry_date, place, style, minutes, problems, hardest_sent, hardest_tried, rpe, ended_because, notes)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10) RETURNING id, entry_date, place, style, minutes, problems, hardest_sent, hardest_tried, rpe, ended_because, notes`,
    [row.entry_date, row.place, row.style, row.minutes, JSON.stringify(row.problems), row.hardest_sent, row.hardest_tried, row.rpe, row.ended_because, row.notes]
  );
  res.status(201).json(rows[0]);
});
router.delete('/climbs/:id', async (req, res) => {
  await pool.query('DELETE FROM fitness_climbs WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

// ---- gymnastics / calisthenics: bodyweight-only movements, sets & reps ----
router.get('/gymnastics', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, entry_date, movement, reps, notes FROM fitness_gymnastics ORDER BY entry_date ASC'
  );
  res.json(rows);
});

router.post('/gymnastics', async (req, res) => {
  const { entry_date, movement, notes } = req.body;
  const reps = num(req.body.reps);
  if (!isValidDate(entry_date) || typeof movement !== 'string' || !movement.trim() || reps === null) {
    return res.status(400).json({ error: 'entry_date, movement and reps are required' });
  }
  const { rows } = await pool.query(
    `INSERT INTO fitness_gymnastics (entry_date, movement, reps, notes)
     VALUES ($1, $2, $3, $4) RETURNING id, entry_date, movement, reps, notes`,
    [entry_date, movement.trim(), reps, notes || null]
  );
  res.status(201).json(rows[0]);
});

router.delete('/gymnastics/:id', async (req, res) => {
  await pool.query('DELETE FROM fitness_gymnastics WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

// ---- clothing measurements ----

router.get('/measurements', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, entry_date, ${MEASUREMENT_FIELDS.join(', ')} FROM fitness_measurements ORDER BY entry_date ASC`
  );
  res.json(rows);
});

router.post('/measurements', async (req, res) => {
  const { entry_date } = req.body;
  if (!isValidDate(entry_date)) {
    return res.status(400).json({ error: 'entry_date is required' });
  }
  const values = MEASUREMENT_FIELDS.map((f) => num(req.body[f]));
  if (values.every((v) => v === null)) {
    return res.status(400).json({ error: 'at least one measurement is required' });
  }
  const cols = MEASUREMENT_FIELDS.join(', ');
  const placeholders = MEASUREMENT_FIELDS.map((_, i) => `$${i + 2}`).join(', ');
  const { rows } = await pool.query(
    `INSERT INTO fitness_measurements (entry_date, ${cols})
     VALUES ($1, ${placeholders}) RETURNING id, entry_date, ${cols}`,
    [entry_date, ...values]
  );
  res.status(201).json(rows[0]);
});

router.delete('/measurements/:id', async (req, res) => {
  await pool.query('DELETE FROM fitness_measurements WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

// ---- coach notes: write-back channel for Sentinel's persistent output ----
router.get('/coach-notes', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, entry_date, source, note FROM fitness_coach_notes ORDER BY entry_date DESC, id DESC LIMIT 100'
  );
  res.json(rows);
});

router.post('/coach-notes', async (req, res) => {
  const { entry_date, note } = req.body;
  const source = typeof req.body.source === 'string' && req.body.source.trim() ? req.body.source.trim() : (req.isSentinel ? 'sentinel' : 'manual');
  if (!isValidDate(entry_date) || typeof note !== 'string' || !note.trim()) {
    return res.status(400).json({ error: 'entry_date and note are required' });
  }
  const { rows } = await pool.query(
    `INSERT INTO fitness_coach_notes (entry_date, source, note)
     VALUES ($1, $2, $3) RETURNING id, entry_date, source, note`,
    [entry_date, source, note.trim()]
  );
  res.status(201).json(rows[0]);
});

router.delete('/coach-notes/:id', async (req, res) => {
  await pool.query('DELETE FROM fitness_coach_notes WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

router.get('/coach-prompt', async (req, res) => {
  const profile = (await pool.query('SELECT * FROM fitness_profile WHERE id = 1')).rows[0];
  const bw = (await pool.query(
    'SELECT entry_date, weight_lb, body_fat_pct FROM fitness_bodyweight ORDER BY entry_date ASC'
  )).rows;
  const lifts = (await pool.query(
    'SELECT entry_date, lift, load_lb, reps, rpe FROM fitness_lifts ORDER BY entry_date DESC LIMIT 6'
  )).rows;
  const benchmarks = (await pool.query(
    'SELECT entry_date, name, result FROM fitness_benchmarks ORDER BY entry_date DESC LIMIT 3'
  )).rows;
  const priorNotes = (await pool.query(
    'SELECT entry_date, source, note FROM fitness_coach_notes ORDER BY entry_date DESC, id DESC LIMIT 3'
  )).rows;
  const measurements = (await pool.query(
    `SELECT entry_date, ${MEASUREMENT_FIELDS.join(', ')} FROM fitness_measurements ORDER BY entry_date DESC LIMIT 2`
  )).rows;
  const benchmarkLiftNames = (await pool.query('SELECT lift FROM fitness_benchmark_lifts')).rows.map((r) => r.lift);
  const allLifts = (await pool.query('SELECT entry_date, lift, load_lb, reps, rpe FROM fitness_lifts ORDER BY entry_date ASC')).rows;
  const bestByLift = {};
  for (const l of allLifts) {
    if (!benchmarkLiftNames.includes(l.lift)) continue;
    const e = e1rmOf(l.load_lb, l.reps, l.rpe);
    if (e == null) continue;
    const e1rm = Math.round(e * 10) / 10;
    if (bestByLift[l.lift] == null || e1rm > bestByLift[l.lift]) bestByLift[l.lift] = e1rm;
  }

  const last7 = bw.slice(-7);
  const avg7 = last7.length
    ? Math.round((last7.reduce((s, x) => s + Number(x.weight_lb), 0) / last7.length) * 10) / 10
    : null;
  const latestBf = [...bw].reverse().find((x) => x.body_fat_pct !== null);

  const phaseNames = ['Phase 0 (Assess)', 'Phase 1 (Foundation Build)', 'Phase 2 (Shape Build)', 'Phase 3 (Sharpen)', 'Maintain'];
  const recentLifts = lifts.length
    ? lifts.map((l) => `${l.entry_date.toISOString().slice(0, 10)}: ${l.lift} ${l.load_lb}x${l.reps}${l.rpe ? ` @RPE${l.rpe}` : ''}`).join('\n')
    : '(none logged)';
  const recentBm = benchmarks.length
    ? benchmarks.map((b) => `${b.entry_date.toISOString().slice(0, 10)}: ${b.name} — ${b.result}`).join('\n')
    : '(none logged)';
  const recentNotes = priorNotes.length
    ? priorNotes.map((n) => `${n.entry_date.toISOString().slice(0, 10)} (${n.source}): ${n.note}`).join('\n')
    : '(none yet)';
  const fmtMeasurement = (m) => {
    const parts = [];
    if (m.shoulder) parts.push(`shoulder ${Number(m.shoulder)}"`);
    if (m.waist) parts.push(`waist ${Number(m.waist)}"`);
    if (m.shoulder_circ) parts.push(`shoulders around ${Number(m.shoulder_circ)}"`);
    if (m.shoulder_circ && m.waist) parts.push(`shoulders:waist ${(Number(m.shoulder_circ) / Number(m.waist)).toFixed(2)}`);
    if (m.bust) parts.push(`bust ${Number(m.bust)}"`);
    if (m.arm_length) parts.push(`arm ${Number(m.arm_length)}"`);
    if (m.sleeve) parts.push(`sleeve ${Number(m.sleeve)}"`);
    if (m.neck) parts.push(`neck ${Number(m.neck)}"`);
    if (m.seat_hips) parts.push(`seat/hips ${Number(m.seat_hips)}"`);
    if (m.length) parts.push(`length ${Number(m.length)}"`);
    if (m.inseam_low || m.inseam_high) parts.push(`inseam ${m.inseam_low ?? '?'}–${m.inseam_high ?? '?'}"`);
    return `${m.entry_date.toISOString().slice(0, 10)}: ${parts.join(', ')}`;
  };
  const recentMeasurements = measurements.length
    ? measurements.map(fmtMeasurement).join('\n')
    : '(none logged)';
  const bestLiftLines = Object.keys(bestByLift).length
    ? Object.entries(bestByLift).sort((a, b) => a[0].localeCompare(b[0])).map(([name, e1rm]) => `${name}: ~${e1rm} lb e1RM`).join('\n')
    : '(no benchmark lifts logged yet)';
  const weeklyLoad = await computeWeeklyLoad();
  const wlLine = `Strength: ${weeklyLoad.strength.sessions_this_week}/${weeklyLoad.strength.sessions_goal} sessions, ${weeklyLoad.strength.tonnage_this_week_lb} lb tonnage this week vs ${weeklyLoad.strength.tonnage_4wk_avg_lb} lb 4-week avg (ACWR ${weeklyLoad.strength.acwr ?? 'n/a'}, ${weeklyLoad.strength.status})
Conditioning: ${weeklyLoad.conditioning.sessions_this_week}/${weeklyLoad.conditioning.sessions_goal} sessions, ${weeklyLoad.conditioning.minutes_this_week} min this week vs ${weeklyLoad.conditioning.minutes_4wk_avg} min 4-week avg (ACWR ${weeklyLoad.conditioning.acwr ?? 'n/a'}, ${weeklyLoad.conditioning.status})`;

  const prompt = `You are my strength and conditioning coach. I started underweight and lean. My targets are the Casino Royale build (${(await physique.loadStatus(pool).then(physique.physiqueBrief).catch(() => `lean with a real V-taper, body fat ${profile.body_fat_target}%`))}) and top of the leaderboard at my local CrossFit box. I am running a continuous lean gain — there is no cut in my programme. I am in ${phaseNames[profile.phase]}.

My data:
- Bodyweight (7-day avg): ${avg7 ? avg7 + ' lb' : 'not enough data yet'}
- Body fat: ${latestBf ? Number(latestBf.body_fat_pct) + '%' : 'not logged'}
- This week's training load (ACWR = this week vs my own 4-week average, 0.8-1.3 is sustainable):
${wlLine}
- Recent lifts:
${recentLifts}
- Benchmark lift bests (estimated 1RM, Epley formula, all-time):
${bestLiftLines}
- Recent benchmarks:
${recentBm}
- Clothing measurements (shoulder:waist ratio is my V-taper signal):
${recentMeasurements}
- Your own recent notes to me:
${recentNotes}

Review my week: am I gaining at 0.25–0.5 lb/week, is my body fat holding, is my accessory work biased to delts and lats, and am I recovering? Push back if I'm under-eating — that is my most likely failure mode. Flag it plainly if my ACWR is trending high (injury risk) or if I'm falling short of my weekly session goals. Post any new note or recommendation back via POST /api/fitness/coach-notes so it carries into next time.`;

  res.json({ prompt });
});

module.exports = router;
