// The trainer lives in Sentinel (Jake, 2026-10-18): Self Hub sends what it knows, Sentinel's Sonnet plans the
// week, reviews it and refines sessions, on Jake's AI budget and knowing his calendar.
//
//   POST {SENTINEL_URL}/v1/selfhub/trainer   Authorization: Bearer {SENTINEL_API_KEY}
//   { task: "week" | "review" | "refine", context, errors?, previous? }  →  { result, calendar }
//
// The same SENTINEL_URL and SENTINEL_API_KEY as the summary push (lib/sentinel.js).
// The nutritionist (2026-10-20) is the same call to /v1/selfhub/nutritionist: callNutritionist.

// Nov 25 ("Why is workout planner not working"): on DeepSeek V4 Pro a week takes several minutes (each round 1-2 min, with look-ups
// and the rule checks), past the 5 minutes this allowed. The plans run in the background, so 12 (Railway holds a request 15).
const TIMEOUT_MS = 12 * 60 * 1000;

class CoachError extends Error { constructor(status, message) { super(message); this.status = status; } }

function target(env = process.env) {
  const url = (env.SENTINEL_URL || '').trim().replace(/\/+$/, '');
  const key = (env.SENTINEL_API_KEY || '').trim();
  return url && key ? { url, key } : null;
}

// Sentinel restarting (a deploy) answers 502/503 for a few seconds, or drops the connection: wait and try once more.
const RETRY_MS = 20000;
async function callTrainer(task, body, { env = process.env, fetchImpl = (...a) => fetch(...a), retryMs = RETRY_MS, path = '/v1/selfhub/trainer', who = 'the trainer', raw = false } = {}) {
  const t = target(env);
  if (!t) throw new CoachError(503, `Andrew isn't connected (SENTINEL_URL and SENTINEL_API_KEY), so ${who} is off`);
  let res;
  for (let attempt = 0; attempt < 2; attempt++) {
    let lost = false;
    try {
      res = await fetchImpl(`${t.url}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t.key}` },
        body: JSON.stringify({ task, ...body }), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      if (e.name === 'TimeoutError') throw new CoachError(502, 'Andrew took too long to answer — try again');
      lost = true;
    }
    // A restart: no JSON error of Sentinel's own, just the platform's 502/503.
    const restarting = lost || ((res.status === 502 || res.status === 503) && !String(res.headers.get('content-type') || '').includes('json'));
    if (!restarting) break;
    if (attempt === 1) throw new CoachError(502, lost ? "Couldn't reach Andrew — try again in a minute" : 'Andrew is restarting — try again in a minute');
    await new Promise((r) => setTimeout(r, retryMs));
  }
  const data = await res.json().catch(() => ({}));
  const msg = data && data.error && (data.error.message || data.error);
  if (res.status === 429) throw new CoachError(429, typeof msg === 'string' ? msg : "Andrew's AI budget is used up for now");
  if (!res.ok) throw new CoachError(502, typeof msg === 'string' ? msg : `Andrew couldn't do it (${res.status})`);
  if (!data || (raw ? !Array.isArray(data.messages) : typeof data.result !== 'object')) throw new CoachError(502, "Andrew's answer wasn't readable — try again");
  return data;
}

const callNutritionist = (task, body, opts = {}) => callTrainer(task, body, { ...opts, path: '/v1/selfhub/nutritionist', who: 'the nutritionist' });

// The coach chat (2026-10-26): one stretch of the coach's thinking; see routes/coachChat.js.
const callCoachChat = (body, opts = {}) => callTrainer(undefined, body, { ...opts, path: '/v1/selfhub/coach-chat', who: 'the coach chat', raw: true });

module.exports = { callTrainer, callNutritionist, callCoachChat, CoachError, trainerReady: (env) => !!target(env) };
