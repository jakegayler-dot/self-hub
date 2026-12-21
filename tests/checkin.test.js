// The morning check-in and illness episodes (Andrew #526/#527, Dec 20). Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const Module = require('module');

const pgAdapter = newDb({ autoCreateForeignKeyIndices: true }).adapters.createPg();
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { return r === 'pg' ? 'pg-mem-shim-ci' : orig.call(this, r, ...a); };
require.cache['pg-mem-shim-ci'] = { id: 'pg-mem-shim-ci', filename: 'pg-mem-shim-ci', loaded: true, exports: pgAdapter };
Object.assign(process.env, { DATABASE_URL: 'postgres://fake/fake', SELF_HUB_USER: 'jake', SELF_HUB_PASS: 'testpass123', SENTINEL_USER: 'sentinel', SENTINEL_PASS: 'sentinelpass456' });

const express = require('express');
const { runMigrations, pool } = require('../server/db');
const { basicAuth } = require('../server/middleware/basicAuth');
const { trackMountPaths, listRoutes } = require('../server/routes/sentinelActions');
trackMountPaths();
const { createCheckinRouter } = require('../server/routes/checkin');
const { createWorkoutsRouter } = require('../server/routes/workouts');
const { createSentinelReadRouter } = require('../server/routes/sentinelRead');

const JAKE = 'Basic ' + Buffer.from('jake:testpass123').toString('base64');
const SENTINEL = 'Basic ' + Buffer.from('sentinel:sentinelpass456').toString('base64');
// The clock: 2026-12-20 10:00 in Saskatchewan (16:00 UTC) unless a test moves it.
let clock = Date.parse('2026-12-20T16:00:00Z');
let server; let base; let app;
const call = async (method, path, body, auth = JAKE) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: auth }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = t; }
  return { status: r.status, body: j };
};
const rhrRows = async (date) => (await pool.query("SELECT id, value FROM fitness_tests WHERE test = 'resting_hr' AND entry_date = $1", [date])).rows;

test.before(async () => {
  await runMigrations();
  app = express();
  app.use(express.json()); app.use(basicAuth);
  app.use('/api/fitness', createWorkoutsRouter({ pool }));
  app.use('/api/fitness', createCheckinRouter({ pool, now: () => clock }));
  app.use('/api/sentinel', createSentinelReadRouter({ pool }));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => new Promise((r) => server.close(r)));

test("the Log tab's Morning check-in: its form and calls are on the page, and the page's scripts still parse", () => {
  const fs = require('fs'); const path = require('path'); const vm = require('vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  for (const id of ['ciDate', 'ciTemp', 'ciSleep', 'ciRhr', 'ciEpisode', 'ciSubmit', 'ieStart', 'ieSymptoms', 'ieFever', 'ieSubmit', 'ciEpisodes']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /data-log="checkin"/);
  assert.match(html, /k:'checkin', label:'Morning check-in', group:'body'/);
  assert.match(html, /api\('PUT','\/checkin\/'\+d, body\)/);
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length);
  for (const s of scripts) new vm.Script(s); // throws on a syntax error
});

test('an empty day reads as nulls, never zeros', async () => {
  const r = await call('GET', '/fitness/checkin/2026-12-01');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { date: '2026-12-01', recorded: false, temperature_c: null, sleep_hours: null, resting_hr: null, illness_episode_id: null, illness_episode: null, notes: null });
});

test('one row a date: a partial entry, then a correction and a repeat change that row; the morning RHR stays one test', async () => {
  let r = await call('PUT', '/fitness/checkin/2026-12-18', { temperature_c: 36.8 });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.temperature_c, r.body.sleep_hours, r.body.resting_hr], [36.8, null, null], 'partial: the rest stay empty');
  r = await call('PUT', '/fitness/checkin/2026-12-18', { sleep_hours: 7.5, resting_hr: 54 });
  assert.deepEqual([r.body.temperature_c, r.body.sleep_hours, r.body.resting_hr], [36.8, 7.5, 54], 'a field left out is untouched');
  r = await call('PUT', '/fitness/checkin/2026-12-18', { temperature_c: 37.2, resting_hr: 57 });
  r = await call('PUT', '/fitness/checkin/2026-12-18', { temperature_c: 37.2, resting_hr: 57 }); // the same again
  assert.deepEqual([r.body.temperature_c, r.body.sleep_hours, r.body.resting_hr], [37.2, 7.5, 57]);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM fitness_daily_checkin WHERE entry_date = '2026-12-18'")).rows[0].n, 1);
  const rows = await rhrRows('2026-12-18');
  assert.equal(rows.length, 1, 'one resting_hr test for the date');
  assert.equal(Number(rows[0].value), 57);
  // The existing resting-HR route (Train page, Andrew's log_body_data) edits the same test too.
  const b = await call('POST', '/fitness/body-data', { date: '2026-12-18', resting_hr: 55 });
  assert.equal(b.status, 201);
  assert.equal((await rhrRows('2026-12-18')).length, 1);
  assert.equal((await call('GET', '/fitness/checkin/2026-12-18')).body.resting_hr, 55);
  // ... and the training ledger reads it as before
  const L = await call('GET', '/fitness/ledger?date=2026-12-18');
  assert.deepEqual(L.body.resting_hr_recent.filter((x) => x.date === '2026-12-18'), [{ date: '2026-12-18', bpm: 55 }]);
});

