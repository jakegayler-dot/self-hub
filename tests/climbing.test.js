// Climbing (Jake, Nov 25: "I need self hub to be able to record climbing. I went to grip it on Monday and attempted a 4, but ran
// out [of] grip strength. Had to quit after about 28 minutes due to my hands giving out.").
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normGrade, gradeRank, checkClimb, asConditioning } = require('../server/lib/climbing');
const figure = require('../server/lib/figure');

test('grades: V scale for bouldering, 5.x for routes, a colour kept as said', () => {
  assert.equal(normGrade('4'), 'V4');
  assert.equal(normGrade('v4+'), 'V4+');
  assert.equal(normGrade('VB'), 'VB');
  assert.equal(normGrade('10a', 'top rope'), '5.10a');
  assert.equal(normGrade('5.9', 'lead'), '5.9');
  assert.equal(normGrade('pink tape'), 'pink tape');
  assert.ok(gradeRank('V5') > gradeRank('V4+') && gradeRank('V4+') > gradeRank('V4'));
  assert.ok(gradeRank('5.10b') > gradeRank('5.10a'));
});

test('his Monday at Grip It: 28 minutes, a V4 tried and not sent, grip gave out', () => {
  const { errors, row } = checkClimb({ date: '2026-11-23', place: 'Grip It', minutes: 28, problems: [{ grade: '4', attempts: 2 }], ended_because: 'grip gave out' });
  assert.deepEqual(errors, []);
  assert.equal(row.style, 'boulder');
  assert.equal(row.hardest_tried, 'V4');
  assert.equal(row.hardest_sent, null);
  assert.deepEqual(checkClimb({ date: '2026-11-23' }).errors, ['give the time climbed or at least one problem or route']);
  const [c] = asConditioning([row]);
  assert.equal(c.duration_seconds, 28 * 60);
  // on the figure: a set a 5 minutes, forearms hardest
  const credits = figure.credits({ conditioning: [c] });
  assert.equal(credits[0].n, 6);
  assert.equal(credits[0].muscles.forearms, 1);
  assert.ok(credits[0].muscles.lats > 0 && credits[0].muscles.biceps > 0);
  // a rope climb in a metcon is still the gymnastics movement
  assert.equal(figure.credits({ conditioning: [{ entry_date: '2026-11-23', movement: 'Rope climb', duration_seconds: 300 }] }).length, 0);
});
