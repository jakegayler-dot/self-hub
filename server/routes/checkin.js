// The morning check-in and illness episodes (Andrew #526/#527, Dec 20; Dr. Samuel Achebe owns the clinical checklist).
// Mounted under /api/fitness.
//
//   GET  /checkin?from=&to=           the days with anything recorded, newest first (default: the last 30)
//   GET  /checkin/:date               one day ("today" is today in America/Regina); empty fields are null
//   PUT  /checkin/:date               { temperature_c?, sleep_hours?, resting_hr?, illness_episode_id?, notes? }
//        One row a date: saving again changes that row. A field left out is untouched, null clears it. The resting heart
//        rate is the existing resting_hr test in fitness_tests (bpm): the check-in edits that date's one, never adds a second;
//        a recorded reading is removed only by deleting the test (DELETE /tests/:id), never by a null here.
//        temperature_c is the morning's temperature in deg C; sleep_hours is the night before.
//   GET  /illness-episodes            every episode, newest first, open ones flagged
//   POST /illness-episodes            { started_on, symptoms?, fever?, ended_on?, notes? }
//   PUT  /illness-episodes/:id        any of the same; ended_on: null opens it again
//        symptoms: above_neck | below_neck | both | unknown; fever: yes | no | unknown; ended_on is null while it lasts.
// Nothing here decides he is fit to train: it records, the trainer and the GP read.
const express = require('express');

const SYMPTOMS = ['above_neck', 'below_neck', 'both', 'unknown'];
const FEVER = ['yes', 'no', 'unknown'];
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
// pg gives a DATE as local midnight, pg-mem as UTC midnight: either way the calendar date stored.
function ymd(d) {
  if (d == null) return null;
  if (!(d instanceof Date)) return String(d).slice(0, 10);
  if (d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return d.toISOString().slice(0, 10);
}
const numOrNull = (v) => (v == null ? null : Number(v));

/** The morning resting heart rate for a date: that date's resting_hr test is changed if there is one, else one is added. */
async function setRestingHr(pool, date, bpm) {
  const rows = (await pool.query("SELECT id FROM fitness_tests WHERE test = 'resting_hr' AND entry_date = $1 ORDER BY id ASC", [date])).rows;
  if (rows.length) await pool.query('UPDATE fitness_tests SET value = $1 WHERE id = $2', [bpm, rows[0].id]);
  else await pool.query("INSERT INTO fitness_tests (entry_date, test, value, unit) VALUES ($1, 'resting_hr', $2, 'bpm')", [date, bpm]);
}

class Bad extends Error {}
// A number in range, or null when cleared; Bad when it isn't one.
function field(b, key, lo, hi, what) {
  const v = b[key];
  if (v === null || v === '') return null;
  const x = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(x) || x < lo || x > hi) throw new Bad(`${key}: ${what}`);
  return x;
}