test('null clears temperature and sleep and reads back null; a recorded resting HR is removed only by deleting the test', async () => {
  await call('PUT', '/fitness/checkin/2026-12-17', { temperature_c: 36.6, sleep_hours: 9, resting_hr: 50 });
  let r = await call('PUT', '/fitness/checkin/2026-12-17', { temperature_c: null, sleep_hours: '' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.temperature_c, r.body.sleep_hours, r.body.resting_hr], [null, null, 50]);
  assert.equal((await call('GET', '/fitness/checkin/2026-12-17')).body.temperature_c, null, 'round trip');
  r = await call('PUT', '/fitness/checkin/2026-12-17', { resting_hr: null });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /DELETE \/api\/fitness\/tests/);
  assert.equal((await rhrRows('2026-12-17')).length, 1, 'kept');
  // null on a date with no reading is simply nothing
  r = await call('PUT', '/fitness/checkin/2026-12-16', { resting_hr: null, sleep_hours: 8 });
  assert.equal(r.status, 200);
  assert.equal(r.body.resting_hr, null);
});

test('units and ranges are checked before anything is written', async () => {
  for (const [body, re] of [[{ temperature_c: 98.6 }, /Celsius/], [{ sleep_hours: 25 }, /0 to 24/], [{ sleep_hours: -1 }, /0 to 24/], [{ resting_hr: 200 }, /25 to 120/],
    [{ temperature_c: 'warm' }, /Celsius/], [{}, /nothing to save/], [{ illness_episode_id: 999 }, /no such episode/]]) {
    const r = await call('PUT', '/fitness/checkin/2026-12-15', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.error, re);
  }
  // a bad field with a good one saves neither
  const r = await call('PUT', '/fitness/checkin/2026-12-15', { sleep_hours: 8, temperature_c: 99 });
  assert.equal(r.status, 400);
  assert.equal((await call('GET', '/fitness/checkin/2026-12-15')).body.recorded, false);
  assert.equal((await call('PUT', '/fitness/checkin/2026-13-01', { sleep_hours: 8 })).status, 400);
  assert.equal((await call('PUT', '/fitness/checkin/2026-12-21', { sleep_hours: 8 })).status, 400, 'not a day ahead');
});

test('"today" is Saskatchewan\'s date: it rolls over at 6 a.m. UTC, not midnight UTC', async () => {
  clock = Date.parse('2026-12-21T05:59:00Z'); // 11:59 p.m. Dec 20 in Regina
  let r = await call('PUT', '/fitness/checkin/today', { sleep_hours: 6 });
  assert.equal(r.body.date, '2026-12-20');
  clock = Date.parse('2026-12-21T06:00:00Z'); // midnight Dec 21 in Regina
  r = await call('PUT', '/fitness/checkin/today', { sleep_hours: 8.25 });
  assert.equal(r.body.date, '2026-12-21');
  assert.equal((await call('GET', '/fitness/checkin/2026-12-20')).body.sleep_hours, 6, 'yesterday untouched');
  assert.equal((await call('GET', '/fitness/checkin/today')).body.sleep_hours, 8.25);
  const list = await call('GET', '/fitness/checkin?from=2026-12-15&to=2026-12-21');
  assert.equal(list.body.today, '2026-12-21');
  assert.deepEqual(list.body.days.map((d) => d.date), ['2026-12-21', '2026-12-20', '2026-12-18', '2026-12-17', '2026-12-16']);
  clock = Date.parse('2026-12-20T16:00:00Z');
});

