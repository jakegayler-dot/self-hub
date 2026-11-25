// Climbing sessions (Nov 25; migration 029). Pure helpers: checking a session as it comes in, grades in order, and a session as
// training time so the figure and the recovery rules count it (lib/figure.js conditioningMuscles reads "Climbing").
const STYLES = ['boulder', 'top rope', 'auto belay', 'lead', 'outdoor boulder', 'outdoor route', 'board', 'hangboard'];

// Bouldering on the V scale ("4", "v4", "V4+", "VB"); routes on the Yosemite scale ("10a", "5.10a", "5.9"). Anything else (a gym's
// colour, "pink tape") is kept as he said it.
function normGrade(raw, style = 'boulder') {
  const g = String(raw == null ? '' : raw).trim();
  if (!g) return null;
  const route = /top rope|auto belay|lead|route/.test(style);
  let m = g.match(/^v\s*(b|\d{1,2})\s*([+-])?$/i);
  if (m) return `V${m[1].toUpperCase()}${m[2] || ''}`;
  m = g.match(/^(?:5\.)?(\d{1,2})\s*([abcd])?\s*([+-])?$/i);
  if (m) {
    const n = Number(m[1]);
    if (route || n >= 18 || m[2]) return `5.${n}${(m[2] || '').toLowerCase()}${m[3] || ''}`;
    return `V${n}${m[3] || ''}`;
  }
  return g.slice(0, 20);
}
// A number to compare grades of one scale by (higher is harder); null for a colour or the like.
function gradeRank(g) {
  const s = String(g || '');
  let m = s.match(/^V(B|\d{1,2})([+-])?$/);
  if (m) return (m[1] === 'B' ? -1 : Number(m[1])) + (m[2] === '+' ? 0.3 : m[2] === '-' ? -0.3 : 0);
  m = s.match(/^5\.(\d{1,2})([abcd])?([+-])?$/);
  if (m) return 100 + Number(m[1]) + (m[2] ? 'abcd'.indexOf(m[2]) * 0.25 : 0.375) + (m[3] === '+' ? 0.1 : m[3] === '-' ? -0.1 : 0);
  return null;
}
const hardest = (grades) => grades.filter((g) => gradeRank(g) != null).sort((a, b) => gradeRank(b) - gradeRank(a))[0] || grades[0] || null;

/** A session as it came in (the page, Andrew, the trainer) → the row to save, or errors in words. */
function checkClimb(b = {}) {
  const errors = [];
  const date = String(b.entry_date || b.date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.push('entry_date (YYYY-MM-DD) is required');
  const style = STYLES.includes(String(b.style || '').toLowerCase()) ? String(b.style).toLowerCase() : 'boulder';
  const minutes = b.minutes == null || b.minutes === '' ? null : Math.round(Number(b.minutes));
  if (minutes != null && !(minutes > 0 && minutes <= 600)) errors.push('minutes is 1 to 600');
  const rpe = b.rpe == null || b.rpe === '' ? null : Number(b.rpe);
  if (rpe != null && !(rpe >= 1 && rpe <= 10)) errors.push('rpe is 1 to 10');
  const problems = (Array.isArray(b.problems) ? b.problems : []).slice(0, 60).map((p) => ({
    grade: normGrade(p?.grade, style), attempts: p?.attempts == null || p.attempts === '' ? null : Math.max(1, Math.min(99, Math.round(Number(p.attempts)) || 1)),
    sent: !!p?.sent, ...(p?.name ? { name: String(p.name).slice(0, 60) } : {}), ...(p?.note ? { note: String(p.note).slice(0, 200) } : {}),
  })).filter((p) => p.grade);
  if (!minutes && !problems.length) errors.push('give the time climbed or at least one problem or route');
  const sent = problems.filter((p) => p.sent).map((p) => p.grade);
  const tried = problems.map((p) => p.grade);
  const txt = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  return {
    errors,
    row: {
      entry_date: date, place: txt(b.place, 80), style, minutes, problems,
      hardest_sent: normGrade(b.hardest_sent, style) || hardest(sent), hardest_tried: normGrade(b.hardest_tried, style) || hardest(tried),
      rpe, ended_because: txt(b.ended_because, 200), notes: txt(b.notes, 1000),
    },
  };
}

/** Sessions as training time for the figure and the recovery rules (a set of forearm, lat and biceps work per 5 minutes). */
function asConditioning(climbs = []) {
  return climbs.filter((c) => Number(c.minutes) > 0 || (c.problems || []).length).map((c) => ({
    entry_date: c.entry_date, movement: `Climbing (${c.style || 'boulder'})`,
    // no time given: about 4 minutes a problem tried
    duration_seconds: (Number(c.minutes) || Math.max(1, (c.problems || []).reduce((t, p) => t + (p.attempts || 1), 0)) * 4) * 60, distance_m: null,
    notes: [c.hardest_tried && `tried ${c.hardest_tried}`, c.hardest_sent && `sent ${c.hardest_sent}`, c.ended_because].filter(Boolean).join('; ') || null,
  }));
}

module.exports = { STYLES, normGrade, gradeRank, checkClimb, asConditioning };