function createCheckinRouter({ pool, now = () => Date.now() }) {
  const router = express.Router();
  const q = async (sql, params) => (await pool.query(sql, params)).rows;
  const today = () => new Date(now() - 6 * 3600e3).toISOString().slice(0, 10); // America/Regina: UTC-6, no DST
  const dateOf = (s) => (s === 'today' ? today() : s);
  const fail = (res, err) => {
    if (err instanceof Bad) return res.status(400).json({ error: err.message });
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  };

  function episodeOut(r) {
    if (!r) return null;
    return { id: r.id, started_on: ymd(r.started_on), ended_on: ymd(r.ended_on), open: r.ended_on == null, symptoms: r.symptoms, fever: r.fever, notes: r.notes || null };
  }
  async function episode(id) { return (await q('SELECT * FROM fitness_illness_episodes WHERE id = $1', [id]))[0] || null; }
  // That date's resting_hr test rows (the oldest is the one the check-in keeps).
  const rhrRows = (date) => q("SELECT id, value FROM fitness_tests WHERE test = 'resting_hr' AND entry_date = $1 ORDER BY id ASC", [date]);

  async function dayOut(date) {
    const row = (await q('SELECT * FROM fitness_daily_checkin WHERE entry_date = $1', [date]))[0] || null;
    const rhr = (await rhrRows(date))[0];
    const ep = row && row.illness_episode_id != null ? await episode(row.illness_episode_id) : null;
    return {
      date,
      recorded: !!row || !!rhr,
      temperature_c: row ? numOrNull(row.temperature_c) : null,
      sleep_hours: row ? numOrNull(row.sleep_hours) : null,
      resting_hr: rhr ? Number(rhr.value) : null,
      illness_episode_id: row && row.illness_episode_id != null ? row.illness_episode_id : null,
      illness_episode: episodeOut(ep),
      notes: row ? row.notes || null : null,
    };
  }

  router.get('/checkin', async (req, res) => {
    try {
      const to = isDate(req.query.to) ? req.query.to : today();
      const from = isDate(req.query.from) ? req.query.from : new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86400e3).toISOString().slice(0, 10);
      const dates = new Set();
      for (const r of await q('SELECT entry_date FROM fitness_daily_checkin WHERE entry_date >= $1 AND entry_date <= $2', [from, to])) dates.add(ymd(r.entry_date));
      for (const r of await q("SELECT entry_date FROM fitness_tests WHERE test = 'resting_hr' AND entry_date >= $1 AND entry_date <= $2", [from, to])) dates.add(ymd(r.entry_date));
      const days = [];
      for (const d of [...dates].sort().reverse()) days.push(await dayOut(d));
      res.json({ from, to, today: today(), days });
    } catch (err) { fail(res, err); }
  });

  router.get('/checkin/:date', async (req, res) => {
    try {
      const date = dateOf(req.params.date);
      if (!isDate(date)) return res.status(400).json({ error: 'date as YYYY-MM-DD or "today"' });
      res.json(await dayOut(date));
    } catch (err) { fail(res, err); }
  });

  router.put('/checkin/:date', async (req, res) => {
    try {
      const date = dateOf(req.params.date);
      if (!isDate(date)) return res.status(400).json({ error: 'date as YYYY-MM-DD or "today"' });
      if (date > today()) return res.status(400).json({ error: `${date} hasn't come yet (today is ${today()} in Saskatchewan)` });
      const b = req.body && typeof req.body === 'object' ? req.body : {};
      const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
      const keys = ['temperature_c', 'sleep_hours', 'resting_hr', 'illness_episode_id', 'notes'].filter(has);
      if (!keys.length) return res.status(400).json({ error: 'nothing to save: temperature_c, sleep_hours, resting_hr, illness_episode_id or notes' });
      // Checked before anything is written.
      const set = {};
      if (has('temperature_c')) {
        set.temperature_c = field(b, 'temperature_c', 30, 45, 'degrees Celsius, 30 to 45 (a Fahrenheit reading like 98.6 is about 37.0)');
        if (set.temperature_c != null) set.temperature_c = Math.round(set.temperature_c * 10) / 10;
      }
      if (has('sleep_hours')) {
        set.sleep_hours = field(b, 'sleep_hours', 0, 24, "hours slept the night before, 0 to 24");
        if (set.sleep_hours != null) set.sleep_hours = Math.round(set.sleep_hours * 100) / 100;
      }
      let rhr;
      if (has('resting_hr') && b.resting_hr !== null && b.resting_hr !== '') rhr = Math.round(field(b, 'resting_hr', 25, 120, 'beats a minute, 25 to 120'));
      else if (has('resting_hr') && (await rhrRows(date)).length) {
        // A recorded reading is removed only as a delete (DELETE /tests/:id), so a delete's own approval still applies.
        throw new Bad("resting_hr: a recorded reading isn't cleared from here; correct it with a number, or delete that test (DELETE /api/fitness/tests/:id)");
      }
      if (has('illness_episode_id')) {
        const v = b.illness_episode_id;
        if (v === null || v === '') set.illness_episode_id = null;
        else {
          const id = Number(v);
          const ep = Number.isInteger(id) && id > 0 ? await episode(id) : null;
          if (!ep) throw new Bad('illness_episode_id: no such episode');
          if (ymd(ep.started_on) > date || (ep.ended_on != null && ymd(ep.ended_on) < date)) throw new Bad(`illness_episode_id: that episode runs ${ymd(ep.started_on)} to ${ep.ended_on == null ? 'now' : ymd(ep.ended_on)}, not ${date}`);
          set.illness_episode_id = id;
        }
      }
      if (has('notes')) set.notes = typeof b.notes === 'string' && b.notes.trim() ? b.notes.trim().slice(0, 1000) : null;

      const cols = Object.keys(set);
      if (cols.length) {
        const exists = (await q('SELECT entry_date FROM fitness_daily_checkin WHERE entry_date = $1', [date])).length;
        if (exists) {
          await pool.query(`UPDATE fitness_daily_checkin SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE entry_date = $1`, [date, ...cols.map((c) => set[c])]);
        } else {
          await pool.query(`INSERT INTO fitness_daily_checkin (entry_date, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})`, [date, ...cols.map((c) => set[c])]);
        }
      }
      if (rhr !== undefined) await setRestingHr(pool, date, rhr);
      res.json(await dayOut(date));
    } catch (err) { fail(res, err); }
  });

  // ---- illness episodes ----
  function episodeFields(b, { creating }) {
    const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
    const out = {};
    if (creating || has('started_on')) {
      if (!isDate(b.started_on)) throw new Bad('started_on: the day it began, YYYY-MM-DD');
      out.started_on = b.started_on;
    }
    if (has('ended_on')) {
      if (b.ended_on === null || b.ended_on === '') out.ended_on = null;
      else if (!isDate(b.ended_on)) throw new Bad('ended_on: YYYY-MM-DD, or null while it lasts');
      else out.ended_on = b.ended_on;
    }
    if (has('symptoms') || creating) {
      const s = b.symptoms == null ? 'unknown' : String(b.symptoms);
      if (!SYMPTOMS.includes(s)) throw new Bad(`symptoms: one of ${SYMPTOMS.join(', ')}`);
      out.symptoms = s;
    }
    if (has('fever') || creating) {
      const f = b.fever == null ? 'unknown' : String(b.fever);
      if (!FEVER.includes(f)) throw new Bad(`fever: one of ${FEVER.join(', ')}`);
      out.fever = f;
    }
    if (has('notes')) out.notes = typeof b.notes === 'string' && b.notes.trim() ? b.notes.trim().slice(0, 1000) : null;
    return out;
  }

  router.get('/illness-episodes', async (req, res) => {
    try {
      const rows = await q('SELECT * FROM fitness_illness_episodes ORDER BY started_on DESC, id DESC');
      res.json({ today: today(), episodes: rows.map(episodeOut) });
    } catch (err) { fail(res, err); }
  });

  router.post('/illness-episodes', async (req, res) => {
    try {
      const f = episodeFields(req.body || {}, { creating: true });
      if (f.started_on > today()) throw new Bad(`started_on: ${f.started_on} hasn't come yet`);
      if (f.ended_on && f.ended_on < f.started_on) throw new Bad('ended_on is before started_on');
      const cols = Object.keys(f);
      const row = (await q(`INSERT INTO fitness_illness_episodes (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, cols.map((c) => f[c])))[0];
      res.status(201).json(episodeOut(row));
    } catch (err) { fail(res, err); }
  });

  router.put('/illness-episodes/:id', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const cur = Number.isInteger(id) && id > 0 ? await episode(id) : null;
      if (!cur) return res.status(404).json({ error: 'no such episode' });
      const f = episodeFields(req.body || {}, { creating: false });
      const cols = Object.keys(f);
      if (!cols.length) throw new Bad('nothing to change: started_on, ended_on, symptoms, fever or notes');
      const start = f.started_on || ymd(cur.started_on);
      const end = Object.prototype.hasOwnProperty.call(f, 'ended_on') ? f.ended_on : ymd(cur.ended_on);
      if (end && end < start) throw new Bad('ended_on is before started_on');
      await pool.query(`UPDATE fitness_illness_episodes SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...cols.map((c) => f[c])]);
      res.json(episodeOut(await episode(id)));
    } catch (err) { fail(res, err); }
  });

  return router;
}

module.exports = { createCheckinRouter, setRestingHr, SYMPTOMS, FEVER };