test('an illness episode: opened, linked to a day, closed, reopened; end never before start; explicit fever and symptom kinds', async () => {
  let r = await call('POST', '/fitness/illness-episodes', { started_on: '2026-12-10' });
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.symptoms, r.body.fever, r.body.ended_on, r.body.open], ['unknown', 'unknown', null, true], 'unknown until said');
  const id = r.body.id;
  for (const [body, re] of [[{ started_on: '2026-12-10', fever: 'maybe' }, /yes, no, unknown/], [{ started_on: '2026-12-10', symptoms: 'chest' }, /above_neck/],
    [{ started_on: '2026-12-10', ended_on: '2026-12-09' }, /before/], [{}, /started_on/], [{ started_on: '2026-12-25' }, /hasn't come/]]) {
    const x = await call('POST', '/fitness/illness-episodes', body);
    assert.equal(x.status, 400, JSON.stringify(body)); assert.match(x.body.error, re);
  }
  r = await call('PUT', `/fitness/illness-episodes/${id}`, { symptoms: 'above_neck', fever: 'no' });
  assert.deepEqual([r.body.symptoms, r.body.fever], ['above_neck', 'no']);
  // a day in it links; a day before it doesn't
  r = await call('PUT', '/fitness/checkin/2026-12-11', { illness_episode_id: id, temperature_c: 37.0 });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.illness_episode_id, r.body.illness_episode.open, r.body.illness_episode.symptoms], [id, true, 'above_neck']);
  assert.equal((await call('PUT', '/fitness/checkin/2026-12-09', { illness_episode_id: id })).status, 400);
  // closed
  assert.equal((await call('PUT', `/fitness/illness-episodes/${id}`, { ended_on: '2026-12-08' })).status, 400, 'end before start');
  r = await call('PUT', `/fitness/illness-episodes/${id}`, { ended_on: '2026-12-13' });
  assert.deepEqual([r.body.ended_on, r.body.open], ['2026-12-13', false]);
  assert.equal((await call('PUT', '/fitness/checkin/2026-12-14', { illness_episode_id: id })).status, 400, 'after it ended');
  // reopened, then unlinked from the day
  r = await call('PUT', `/fitness/illness-episodes/${id}`, { ended_on: null });
  assert.equal(r.body.open, true);
  r = await call('PUT', '/fitness/checkin/2026-12-11', { illness_episode_id: null });
  assert.deepEqual([r.body.illness_episode_id, r.body.temperature_c], [null, 37]);
  assert.equal((await call('PUT', '/fitness/illness-episodes/9999', { fever: 'no' })).status, 404);
  const all = await call('GET', '/fitness/illness-episodes');
  assert.equal(all.body.episodes[0].id, id);
});

test("Andrew reads both with its own login, and the bridge lists the routes", async () => {
  const id = (await call('POST', '/fitness/illness-episodes', { started_on: '2026-12-19', symptoms: 'below_neck', fever: 'yes' })).body.id;
  await call('PUT', '/fitness/checkin/2026-12-19', { illness_episode_id: id, temperature_c: 38.4, sleep_hours: 10, resting_hr: 64 });
  const cat = await call('GET', '/sentinel/read', undefined, SENTINEL);
  const names = cat.body.collections.map((c) => c.name);
  assert.ok(names.includes('daily_checkin') && names.includes('illness_episodes'));
  const d = await call('GET', '/sentinel/read/daily_checkin?from=2026-12-19&to=2026-12-19', undefined, SENTINEL);
  assert.equal(d.status, 200);
  assert.deepEqual(d.body.rows.map((x) => [x.date, x.temperature_c, x.sleep_hours, x.resting_hr, x.illness_episode_id]), [['2026-12-19', 38.4, 10, 64, id]]);
  assert.match(d.body.rows[0].illness, /below neck, fever yes, 2026-12-19 to ongoing/);
  const e = await call('GET', '/sentinel/read/illness_episodes?open=true', undefined, SENTINEL);
  assert.ok(e.body.rows.every((x) => x.open) && e.body.rows.some((x) => x.id === id));
  const routes = listRoutes(app).map((x) => `${x.method} ${x.path}`);
  for (const r of ['GET /api/fitness/checkin/:date', 'PUT /api/fitness/checkin/:date', 'GET /api/fitness/illness-episodes', 'POST /api/fitness/illness-episodes', 'PUT /api/fitness/illness-episodes/:id']) assert.ok(routes.includes(r), r);
  // no write through the read API
  assert.equal((await call('PUT', '/sentinel/read/daily_checkin', {}, SENTINEL)).status, 405);
});
