/** An error whose message is safe and useful to show to the person. */
export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export const fail = (message, status) => { throw new UserError(message, status); };

export function text(v, label, { max = 200, required = false } = {}) {
  if (v !== undefined && v !== null && typeof v !== 'string') fail(`${label} is not valid.`);
  const s = (v || '').trim();
  if (required && !s) fail(`${label} is required.`);
  if (s.length > max) fail(`${label} is too long.`);
  return s;
}
export function oneOf(v, list, label) {
  if (!list.includes(v)) fail(`${label} is not valid.`);
  return v;
}
export function phoneDigits(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  const ten = d.length === 12 && d.startsWith('91') ? d.slice(2) : d.length === 11 && d.startsWith('0') ? d.slice(1) : d;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

const DAY = 86400000;
/** Dates are always Indian dates, wherever the server runs. */
export const isoDate = (ts = Date.now()) => new Date(ts + 5.5 * 3600e3).toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export function dateFromToday(v, label, maxDays = 366) {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v) || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) fail(`${label} is not valid.`);
  if (v < isoDate()) fail(`${label} must be today or later.`);
  if (v > addDays(isoDate(), maxDays)) fail(`${label} is too far ahead.`);
  return v;
}
export const SLOTS = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '16:00', '16:30', '17:00', '17:30', '18:00'];

/** Small in-memory limiter: at most `max` calls per key in `ms`. */
export function limiter(max, ms) {
  const hits = new Map();
  setInterval(() => { const t = Date.now(); for (const [k, h] of hits) if (h.until < t) hits.delete(k); }, 60000).unref?.();
  return (key) => {
    const now = Date.now(), h = hits.get(key);
    if (!h || h.until < now) { hits.set(key, { n: 1, until: now + ms }); return; }
    if (++h.n > max) fail('Too many tries. Please wait a few minutes and try again.', 429);
  };
}
