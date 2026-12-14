const { newDb } = require('pg-mem');
const Module = require('module');

const mem = newDb({ autoCreateForeignKeyIndices: true });
const pgAdapter = mem.adapters.createPg();
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === 'pg') return 'pg-mem-shim';
  return origResolve.call(this, request, ...args);
};
require.cache['pg-mem-shim'] = { id: 'pg-mem-shim', filename: 'pg-mem-shim', loaded: true, exports: pgAdapter };

process.env.DATABASE_URL = 'postgres://fake/fake';
process.env.SELF_HUB_USER = 'jake';
process.env.SELF_HUB_PASS = 'testpass123';
process.env.PORT = '8843';

require('../server/index.js');

// Wait until the app answers (Dec 14): a fixed 400 ms ran out before pg-mem had applied the 30 migrations on a slow machine.
const ready = async () => {
  for (let i = 0; i < 300; i++) {
    try { if ((await fetch('http://localhost:8843/healthz')).ok) return; } catch (e) { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  console.error('FAIL: the app never started'); process.exit(1);
};
setTimeout(async () => {
  await ready();
  const base = 'http://localhost:8843';
  const auth = 'Basic ' + Buffer.from('jake:testpass123').toString('base64');

  // static frontend served (no auth needed for static, but check root serves index.html content)
  let r = await fetch(base + '/', { headers: { Authorization: auth } });
  const html = await r.text();
  console.log('root page status:', r.status, '| contains title:', html.includes('Self Hub'));

  // health check
  r = await fetch(base + '/healthz');
  console.log('healthz:', r.status, await r.text());

  // full flow through the real mounted app
  r = await fetch(base + '/api/fitness/profile', { headers: { Authorization: auth } });
  console.log('profile via full app:', r.status);

  r = await fetch(base + '/api/fitness/bodyweight', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth },
    body: JSON.stringify({ entry_date: '2026-09-08', weight_lb: 162.1 })
  });
  console.log('post bodyweight via full app:', r.status);

  r = await fetch(base + '/api/fitness/summary', { headers: { Authorization: auth } });
  console.log('summary via full app:', r.status, JSON.stringify(await r.json()));

  // lift rename/merge
  r = await fetch(base + '/api/fitness/lifts', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth },
    body: JSON.stringify({ entry_date: '2026-09-08', lift: 'Shoulder Press', load_lb: 115, reps: 5 })
  });
  console.log('post lift (Shoulder Press):', r.status);

  r = await fetch(base + '/api/fitness/lifts/rename', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: auth },
    body: JSON.stringify({ from: 'Shoulder Press', to: 'Strict Press' })
  });
  console.log('rename lift:', r.status, JSON.stringify(await r.json()));

  r = await fetch(base + '/api/fitness/lifts', { headers: { Authorization: auth } });
  const liftsAfterRename = await r.json();
  console.log('lift names after rename:', liftsAfterRename.map(l => l.lift));

  // gymnastics / calisthenics logger, through the real mounted app
  r = await fetch(base + '/api/fitness/gymnastics', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth },
    body: JSON.stringify({ entry_date: '2026-09-08', movement: 'Bar Muscle-Ups', reps: 3 })
  });
  console.log('post gymnastics via full app:', r.status);

  r = await fetch(base + '/api/fitness/gymnastics', { headers: { Authorization: auth } });
  const gymEntries = await r.json();
  console.log('gymnastics via full app:', JSON.stringify(gymEntries));

  // shared strength module is served to the page, and the Sentinel preview works
  r = await fetch(base + '/js/strength.js', { headers: { Authorization: auth } });
  const js = await r.text();
  console.log('strength module served:', r.status, js.includes('computeStrengthProfile'));
  if (r.status !== 200 || !js.includes('computeStrengthProfile')) { console.error('FAIL: /js/strength.js'); process.exit(1); }
  r = await fetch(base + '/api/fitness/sentinel-preview', { headers: { Authorization: auth } });
  const preview = await r.json();
  console.log('sentinel preview via full app:', r.status, JSON.stringify(preview));
  if (r.status !== 200 || !preview.summary || !preview.summary.strength) { console.error('FAIL: sentinel-preview'); process.exit(1); }

  console.log('FULL INTEGRATION TEST COMPLETE');
  process.exit(0);
}, 400);
